import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { NightOpsDatabase, openOmegaWorkflowStores } from '@nightops/persistence';
import { RecoveryEventSchema, RunEventRecordSchema } from '@nightops/shared';
import { NightOpsRecoveryCoordinator, NightOpsTriageCoordinator } from '@nightops/workflows';
import { expect, it } from 'vitest';
import { killAtReadyFile } from './crash-process.js';
import { crashPoints, git, makeRepository, makeScripts, openMockApis, optionsFor } from './remediation-fixture.js';

const windows = process.platform === 'win32';
const callsIn = (path: string) => readFileSync(path, 'utf8').trimEnd().split('\n').length;

it.each(crashPoints)('recovers from real process termination at %s', async (point) => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-remediation-crash-'));
  try {
    const base = makeRepository(root);
    makeScripts(root, point);
    const api = await openMockApis(root, point === 'draft' || point === 'ready' ? { hold: point } : { pendingSonar: point === 'sonar' });
    try {
      writeFileSync(join(root, 'child.json'), JSON.stringify({ url: api.url, point }));
      const { code, signal } = await killAtReadyFile(new URL('./remediation-child.ts', import.meta.url), root, point);
      if (windows) expect(code).not.toBe(0);
      else expect(signal).toBe('SIGKILL');
      const path = join(root, 'test.sqlite');
      const db = new NightOpsDatabase(path);
      try {
        expect(db.listIncidents()).toHaveLength(1);
        const [interrupted] = db.listIncidents();
        if (!interrupted?.branchName) throw new Error('Missing interrupted branch');
        const { runId, incidentId, branchName } = interrupted;
        const stage = point === 'ready' ? 'SONAR_PASSED' : point === 'draft' || point === 'sonar' ? 'SONAR_PENDING' :
          point === 'verification' ? 'TESTING' : 'REPAIR_STARTED';
        const operation = { commit: 'git_commit_patch', tirion: 'tirion_repair', draft: 'github_draft_pr', ready: 'github_pr_ready',
          verification: 'sandbox_verification', sonar: 'github_draft_pr' }[point];
        const key = `${operation}:${incidentId}:a1`;
        expect(interrupted.currentStage).toBe(stage);
        if (point === 'sonar') expect(db.listPendingSideEffects(incidentId)).toEqual([]);
        else expect(db.listPendingSideEffects(incidentId)).toMatchObject([{ idempotencyKey: key, status: 'STARTED', outcome: null }]);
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
        expect(interrupted.prNumber).toBe(point === 'ready' || point === 'sonar' ? 1 : undefined);
        expect(api.prs).toHaveLength(point === 'draft' || point === 'ready' || point === 'sonar' ? 1 : 0);
        expect(callsIn(join(root, 'tirion.calls'))).toBe(1);
        const sonarCalls = (calls: string[]) => calls.filter((call) => call.startsWith('GET /api/ce/component?'));
        const apiBoundary = api.calls.length;
        const savedEffects = db.listSideEffects();
        if (point === 'sonar') {
          expect(interrupted.verificationVerdict).toMatchObject({ prState: 'DRAFT', testsAfter: { passed: 1 } });
          expect(interrupted.verificationVerdict?.sonarReport).toBeUndefined();
          expect(api.prs).toMatchObject([{ number: 1, draft: true, head: { ref: branchName, sha: head } }]);
          expect(db.getSideEffect(key)).toMatchObject({ status: 'SUCCEEDED', outcome: { number: 1, headSha: head } });
          expect(sonarCalls(api.calls).length).toBeGreaterThanOrEqual(2);
          expect(sonarCalls(api.calls).every((call) => call.includes('pullRequest=1'))).toBe(true);
          expect(api.calls.some((call) => call.includes('/api/qualitygates/') || call === 'POST /graphql')).toBe(false);
          api.finishSonarAnalysis();
        }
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
          if (point === 'sonar') expect(recovered[0]?.reconciledEffects).toEqual([]);
          else expect(recovered[0]?.reconciledEffects).toContain(key);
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
          if (point === 'sonar') {
            const resumedCalls = api.calls.slice(apiBoundary);
            expect(sonarCalls(resumedCalls)).toEqual(['GET /api/ce/component?organization=org&component=repo&pullRequest=1']);
            expect(resumedCalls.filter((call) => call.includes('/api/qualitygates/'))).toEqual([
              'GET /api/qualitygates/project_status?organization=org&analysisId=analysis-1',
            ]);
            expect(resumedCalls.indexOf('POST /graphql')).toBeGreaterThan(resumedCalls.findIndex((call) => call.includes('/api/qualitygates/')));
            expect(final?.verificationVerdict?.sonarReport).toMatchObject({ status: 'OK', ceTaskId: 'ce-1', analysisId: 'analysis-1' });
            expect(db.listSideEffects().slice(0, savedEffects.length)).toEqual(savedEffects);
            expect(git(join(root, 'origin'), 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).toBe(`main\n${branchName}`);
            expect(git(join(root, 'origin'), 'rev-list', `${base}..${branchName}`)).toBe(head);
          }
          if (point === 'draft' || point === 'ready') {
            const mutation = point === 'draft' ? 'POST /repos/org/repo/pulls' : 'POST /graphql';
            expect(api.calls.slice(api.calls.indexOf(mutation) + 1).some((call) => call.startsWith('GET /repos/org/repo/pulls?') && call.includes('head='))).toBe(true);
          }
          expect(await coordinator.reconcileAndResumeIncidents(runId)).toEqual([]);
        } finally { stores.close(); }
      } finally { db.close(); }
    } finally { await api.close(); }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }); }
}, 120_000);
