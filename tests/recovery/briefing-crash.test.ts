import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NightOpsDatabase, NightOpsLessonMemory, openOmegaWorkflowStores, RunLogWriter } from '@nightops/persistence';
import { validateRunEvidence } from '@nightops/reporting';
import { MorningReportSchema, ShiftSummarySchema } from '@nightops/shared';
import { expect, it } from 'vitest';
import { briefingModel, closeShift } from './briefing-fixture.js';
import { killAtReadyFile } from './crash-process.js';
import { git, makeRepository, makeScripts, openMockApis, optionsFor } from './remediation-fixture.js';

it('recovers shift closeout after an OS kill inside Morning Briefing following artifact publication', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-briefing-crash-'));
  try {
    const base = makeRepository(root);
    makeScripts(root);
    const api = await openMockApis(root);
    try {
      const path = join(root, 'test.sqlite');
      const reports = join(root, 'reports');
      const lessons = join(root, 'lessons.sqlite');
      const readReport = () => MorningReportSchema.parse(JSON.parse(readFileSync(join(reports, 'morning-report.json'), 'utf8')));
      writeFileSync(join(root, 'child.json'), JSON.stringify({ url: api.url, point: 'briefing' }));
      const { code, signal } = await killAtReadyFile(new URL('./remediation-child.ts', import.meta.url), root, 'briefing');
      if (process.platform === 'win32') expect(code).not.toBe(0);
      else expect(signal).toBe('SIGKILL');

      const db = new NightOpsDatabase(path);
      try {
        const pending = db.listIncidents()[0];
        if (!pending?.branchName || !pending.repairPatch) throw new Error('Missing verified incident at briefing interruption');
        const { runId, incidentId, branchName } = pending;
        const head = pending.repairPatch.afterCommitSha;
        const options = optionsFor(db, root, api.url);
        const log = new RunLogWriter(options.runsDir, runId, 'SHIFT');
        const run = log.directory;
        const unfinished = ShiftSummarySchema.parse(JSON.parse(readFileSync(join(run, 'summary.json'), 'utf8')));
        expect(unfinished).toMatchObject({ status: 'RUNNING', endedAtUtc: null, incidents: [{ incidentId, currentStage: 'PR_READY' }] });
        expect(db.getShiftRun(runId)).toMatchObject({ status: 'RUNNING', endedAtUtc: null });
        const checkpoints = db.listIncidentCheckpoints(incidentId);
        expect(checkpoints.at(-1)?.currentStage).toBe('PR_READY');
        expect(db.listIncidents(runId)).toEqual([pending]);
        const passport = db.getEvidencePassport(incidentId);
        expect(passport).toMatchObject({ outcomeStage: 'PR_READY', nextDeveloperAction: { prState: 'READY', prNumber: 1 } });
        const artifactsBefore = readReport();
        expect(artifactsBefore).toMatchObject({ runId, endedAtUtc: null, readyPullRequests: [{ incidentId, number: 1 }] });
        expect(readFileSync(join(run, 'morning-report.md'), 'utf8')).toContain(incidentId);
        const pendingBriefing = log.readEvents().filter(({ kind }) => kind.startsWith('morning-briefing.'));
        expect(pendingBriefing.map(({ kind }) => kind)).toEqual(['morning-briefing.started']);
        expect(log.readEvents().some(({ kind }) => kind === 'reporting.transition' || kind === 'shift.completed')).toBe(false);
        const interruptedStart = pendingBriefing[0]?.timestamp;
        expect(interruptedStart).toBeTruthy();
        const apiCalls = [...api.calls];
        const receipts = db.listSideEffects();
        const stores = await openOmegaWorkflowStores(path);
        try {
          const memory = await NightOpsLessonMemory.open(lessons);
          try {
            const readLessons = () => memory.recallSimilarLessons('Wrong value', 5, 'SHIFT');
            const priorLessons = await readLessons();
            expect(priorLessons).toHaveLength(1);
            expect(priorLessons[0]?.content).toContain(`Incident: ${incidentId}`);
            const model = briefingModel();
            const summary = await closeShift(options, stores, root, memory, model);
            expect(model.calls).toBe(4);
            expect((await readLessons()).map(({ id, content }) => ({ id, content })))
              .toEqual(priorLessons.map(({ id, content }) => ({ id, content })));
            expect(summary).toMatchObject({ runId, status: 'COMPLETED', pollCount: 0, incidents: [{ incidentId, currentStage: 'COMPLETED' }],
              counts: { incidentsTotal: 1, repairsVerified: 1 } });
            const final = db.getShiftRun(runId);
            expect(final).toMatchObject({ runId, status: 'COMPLETED', endedAtUtc: summary.endedAtUtc });
            expect(summary.endedAtUtc).not.toBeNull();
            expect(ShiftSummarySchema.parse(JSON.parse(readFileSync(join(run, 'summary.json'), 'utf8')))).toEqual(summary);
            expect(db.listIncidents(runId)).toMatchObject([{ incidentId, branchName, currentStage: 'COMPLETED', attempt: 1, prNumber: 1 }]);
            expect(db.getEvidencePassport(incidentId)).toEqual(passport);
            expect(db.listIncidentCheckpoints(incidentId).slice(0, checkpoints.length)).toEqual(checkpoints);
            expect(db.listIncidentCheckpoints(incidentId).slice(checkpoints.length).map(({ currentStage }) => currentStage)).toEqual(['REPORTED', 'COMPLETED']);
            const events = log.readEvents();
            const briefings = events.filter(({ kind }) => kind.startsWith('morning-briefing.'));
            expect(briefings.map(({ kind }) => kind))
              .toEqual(['morning-briefing.started', 'morning-briefing.started', 'morning-briefing.completed', 'morning-briefing.recovered']);
            const runtimeRunId = briefings[2]?.details?.runtimeRunId;
            expect(runtimeRunId).toBeTruthy();
            expect(briefings[3]).toMatchObject({ runId, stage: 'REPORTING', result: 'SUCCEEDED',
              details: { interruptedStartedAtUtc: interruptedStart, runtimeRunId } });
            expect(events.filter(({ kind }) => kind === 'reporting.transition').map(({ details }) => details?.to)).toEqual(['REPORTED', 'COMPLETED']);
            expect(events.filter(({ kind }) => kind === 'shift.completed')).toHaveLength(1);
            expect(events.at(-1)).toMatchObject({ kind: 'shift.completed', timestamp: summary.endedAtUtc });
            expect(db.listRecoveryEvents(runId)).toEqual([]); // This was a shift-level recovery, not an incident restart.
            expect(existsSync(join(run, 'recovery.jsonl'))).toBe(false);
            const report = readReport();
            expect(report).toMatchObject({ runId, endedAtUtc: summary.endedAtUtc, readyPullRequests: artifactsBefore.readyPullRequests,
              counts: { totalIncidents: 1, fixedIncidents: 1, readyPullRequests: 1 } });
            expect(readdirSync(reports).sort()).toEqual(['morning-report.html', 'morning-report.json', 'morning-report.md']);
            expect(readFileSync(join(run, 'morning-report.md'), 'utf8')).toBe(readFileSync(join(reports, 'morning-report.md'), 'utf8'));
            expect(readFileSync(join(reports, 'morning-report.html'), 'utf8')).toContain(incidentId);
            expect(readdirSync(join(run, 'incidents'))).toEqual([`${incidentId}.json`]);
            expect(validateRunEvidence(run, { minHours: 0, requireReport: true })).toMatchObject({ valid: true, errors: [] });
            expect(db.listSideEffects()).toEqual(receipts);
            expect(api.calls).toEqual(apiCalls);
            expect(api.prs).toMatchObject([{ number: 1, draft: false, head: { ref: branchName, sha: head } }]);
            for (const repo of [join(root, 'repo'), join(root, 'origin')]) {
              expect(git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).toBe(`main\n${branchName}`);
              expect(git(repo, 'rev-list', `${base}..${branchName}`)).toBe(head);
            }
          } finally { memory.close(); }
        } finally { stores.close(); }
      } finally { db.close(); }
    } finally { await api.close(); }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }); }
}, 120_000);
