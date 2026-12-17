import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptedModel, type ScriptedTurn } from '@future-agi/omega-core/testing';
import { normalizeIncidentEvidence } from '@nightops/agents';
import { GitHubClient, SandboxVerificationRunner, SonarQubeClient, TirionRepairRunner } from '@nightops/integrations';
import { NightOpsDatabase, NightOpsLessonMemory, openOmegaWorkflowStores } from '@nightops/persistence';
import { MorningReportSchema, createRunId, type InvestigationPlan } from '@nightops/shared';
import { NightOpsPipelineCoordinator } from '@nightops/workflows';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { failure } from '../recovery/triage-fixture.js';

const tool = (name: string, args = {}): ScriptedTurn => ({ toolCalls: [{ name, id: name, arguments: args }] });
function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

it('runs all five agents, preserves outcomes without merging, and recalls the new lesson after reopen', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-five-'));
  const path = join(root, 'nightops.sqlite');
  const lessons = join(root, 'lessons.sqlite');
  const file = 'value.txt';
  try {
    git(root, 'init', '--bare', '--initial-branch=main', 'origin');
    git(root, 'clone', 'origin', 'repo');
    const workspaceRoot = join(root, 'repo');
    const origin = join(root, 'origin');
    writeFileSync(join(workspaceRoot, file), 'broken\n');
    git(workspaceRoot, 'add', file);
    const sha = git(workspaceRoot, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit-tree', git(workspaceRoot, 'write-tree'), '-m', 'Fixture');
    git(workspaceRoot, 'update-ref', 'refs/heads/main', sha);
    git(workspaceRoot, 'push', 'origin', 'main');
    const tirion = join(root, 'tirion.cjs');
    const verify = join(root, 'verify.cjs');
    writeFileSync(tirion, `require('node:fs').writeFileSync('${file}', 'fixed\\n');`);
    writeFileSync(verify, `const ok = require('node:fs').readFileSync('${file}', 'utf8').trim() === 'fixed';
      console.log('NIGHTOPS_TEST_COUNTS ' + JSON.stringify({passed:Number(ok),failed:Number(!ok),skipped:0})); process.exitCode = Number(!ok);`);
    const calls: string[] = [];
    let pr: { number: number; node_id: string; html_url: string; state: string; draft: boolean;
      head: { ref: string; sha: string }; base: { ref: string } } | undefined;
    const fetch = vi.fn<typeof globalThis.fetch>((url, init) => {
      const target = new URL(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
      const route = target.pathname;
      calls.push(`${init?.method ?? 'GET'} ${route}`);
      const reply = (data: unknown) => Promise.resolve(Response.json(data));
      if (route.endsWith('/pulls') && init?.method === 'POST') {
        if (typeof init.body !== 'string') throw new Error('Missing draft payload');
        const { head, base } = z.object({ head: z.string(), base: z.string(), draft: z.literal(true) }).parse(JSON.parse(init.body));
        pr = { number: 1, node_id: 'pr-1', html_url: 'https://example.com/pr/1', state: 'open', draft: true,
          head: { ref: head, sha: git(origin, 'rev-parse', `refs/heads/${head}`) }, base: { ref: base } };
        return reply(pr);
      }
      if (route.endsWith('/pulls')) return reply(pr ? [pr] : []);
      if (!pr) throw new Error('Expected a draft PR');
      if (route.endsWith('/pulls/1')) return reply(pr);
      if (route === '/graphql') {
        expect(init?.body).toContain('markPullRequestReadyForReview');
        pr.draft = false;
        return reply({ data: { markPullRequestReadyForReview: { pullRequest: { id: pr.node_id, isDraft: false, headRefOid: pr.head.sha } } } });
      }
      if (route === '/api/ce/component') return reply({ current: { id: 'ce-1', status: 'SUCCESS', analysisId: 'analysis-1', revision: pr.head.sha }, queue: [] });
      if (route === '/api/qualitygates/project_status') {
        expect(target.searchParams.get('analysisId')).toBe('analysis-1');
        return reply({ projectStatus: { status: 'OK' } });
      }
      if (route === '/api/issues/search') return reply({ issues: [] });
      throw new Error(`Unexpected fake API path: ${route}`);
    });
    const db = new NightOpsDatabase(path);
    const runId = createRunId('DEMO');
    const runsDir = join(root, 'runs');
    const reportsDir = join(root, 'reports');
    try {
      const stores = await openOmegaWorkflowStores(path);
      try {
        const memory = await NightOpsLessonMemory.open(lessons);
        try {
          const repaired = { ...failure, repository: 'org/repo', commitSha: sha, target: 'value assertion', evidence: ['Expected fixed, received broken'] };
          const unsafe = { ...repaired, target: 'Ambiguous authentication failure', evidence: ['Authentication source missing'] };
          const first = normalizeIncidentEvidence(repaired);
          const second = normalizeIncidentEvidence(unsafe);
          const prior = await memory.rememberIncidentLesson({ incidentId: 'prior-shift', repository: repaired.repository,
            target: repaired.target, failureCategory: repaired.failureCategory, outcomeStage: 'PR_READY',
            rootCause: 'Incorrect value', resolutionSummary: 'Corrected the value', tags: ['value'], mode: 'DEMO' });
          db.createShiftRun({ runId, mode: 'DEMO', status: 'RUNNING', startedAtUtc: repaired.detectedAtUtc, endedAtUtc: null });
          const plan: InvestigationPlan = { incidentId: first.incidentId, probableRootCause: 'Incorrect value', confidence: 0.9,
            evidenceCitations: [{ file, line: 1, excerpt: 'broken' }], similarMemoryIds: [prior, 'not-returned-by-memory'],
            repairEligibility: 'ELIGIBLE', escalationReason: null,
            remediationPlan: { targetFiles: [file], constraints: [], expectedChecks: ['test'], doNotTouch: [] } };
          const investigatorModel = scriptedModel({ id: 'investigator-test', turns: [tool('memory_recall_similar_incidents', { query: 'value assertion' }),
            JSON.stringify(plan), JSON.stringify({ ...plan, incidentId: second.incidentId, confidence: 0.2, repairEligibility: 'ESCALATE' })] });
          const sentinelModel = scriptedModel({ id: 'sentinel-test', turns: [JSON.stringify(first), JSON.stringify(second)] });
          const coordinator = new NightOpsPipelineCoordinator({ database: db, stores, memory, runsDir, reportsDir, investigatorModel, sentinelModel,
            repairEngineerModel: scriptedModel({ id: 'repair-test', turns: [tool('git_prepare_worktree'), tool('tirion_run_repair'),
              tool('git_capture_diff_stats'), () => JSON.stringify(db.getSideEffect(`git_commit_patch:${first.incidentId}:a1`)?.outcome)] }),
            qualityGuardianModel: scriptedModel({ id: 'quality-test', turns: [tool('verification_gate_evidence'),
              JSON.stringify({ incidentId: first.incidentId, attempt: 1, checks: [], testsBefore: null, testsAfter: null, prState: 'NONE', verdict: 'LOCAL_PASSED' })] }),
            morningBriefingModel: scriptedModel({ id: 'brief-test', turns: [tool('db_list_shift_records'), tool('memory_store_lesson'),
              tool('report_write_artifacts'), '{"status":"ARTIFACTS_WRITTEN"}'] }),
            remediation: { github: new GitHubClient({ allowedRepos: [repaired.repository], fetch }),
              sonar: new SonarQubeClient({ organization: 'org', projectKey: 'repo', fetch }),
              tirion: new TirionRepairRunner({ sessionStorePath: join(root, 'sessions.json'), executable: process.execPath, args: [tirion] }),
              verifier: new SandboxVerificationRunner({ commands: [{ name: 'test', command: process.execPath, args: [verify] }] }),
              pushDestination: origin, sonarPollIntervalMs: 10, sonarTimeoutMs: 2_000 },
          });
          const report = await coordinator.run(runId, [{ input: repaired, workspaceRoot }, { input: repaired, workspaceRoot }, { input: unsafe, workspaceRoot }]);
          expect(sentinelModel.calls).toBe(2);
          expect(investigatorModel.calls).toBe(3);
          expect(calls.filter((call) => call.endsWith('POST /repos/org/repo/pulls'))).toHaveLength(1);
          expect(readFileSync(join(runsDir, runId, 'events.jsonl'), 'utf8')).toContain('incident.duplicate_prevented');
          expect(db.listIncidents(runId).map(({ currentStage }) => currentStage)).toEqual(['COMPLETED', 'COMPLETED']);
          expect(db.getIncident(first.incidentId)?.plan?.similarMemoryIds).toEqual([prior]);
          expect(db.listEvidencePassports(runId).map(({ outcomeStage }) => outcomeStage)).toEqual(['PR_READY', 'ESCALATED']);
          expect(db.listAgentRuns(first.incidentId).map(({ agent }) => agent)).toEqual(['sentinel', 'investigator', 'repair-engineer', 'quality-guardian']);
          expect(db.listIncidentCheckpoints(first.incidentId).slice(-2).map(({ currentStage }) => currentStage)).toEqual(['REPORTED', 'COMPLETED']);
          expect(pr?.draft).toBe(false);
          expect(calls.some((call) => call.includes('/merge'))).toBe(false);
          expect(report.readyPullRequests).toMatchObject([{ number: 1, incidentId: first.incidentId }]);
          expect(report.unresolvedIncidents).toMatchObject([{ incidentId: second.incidentId, outcomeStage: 'ESCALATED' }]);
          const run = join(runsDir, runId);
          expect(readFileSync(join(run, 'summary.json'), 'utf8')).toContain('morning-briefing');
          expect(readFileSync(join(run, 'morning-report.md'), 'utf8')).toContain(second.incidentId);
          for (const type of ['md', 'html']) expect(readFileSync(join(reportsDir, `morning-report.${type}`), 'utf8')).toContain('DEMO');
          expect(MorningReportSchema.parse(JSON.parse(readFileSync(join(reportsDir, 'morning-report.json'), 'utf8')))).toEqual(report);
        } finally { memory.close(); }
      } finally { stores.close(); }
    } finally { db.close(); }
    const reopened = await NightOpsLessonMemory.open(lessons);
    try {
      expect((await reopened.recallSimilarLessons('value assertion', 5, 'DEMO')).filter(({ content }) => content.includes('Outcome: PR_READY'))).toHaveLength(2);
    } finally { reopened.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 45_000);
