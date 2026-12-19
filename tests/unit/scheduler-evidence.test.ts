import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeIncidentEvidence } from '@nightops/agents';
import { GitHubClient, SonarQubeClient } from '@nightops/integrations';
import { NightOpsDatabase, RunLogWriter, openOmegaWorkflowStores, writeShiftControl } from '@nightops/persistence';
import { validateRunEvidence } from '@nightops/reporting';
import { createRunId, loadNightOpsConfig, redactJsonRecord, type ShiftSummary } from '@nightops/shared';
import { NightOpsShiftScheduler, discoverRepositoryFailures } from '@nightops/workflows';
import { expect, it, vi } from 'vitest';
import { failure } from '../recovery/triage-fixture.js';

it('persists Omega epochs, logs honest poll results, interrupts, and resumes the same shift', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-scheduler-'));
  const dbPath = join(root, 'worker.sqlite');
  const runsDir = join(root, 'runs');
  const database = new NightOpsDatabase(dbPath);
  const stores = await openOmegaWorkflowStores(dbPath);
  try {
    const controller = new AbortController();
    const incident = normalizeIncidentEvidence(failure);
    let polls = 0;
    const runRegressionCheck = vi.fn(() => Promise.resolve({ exitCode: 1, timedOut: true, counts: null,
      diagnosticTail: 'Runner timed out while using Bearer synthetic_regression_fixture' }));
    const options = { database, stores, runsDir, reportsDir: join(root, 'reports'), pollIntervalSeconds: 0.002,
      runRegressionCheck, regressionEveryCycles: 1, runPipeline: (runId: string) => {
        database.upsertIncident(incident, { runId, input: failure, workflowRunId: 'workflow', workspaceRoot: root });
        for (const stage of ['INVESTIGATING', 'ESCALATED', 'REPORTED', 'COMPLETED'] as const) database.updateIncidentStage(incident.incidentId, stage);
        return Promise.resolve();
      } };
    const first = await new NightOpsShiftScheduler({ ...options, signal: controller.signal, discover: () => {
      polls++;
      if (polls === 3) controller.abort();
      return Promise.resolve({ failures: polls === 2 ? [{ input: failure, workspaceRoot: root }] : [], pollErrors: [] });
    } }).run();
    expect(first).toMatchObject({ status: 'INTERRUPTED', pollCount: 2, idlePollCount: 1, activePollCount: 1 });
    const resumed = await new NightOpsShiftScheduler({ ...options, once: true, discover: () => Promise.resolve({ failures: [], pollErrors: [] }) }).run();
    expect(resumed).toMatchObject({ runId: first.runId, status: 'COMPLETED', pollCount: 3, idlePollCount: 2, activePollCount: 1 });
    expect(await stores.durableRunStore.list('succeeded')).toHaveLength(3);
    expect(runRegressionCheck).toHaveBeenCalledTimes(3);
    expect(resumed.regressionChecks).toHaveLength(3);
    const run = new RunLogWriter(runsDir, resumed.runId, 'SHIFT');
    const diagnostic = { failureKind: 'TIMEOUT', diagnosticTail: 'Runner timed out while using [REDACTED]' };
    expect(resumed.regressionChecks[0]).toMatchObject(diagnostic);
    const events = run.readEvents();
    expect(events.find(({ kind }) => kind === 'regression.checked')?.details).toMatchObject(diagnostic);
    expect(events.find(({ kind }) => kind === 'IDLE_POLL')?.details?.nextCycleAtUtc).toBeTypeOf('string');
    expect(events.findLast(({ kind }) => kind === 'IDLE_POLL')?.details?.nextCycleAtUtc).toBeUndefined();
    const mirrorPath = join(runsDir, 'night-shift.log');
    run.writeEvent({ runId: run.runId, timestamp: new Date().toISOString(), kind: 'observability.test', error: 'Bearer synthetic_fixture_secret' });
    const mirror = readFileSync(mirrorPath, 'utf8');
    expect(mirror).toContain('IDLE_POLL');
    expect(mirror).toContain('shift.interrupted');
    expect(mirror).toContain('[REDACTED]');
    expect(mirror).not.toContain('synthetic_fixture_secret');
    const demo = new RunLogWriter(runsDir, createRunId('DEMO'), 'SHIFT');
    demo.writeEvent({ runId: demo.runId, timestamp: new Date().toISOString(), kind: 'shift.started' });
    expect(readFileSync(mirrorPath, 'utf8')).toBe(mirror);
    expect(readFileSync(join(run.directory, 'incidents', `${incident.incidentId}.json`), 'utf8')).toContain(incident.incidentId);
    expect(readFileSync(join(run.directory, 'morning-report.md'), 'utf8')).toContain('Elapsed:');
  } finally { stores.close(); database.close(); rmSync(root, { recursive: true, force: true }); }
});

