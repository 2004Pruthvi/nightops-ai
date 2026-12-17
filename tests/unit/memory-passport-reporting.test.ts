import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildEvidencePassport, normalizeIncidentEvidence } from '@nightops/agents';
import { NightOpsDatabase, NightOpsLessonMemory, RunLogWriter } from '@nightops/persistence';
import { composeMorningReport, writeMorningReportArtifacts } from '@nightops/reporting';
import { createRunId, EvidencePassportSchema, MorningReportSchema, type ShiftRun } from '@nightops/shared';
import { expect, it } from 'vitest';
import { failure } from '../recovery/triage-fixture.js';

it('recalls redacted lessons and persists explicit associations across a reopen', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-lessons-'));
  const path = join(root, 'memory.sqlite');
  const token = 'ghp_fixtureSecret';
  try {
    const memory = await NightOpsLessonMemory.open(path);
    const ids: string[] = [];
    try {
      for (const incidentId of ['first', 'second']) {
        ids.push(await memory.rememberIncidentLesson({ incidentId, repository: incidentId === 'first' ? 'Org/Repo' : 'ORG/REPO',
          failureCategory: 'CI_TEST_FAILURE', target: `Deploy assertion ${incidentId}`, outcomeStage: 'PR_READY',
          rootCause: `Wrong deploy value ${token}`,
          resolutionSummary: 'Corrected deploy value', tags: [token], mode: 'DEMO' }));
      }
      await expect(memory.recallSimilarLessons(' ')).resolves.toEqual([]);
    } finally { memory.close(); }
    const reader = new DatabaseSync(path, { readOnly: true });
    try {
      const edges = reader.prepare('SELECT src_id, dst_id, weight FROM assoc_edges').all();
      expect(edges).toHaveLength(2);
      // Omega adds a weight of 1 on co-storage. The extra weight proves that our category match called associate.
      expect(edges).toEqual(expect.arrayContaining([
        { src_id: ids[0], dst_id: ids[1], weight: 2 }, { src_id: ids[1], dst_id: ids[0], weight: 2 },
      ]));
      expect(JSON.stringify(reader.prepare('SELECT * FROM memories').all())).not.toContain(token);
      const persistedTags = JSON.stringify(reader.prepare('SELECT * FROM tags').all());
      expect(persistedTags).not.toContain(token);
      expect(persistedTags).not.toContain(token.toLowerCase());
    } finally { reader.close(); }
    const reopened = await NightOpsLessonMemory.open(path);
    try {
      const hits = await reopened.recallSimilarLessons('deploy assertion', 2, 'DEMO');
      expect(hits.map(({ id }) => id)).toEqual(expect.arrayContaining(ids));
      expect(hits.every(({ content, tags }) => content.includes('Mode: DEMO') && tags.includes('[redacted]'))).toBe(true);
      await expect(reopened.recallSimilarLessons('deploy assertion', 2, 'SHIFT')).resolves.toEqual([]);
    } finally { reopened.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('persists both twelve-question outcomes and generates redacted standalone DEMO artifacts', () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-brief-'));
  const runId = createRunId('DEMO');
  const timestamp = failure.detectedAtUtc;
  const mode = 'DEMO';
  const shift: ShiftRun = { runId, mode, status: 'COMPLETED', startedAtUtc: timestamp, endedAtUtc: timestamp };
  const token = 'ghp_fixtureSecret';
  const file = 'value.txt';
  const sha = 'a'.repeat(40);
  const afterSha = 'b'.repeat(40);
  const path = join(root, 'nightops.sqlite');
  try {
    const database = new NightOpsDatabase(path);
    try {
      database.createShiftRun(shift);
      for (const stage of ['PR_READY', 'ESCALATED'] as const) {
        const input = { ...failure, target: `${stage} <script>alert(1)</script> ${token}`, evidence: [token] };
        const { incident } = database.upsertIncident(normalizeIncidentEvidence(input), { runId, workflowRunId: stage, input, workspaceRoot: root });
        const { incidentId } = incident;
        const branchName = 'nightops/fix-incident-a1';
        if (stage === 'PR_READY') database.updateRemediationFields(incidentId, { attempt: 1, repairPatch: { incidentId, attempt: 1, branchName,
          beforeCommitSha: sha, afterCommitSha: afterSha, worktreePath: root, changedFiles: [{ path: file, insertions: 1, deletions: 1 }],
          unifiedDiff: `+<script> ${token}`, tirionSessionId: 'tirion-1', tirionExitCode: 0, tirionSummary: 'Fixed value' },
          verificationVerdict: { incidentId, attempt: 1, checks: [{ name: 'build', exitCode: 0, stdout: '', stderr: '', timedOut: false }],
            testsBefore: { passed: 4, failed: 1, skipped: 0 }, testsAfter: { passed: 5, failed: 0, skipped: 0 },
            prState: 'READY', prNumber: 1, prUrl: 'https://example.com/pr/1', verdict: 'VERIFIED_PR_READY',
            sonarReport: { status: 'OK', analysisId: 'analysis-1', ceTaskId: 'ce-1', notes: 'PR gate passed' } } });
        const row = database.getIncident(incidentId);
        if (!row) throw new Error('Missing fixture incident');
        const passport = buildEvidencePassport({ shift, incident: { ...row, currentStage: stage }, checkpoints: [], agentRuns: [], recoveryEvents: [] });
        expect(Object.keys(EvidencePassportSchema.parse(passport))).toEqual(expect.arrayContaining([
          'whatFailed', 'failedAtUtc', 'detectedAtUtc', 'evidenceCollected', 'rootCause', 'repairSelectionRationale', 'changedFiles',
          'tirionOutput', 'testsBefore', 'testsAfter', 'sonarReport', 'interruptionHistory', 'nextDeveloperAction',
        ]));
        if (stage === 'PR_READY') {
          expect(passport).toMatchObject({ testsBefore: { failed: 1 }, testsAfter: { passed: 5, buildPassed: true, lintPassed: null },
            tirionOutput: { afterCommitSha: afterSha }, sonarReport: { status: 'OK', analysisId: 'analysis-1' }, nextDeveloperAction: { prNumber: 1 } });
        } else {
          expect(passport).toMatchObject({ testsBefore: { failed: null }, tirionOutput: { afterCommitSha: null },
            sonarReport: { status: null }, nextDeveloperAction: { prNumber: null } });
        }
        expect(database.upsertEvidencePassport(passport)).toEqual(passport);
        expect(database.getEvidencePassport(incidentId)).toEqual(passport);
      }
    } finally { database.close(); }
    const reopened = new NightOpsDatabase(path);
    try {
      expect(reopened.listEvidencePassports(runId)).toHaveLength(2);
      const report = composeMorningReport(reopened, runId, new Date(timestamp));
      expect(report.counts).toMatchObject({ fixedIncidents: 1, unresolvedIncidents: 1, readyPullRequests: 1 });
      const reportsDir = join(root, 'reports');
      const log = new RunLogWriter(join(root, 'runs'), runId);
      report.unresolvedIncidents[0]?.action.checklist.push(token);
      writeMorningReportArtifacts({ report, reportsDir, runDirectory: log.directory });
      const read = (name: string) => readFileSync(join(reportsDir, `morning-report.${name}`), 'utf8');
      const html = read('html');
      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;');
      expect(MorningReportSchema.parse(JSON.parse(read('json'))).mode).toBe('DEMO');
      for (const format of ['html', 'json', 'md']) {
        expect(read(format)).toContain('DEMO');
        expect(read(format)).not.toContain(token);
      }
      expect(readFileSync(join(log.directory, 'morning-report.md'), 'utf8')).toBe(read('md'));
      expect(readdirSync(reportsDir)).toHaveLength(3);
    } finally { reopened.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
