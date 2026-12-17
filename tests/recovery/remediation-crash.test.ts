import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { NightOpsDatabase, openOmegaWorkflowStores } from '@nightops/persistence';
import { RecoveryEventSchema, RunEventRecordSchema } from '@nightops/shared';
import { NightOpsRecoveryCoordinator, NightOpsTriageCoordinator } from '@nightops/workflows';
import { expect, it } from 'vitest';
import { crashPoints, git, makeRepository, makeScripts, openMockApis, optionsFor } from './remediation-fixture.js';

async function killTree(child: ChildProcess): Promise<void> {
  if (!child.pid) throw new Error('Child PID missing');
  if (process.platform === 'win32') await promisify(execFile)('taskkill', ['/F', '/T', '/PID', String(child.pid)]);
  else process.kill(-child.pid, 'SIGKILL');
}

const windows = process.platform === 'win32';
const callsIn = (path: string) => readFileSync(path, 'utf8').trimEnd().split('\n').length;

it.each(crashPoints)('recovers from real process termination at %s', async (point) => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-remediation-crash-'));
  try {
    const base = makeRepository(root);
    makeScripts(root, point);
    const api = await openMockApis(root, point === 'draft' || point === 'ready' ? { hold: point } : {});
    try {
      writeFileSync(join(root, 'child.json'), JSON.stringify({ url: api.url, point }));
      const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./remediation-child.ts', import.meta.url)), root],
        { stdio: ['ignore', 'pipe', 'pipe'], detached: !windows, windowsHide: true });
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
      child.stdout.resume();
      const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        child.once('close', (code, signal) => { resolve({ code, signal }); });
      });
      child.once('error', (error) => { stderr += error.message; });
      try {
        const deadline = performance.now() + 50_000;
        while (!existsSync(join(root, 'kill-ready'))) {
          if (child.exitCode !== null || child.signalCode !== null || !child.pid || performance.now() > deadline) {
            throw new Error(`Child did not reach ${point}: ${stderr}`);
          }
          await delay(25);
        }
        await killTree(child);
        const { code, signal } = await closed;
        if (windows) expect(code).not.toBe(0);
        else expect(signal).toBe('SIGKILL');
      } finally {
        if (child.pid && child.exitCode === null && child.signalCode === null) await killTree(child);
        await closed;
      }
      const path = join(root, 'test.sqlite');
      const db = new NightOpsDatabase(path);
      try {
        expect(db.listIncidents()).toHaveLength(1);
        const [interrupted] = db.listIncidents();
        if (!interrupted?.branchName) throw new Error('Missing interrupted branch');
        const { runId, incidentId, branchName } = interrupted;
        const stage = point === 'ready' ? 'SONAR_PASSED' : point === 'draft' ? 'SONAR_PENDING' : point === 'verification' ? 'TESTING' : 'REPAIR_STARTED';
        const operation = { commit: 'git_commit_patch', tirion: 'tirion_repair', draft: 'github_draft_pr', ready: 'github_pr_ready',
          verification: 'sandbox_verification' }[point];
        const key = `${operation}:${incidentId}:a1`;
        expect(interrupted.currentStage).toBe(stage);
        expect(db.listPendingSideEffects(incidentId)).toMatchObject([{ idempotencyKey: key, status: 'STARTED', outcome: null }]);
        const checkpoints = db.listIncidentCheckpoints(incidentId);
        expect(checkpoints.at(-1)?.currentStage).toBe(stage);
        expect(db.listRecoveryEvents(runId)).toEqual([]);
        const worktree = join(root, 'repo', '.nightops', 'worktrees', `${incidentId}-a1`);
        const head = git(worktree, 'rev-parse', 'HEAD');
        if (point === 'tirion') {
          expect(head).toBe(base);
          expect(readFileSync(join(worktree, 'partial.tmp'), 'utf8')).toBe('crash debris');
          expect(readFileSync(join(worktree, 'value.txt'), 'utf8')).toBe('partial\n');
        } else expect(head).not.toBe(base);
        expect(interrupted.prNumber).toBe(point === 'ready' ? 1 : undefined);
        expect(api.prs).toHaveLength(point === 'draft' || point === 'ready' ? 1 : 0);
        expect(callsIn(join(root, 'tirion.calls'))).toBe(1);
        const stores = await openOmegaWorkflowStores(path);
        try {
          const options = optionsFor(db, root, api.url);
          const sentinelModel = scriptedModel({ id: 'sentinel-test', turns: [new Error('Sentinel must not rerun')] });
          const investigatorModel = scriptedModel({ id: 'investigator-test', turns: [new Error('Investigator must not rerun')] });
          const coordinator = new NightOpsRecoveryCoordinator(options,
            new NightOpsTriageCoordinator({ ...options, stores, sentinelModel, investigatorModel }));
          const recovered = await coordinator.reconcileAndResumeIncidents(runId);
          expect(recovered).toHaveLength(1);
          expect(recovered[0]).toMatchObject({ incidentId, interruptedStage: stage, resumedStage: 'PR_READY',
            resumedFromCheckpointId: checkpoints.at(-1)?.checkpointId });
          expect(recovered[0]?.reconciledEffects).toContain(key);
          for (const duplicate of ['sentinel', 'investigator', ...(point === 'tirion' ? [] : ['tirion']),
            ...(point === 'commit' ? ['git_commit_patch'] : point === 'ready' ? ['github_pr_ready'] :
              point === 'draft' ? [`github_create_pr:${branchName}`, `git_push:${branchName}`] : [])]) {
            expect(recovered[0]?.duplicatesPrevented).toContain(duplicate);
          }
          expect(db.listRecoveryEvents(runId)).toEqual(recovered);
          const logs = join(options.runsDir, runId);
          expect(RecoveryEventSchema.parse(JSON.parse(readFileSync(join(logs, 'recovery.jsonl'), 'utf8')))).toEqual(recovered[0]);
          const events = readFileSync(join(logs, 'events.jsonl'), 'utf8').trimEnd().split('\n').map((line) => RunEventRecordSchema.parse(JSON.parse(line)));
          expect(events.filter(({ kind }) => kind === 'reconciliation.completed')).toHaveLength(1);
          if (point === 'tirion' || point === 'verification') {
            expect(events.filter(({ kind, details }) => kind === 'remediation.effect' && details?.key === key)
              .map(({ details }) => details?.status)).toEqual(['STARTED', 'FAILED', 'STARTED', 'SUCCEEDED']);
          }
          expect(db.listIncidentCheckpoints(incidentId).slice(0, checkpoints.length)).toEqual(checkpoints);
          expect(db.listAgentRuns(incidentId).map(({ agent }) => agent)).toEqual(['sentinel', 'investigator']);
          expect(sentinelModel.calls).toBe(0);
          expect(investigatorModel.calls).toBe(0);
          const final = db.getIncident(incidentId);
          expect(final).toMatchObject({ currentStage: 'PR_READY', attempt: 1, prNumber: 1,
            verificationVerdict: { prState: 'READY', sonarReport: { status: 'OK' }, testsAfter: { passed: 1 } } });
          if (point !== 'tirion') expect(final?.repairPatch?.afterCommitSha).toBe(head);
          expect(git(join(root, 'origin'), 'show', `${branchName}:value.txt`)).toBe('fixed');
          expect(git(join(root, 'origin'), 'ls-tree', '--name-only', branchName)).toBe('value.txt');
          expect(db.getSideEffect(key)?.status).toBe('SUCCEEDED');
          expect(db.listPendingSideEffects(incidentId)).toEqual([]);
          expect(existsSync(worktree)).toBe(false);
          expect(callsIn(join(root, 'tirion.calls'))).toBe(point === 'tirion' ? 2 : 1);
          expect(callsIn(join(root, 'verification.calls'))).toBe(point === 'verification' ? 2 : 1);
          expect(api.prs).toMatchObject([{ number: 1, draft: false, head: { ref: branchName, sha: final?.repairPatch?.afterCommitSha } }]);
          expect(api.calls.filter((call) => call === 'POST /repos/org/repo/pulls')).toHaveLength(1);
          expect(api.calls.filter((call) => call === 'POST /graphql')).toHaveLength(1);
          if (point === 'draft' || point === 'ready') {
            const mutation = point === 'draft' ? 'POST /repos/org/repo/pulls' : 'POST /graphql';
            expect(api.calls.slice(api.calls.indexOf(mutation) + 1).some((call) => call.startsWith('GET /repos/org/repo/pulls?') && call.includes('head='))).toBe(true);
          }
          expect(await coordinator.reconcileAndResumeIncidents(runId)).toEqual([]);
        } finally { stores.close(); }
      } finally { db.close(); }
    } finally { await api.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);