it('waits while paused, resumes discovery, and stops with a flushed summary without dispatching a new incident', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-control-'));
  const dbPath = join(root, 'worker.sqlite');
  const runsDir = join(root, 'runs');
  const controlPath = join(root, 'control.json');
  const database = new NightOpsDatabase(dbPath);
  const stores = await openOmegaWorkflowStores(dbPath);
  const runPipeline = vi.fn(() => Promise.resolve());
  const discover = vi.fn(() => {
    writeShiftControl(controlPath, 'STOPPED', 'Stop before dispatch');
    return Promise.resolve({ failures: [{ input: failure, workspaceRoot: root }], pollErrors: [] });
  });
  writeShiftControl(controlPath, 'PAUSED');
  const scheduler = new NightOpsShiftScheduler({ database, stores, runsDir, controlPath, discover, runPipeline });
  const run = scheduler.run();
  try {
    const shift = database.getLatestShiftRun();
    if (!shift) throw new Error('Scheduler did not persist the shift');
    const log = new RunLogWriter(runsDir, shift.runId);
    expect(log.readEvents().map((event) => event.kind)).toEqual(['shift.started', 'shift.paused']);
    expect(discover).not.toHaveBeenCalled();
    writeShiftControl(controlPath, 'RUNNING');
    const summary = await run;
    expect(summary).toMatchObject({ runId: shift.runId, status: 'INTERRUPTED', counts: { incidentsTotal: 0 } });
    expect(discover).toHaveBeenCalledOnce();
    expect(runPipeline).not.toHaveBeenCalled();
    expect(log.readEvents().map((event) => event.kind)).toContain('shift.stopped');
    expect(JSON.parse(readFileSync(join(log.directory, 'summary.json'), 'utf8'))).toMatchObject({ status: 'INTERRUPTED' });
  } finally {
    writeShiftControl(controlPath, 'STOPPED');
    try { await run; } finally { stores.close(); database.close(); rmSync(root, { recursive: true, force: true }); }
  }
});

it('polls only allowlisted repositories, bounds and redacts CI evidence, and separately admits maintenance Sonar findings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-discovery-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const database = new NightOpsDatabase(':memory:');
  try {
    git('init');
    git('remote', 'add', 'origin', 'https://github.com/org/repo');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'fixture');
    const sha = git('rev-parse', 'HEAD');
    const config = loadNightOpsConfig({ NIGHTOPS_ALLOWED_REPOS: 'org/ci,org/repo,org/limited', SONAR_ORG: 'org', SONAR_PROJECT_KEY: 'org_repo' });
    const paths: string[] = [];
    const fetcher: typeof fetch = (arg) => {
      const path = new URL(arg instanceof Request ? arg.url : arg).pathname;
      paths.push(path);
      if (path.includes('/limited/')) return Promise.resolve(new Response('limited', { status: 429 }));
      if (path.includes('/ci/') && path.endsWith('/runs')) return Promise.resolve(Response.json({ workflow_runs: [{ id: 2, name: 'Build',
        head_sha: sha, html_url: 'https://github.com/org/ci/actions/runs/2', conclusion: 'failure', updated_at: '2026-01-01T00:00:00Z' }] }));
      if (path.endsWith('/runs')) return Promise.resolve(Response.json({ workflow_runs: [] }));
      if (path.endsWith('/jobs')) return Promise.resolve(Response.json({ jobs: [{ id: 3, name: 'test', status: 'completed', conclusion: 'failure' }] }));
      if (path.endsWith('/logs')) return Promise.resolve(new Response(
        `${'Setting up auth GITHUB_TOKEN\n'.repeat(1_000)}${'Compiling workspace\n'.repeat(500)}Assertion failed ghp_synthetic_token\n`));
      return Promise.resolve(Response.json({ issues: [{ key: 'issue', rule: 'rule', component: 'src', message: 'Maintenance', type: 'CODE_SMELL' },
        { key: 'security', rule: 'rule', component: 'src', message: 'Security', type: 'VULNERABILITY' }] }));
    };
    const github = new GitHubClient({ allowedRepos: config.NIGHTOPS_ALLOWED_REPOS, fetch: fetcher });
    const logs = vi.spyOn(github, 'getJobLogs');
    const sonar = new SonarQubeClient({ organization: 'org', projectKey: 'org_repo', fetch: fetcher });
    const poll = () => discoverRepositoryFailures({ config, database, github, sonar, workspaceRoot: root, maxRunsPerRepo: 1 });
    const result = await poll();
    expect(result.telemetry).toEqual({ repositoriesInspected: 3, workflowsInspected: 1, jobsInspected: 1, sonarIssuesExamined: 2,
      candidatesDiscovered: 2, eligibleIncidents: 2, ignoredReasons: {} });
    expect(result.failures.map(({ input }) => input.failureCategory)).toEqual(['CI_TEST_FAILURE', 'SONAR_ISSUE']);
    const evidence = result.failures[0]?.input.evidence[0] ?? '';
    expect(evidence).toMatch(/^(?:Compiling workspace\n)+Assertion failed \[REDACTED\]\n$/);
    expect(Buffer.byteLength(evidence)).toBeLessThanOrEqual(8_192);
    expect(logs).toHaveBeenCalledWith('org/ci', 3, 8_192, { tail: true });
    expect(paths.filter((path) => path === '/api/issues/search')).toHaveLength(1);
    expect(result.pollErrors).toMatchObject([{ repository: 'org/limited', source: 'GitHub' }]);
    expect(result.pollErrors[0]?.error).toContain('rate limit');
    const runId = createRunId();
    database.createShiftRun({ runId, mode: 'SHIFT', status: 'RUNNING', startedAtUtc: new Date().toISOString(), endedAtUtc: null });
    for (const { input, workspaceRoot } of result.failures) {
      database.upsertIncident(normalizeIncidentEvidence(input), { runId, input, workspaceRoot, workflowRunId: input.failureCategory });
    }
    const duplicate = await poll();
    expect(duplicate.failures).toEqual([]);
    expect(duplicate.telemetry?.ignoredReasons).toEqual({ already_processed: 2 });
    const inadmissible = await discoverRepositoryFailures({ config, database, workspaceRoot: root, admit: () => false, github: {
      listFailedWorkflowRuns: async (repo) => (await github.listFailedWorkflowRuns(repo)).flatMap((run) => [run, { ...run, event: 'pull_request' }]),
      getWorkflowRunJobs: github.getWorkflowRunJobs.bind(github), getJobLogs: github.getJobLogs.bind(github),
    } });
    expect(inadmissible.telemetry?.ignoredReasons).toEqual({ non_matching_head: 1, pull_request_event: 1 });
  } finally { database.close(); rmSync(root, { recursive: true, force: true }); }
}, 30_000);

