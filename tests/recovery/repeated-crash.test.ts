import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { NightOpsDatabase, openOmegaWorkflowStores } from '@nightops/persistence';
import { RecoveryEventSchema, RunEventRecordSchema } from '@nightops/shared';
import { NightOpsRecoveryCoordinator, NightOpsTriageCoordinator } from '@nightops/workflows';
import { expect, it } from 'vitest';
import { killAtReadyFile } from './crash-process.js';
import { git, makeRepository, makeScripts, openMockApis, optionsFor } from './remediation-fixture.js';

it('survives consecutive OS kills during investigation and after the first repair commit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-repeated-crash-'));
  try {
    const base = makeRepository(root);
    makeScripts(root);
    const api = await openMockApis(root);
    try {
      const path = join(root, 'test.sqlite');
      const workspace = join(root, 'repo');
      const origin = join(root, 'origin');
      const killAt = async (point: 'investigating' | 'commit', resume: boolean) => {
        writeFileSync(join(root, 'child.json'), JSON.stringify({ url: api.url, point, resume }));
        const { code, signal } = await killAtReadyFile(new URL('./remediation-child.ts', import.meta.url), root, point);
        if (process.platform === 'win32') expect(code).not.toBe(0);
        else expect(signal).toBe('SIGKILL');
      };
      await killAt('investigating', false);
      const first = new NightOpsDatabase(path);
      const initial = first.listIncidents()[0];
      if (!initial) { first.close(); throw new Error('Missing incident after investigation interruption'); }
      const { runId, incidentId, workflowRunId } = initial;
      const run = join(root, 'runs', runId);
      const persistedRecoveries = () => readFileSync(join(run, 'recovery.jsonl'), 'utf8').trimEnd().split('\n')
        .map((line) => RecoveryEventSchema.parse(JSON.parse(line)));
      const refs = (repo: string) => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads');
      let investigationCheckpoint: string | undefined;
      try {
        expect(first.listIncidents()).toHaveLength(1);
        expect(initial.currentStage).toBe('INVESTIGATING');
        const checkpoint = first.getLatestIncidentCheckpoint(incidentId);
        expect(checkpoint?.currentStage).toBe('INVESTIGATING');
        investigationCheckpoint = checkpoint?.checkpointId;
        expect(investigationCheckpoint).toBeTruthy();
        expect(first.listAgentRuns(incidentId).map(({ agent }) => agent)).toEqual(['sentinel']);
        expect(readFileSync(join(root, 'sentinel.calls'), 'utf8')).toBe('call\n');
        expect(existsSync(join(root, 'investigator.calls'))).toBe(false);
        expect(first.listRecoveryEvents(runId)).toEqual([]);
        expect(first.listSideEffects()).toEqual([]);
        expect(refs(workspace)).toBe('main');
        expect(api.calls).toEqual([]);
      } finally { first.close(); }

      await killAt('commit', true);
      const db = new NightOpsDatabase(path);
      try {
        expect(db.listIncidents()).toHaveLength(1);
        const second = db.getIncident(incidentId);
        if (!second?.branchName) throw new Error('Missing branch after commit interruption');
        const { branchName } = second;
        expect(second).toMatchObject({ runId, workflowRunId, currentStage: 'REPAIR_STARTED', attempt: 1 });
        expect(second.repairPatch).toBeUndefined();
        const commitKey = `git_commit_patch:${incidentId}:a1`;
        expect(db.listPendingSideEffects(incidentId)).toMatchObject([{ idempotencyKey: commitKey, status: 'STARTED', outcome: null }]);
        const checkpoints = db.listIncidentCheckpoints(incidentId);
        expect(checkpoints.at(-1)?.currentStage).toBe('REPAIR_STARTED');
        const firstRecovery = db.listRecoveryEvents(runId);
        expect(firstRecovery).toMatchObject([{ runId, incidentId, interruptedStage: 'INVESTIGATING', resumedStage: 'INVESTIGATED',
          resumedFromCheckpointId: investigationCheckpoint, duplicatesPrevented: ['sentinel'] }]);
        expect(persistedRecoveries()).toEqual(firstRecovery);
        const head = git(workspace, 'rev-parse', branchName);
        expect(git(workspace, 'rev-list', `${base}..${branchName}`)).toBe(head);
        expect(refs(workspace)).toBe(`main\n${branchName}`);
        expect(refs(origin)).toBe('main');
        expect(api.calls).toEqual([]);

        const stores = await openOmegaWorkflowStores(path);
        try {
          const options = optionsFor(db, root, api.url);
          const sentinelModel = scriptedModel({ id: 'sentinel-test', turns: [new Error('Sentinel must not rerun')] });
          const investigatorModel = scriptedModel({ id: 'investigator-test', turns: [new Error('Investigator must not rerun')] });
          const coordinator = new NightOpsRecoveryCoordinator(options, new NightOpsTriageCoordinator({ ...options, stores, sentinelModel, investigatorModel }));
          const secondRecovery = await coordinator.reconcileAndResumeIncidents(runId);
          expect(secondRecovery).toMatchObject([{ runId, incidentId, interruptedStage: 'REPAIR_STARTED', resumedStage: 'PR_READY',
            resumedFromCheckpointId: checkpoints.at(-1)?.checkpointId,
            duplicatesPrevented: ['sentinel', 'investigator', 'tirion', 'git_commit_patch'], reconciledEffects: [commitKey] }]);
          expect(await coordinator.reconcileAndResumeIncidents(runId)).toEqual([]);
          expect(db.listRecoveryEvents(runId)).toEqual([...firstRecovery, ...secondRecovery]);
          expect(persistedRecoveries()).toEqual([...firstRecovery, ...secondRecovery]);
          const events = readFileSync(join(run, 'events.jsonl'), 'utf8').trimEnd().split('\n')
            .map((line) => RunEventRecordSchema.parse(JSON.parse(line)));
          expect(events.filter(({ kind }) => kind === 'reconciliation.completed').map(({ details }) => details?.interruptedStage))
            .toEqual(['INVESTIGATING', 'REPAIR_STARTED']);
          expect(db.listIncidentCheckpoints(incidentId).slice(0, checkpoints.length)).toEqual(checkpoints);
          expect(db.listIncidents()).toMatchObject([{ runId, incidentId, workflowRunId, branchName, currentStage: 'PR_READY', attempt: 1,
            prNumber: 1, repairPatch: { afterCommitSha: head }, verificationVerdict: { prState: 'READY', sonarReport: { status: 'OK' } } }]);
          expect(db.listAgentRuns(incidentId).map(({ agent }) => agent)).toEqual(['sentinel', 'investigator']);
          expect(sentinelModel.calls).toBe(0);
          expect(investigatorModel.calls).toBe(0);
          for (const actor of ['sentinel', 'investigator', 'tirion', 'verification']) {
            expect(readFileSync(join(root, `${actor}.calls`), 'utf8')).toBe('call\n');
          }
          expect(db.getSideEffect(commitKey)).toMatchObject({ status: 'SUCCEEDED', outcome: { afterCommitSha: head } });
          expect(db.listPendingSideEffects(incidentId)).toEqual([]);
          for (const repo of [workspace, origin]) {
            expect(refs(repo)).toBe(`main\n${branchName}`);
            expect(git(repo, 'rev-list', `${base}..${branchName}`)).toBe(head);
            expect(git(repo, 'rev-parse', 'main')).toBe(base);
          }
          expect(api.prs).toMatchObject([{ number: 1, draft: false, head: { ref: branchName, sha: head } }]);
          expect(api.calls.filter((call) => call.startsWith('POST '))).toEqual(['POST /repos/org/repo/pulls', 'POST /graphql']);
        } finally { stores.close(); }
      } finally { db.close(); }
    } finally { await api.close(); }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }); }
}, 120_000);