it('audits elapsed time, modes, chronology, malformed JSONL, credentials and CLI exit codes', () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-audit-'));
  const startedAtUtc = '2026-01-01T00:00:00.000Z';
  const endedAtUtc = '2026-01-01T06:00:00.000Z';
  const now = new Date(endedAtUtc);
  const log = new RunLogWriter(root, createRunId());
  const summary: ShiftSummary = { runId: log.runId, mode: 'SHIFT', status: 'COMPLETED', startedAtUtc, endedAtUtc,
    targetDurationMinutes: 420, pollIntervalSeconds: 600, lastPollAtUtc: endedAtUtc, pollCount: 1, idlePollCount: 1, activePollCount: 0,
    counts: { incidentsTotal: 0, repairsVerified: 0, agentActions: 0, recoveryEvents: 0 }, regressionChecks: [], incidents: [] };
  try {
    const path = join(log.directory, 'events.jsonl');
    const events = ['shift.started', 'IDLE_POLL', 'shift.completed'].map((kind, index) => JSON.stringify({ runId: log.runId,
      timestamp: index === 0 ? startedAtUtc : endedAtUtc, kind }));
    log.writeSummary(redactJsonRecord(summary));
    writeFileSync(path, events.join('\n'));
    writeFileSync(join(log.directory, 'morning-report.md'), '# Morning report');
    expect(validateRunEvidence(log.directory, { now })).toMatchObject({ valid: true, elapsedHours: 6, counts: { pollCount: 1, idlePollCount: 1 } });
    expect(validateRunEvidence(log.directory, { now, minHours: 7 }).errors.join()).toContain('below 7 hours');
    const cli = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/validate-run-evidence.ts', ...args], { encoding: 'utf8' });
    expect(cli('--run', log.directory, '--json').status).toBe(0);
    expect(cli('--min-hours', '-1').status).toBe(2);
    log.writeSummary(redactJsonRecord({ ...summary, mode: 'DEMO' }));
    expect(validateRunEvidence(log.directory, { now }).errors.join()).toContain('DEMO');
    expect(validateRunEvidence(log.directory, { now, allowDemo: true }).valid).toBe(true);
    log.writeSummary(redactJsonRecord(summary));
    for (const [contents, expected] of [[events.slice().reverse().join('\n'), 'Backwards'],
      [events.join('\n').replaceAll(endedAtUtc, '2027-01-01T00:00:00.000Z'), 'Future'],
      [`${events.join('\n')}\n{`, 'Malformed JSON'], [`${events.join('\n')}\nghp_fixture_leak`, 'Unredacted credentials']] as const) {
      writeFileSync(path, contents);
      expect(validateRunEvidence(log.directory, { now }).errors.join()).toContain(expected);
    }
    expect(cli('--run', log.directory).status).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 25_000);
