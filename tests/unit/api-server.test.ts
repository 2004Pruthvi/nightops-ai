import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultControlPath, NightOpsDatabase, RunLogWriter } from '@nightops/persistence';
import { createRunId, RunEventRecordSchema } from '@nightops/shared';
import { buildServer, type AgentsView, type DemoState, type IncidentDetails, type IntegrationsStatus,
  type MorningReportView, type Overview, type RecoveryView, type ReplayRun, type ReplayRunBundle } from '../../apps/api/src/index.js';
import { seedDemo } from '../../apps/worker/src/demo.js';

let root: string;
let app: ReturnType<typeof buildServer>;
let dbPath: string;
let runsDir: string;
let reportsDir: string;
let site: string;
const missing = '/api/incidents/INC-20260101-abc';

function build(sseIntervalMs: number) {
  return buildServer({ dbPath, runsDir, reportsDir, dashboardDistDir: site, sseIntervalMs });
}
function sample() {
  const database = new NightOpsDatabase(dbPath);
  try {
    const shift = seedDemo(database, runsDir, reportsDir, root);
    const incident = database.listIncidents(shift.runId).find((item) => item.currentStage === 'PR_READY');
    if (!incident) throw new Error('Verified fixture incident missing');
    return { shift, incident, detail: `/api/incidents/${incident.incidentId}`, eventsPath: join(runsDir, shift.runId, 'events.jsonl') };
  } finally { database.close(); }
}
const approve = (detail: string, payload: object = { status: 'APPROVED' }) => app.inject({ method: 'POST', url: `${detail}/approval`, payload });
const control = (payload: object) => app.inject({ method: 'POST', url: '/api/control', payload });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nightops-api-'));
  dbPath = join(root, 'nightops.sqlite'); runsDir = join(root, 'runs'); reportsDir = join(root, 'reports'); site = join(root, 'site');
  app = build(50);
});
afterEach(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });

it.each([
  { runs: undefined, reports: ' ', expectedRuns: 'runs', expectedReports: 'reports' },
  { runs: '.nightops/preview/runs', reports: '.nightops/preview/reports', expectedRuns: '.nightops/preview/runs', expectedReports: '.nightops/preview/reports' },
])('resolves API startup directories to $expectedRuns and $expectedReports', async ({ runs, reports, expectedRuns, expectedReports }) => {
  const repoRoot = resolve(import.meta.dirname, '../..');
  const previewDb = '.nightops/preview/nightops.sqlite';
  const listen = vi.fn().mockResolvedValue('http://127.0.0.1:4310');
  const createServer = vi.fn(() => ({ listen }));
  vi.doMock('../../apps/api/src/index.js', () => ({ buildServer: createServer }));
  vi.stubEnv('NIGHTOPS_DB_PATH', previewDb);
  vi.stubEnv('NIGHTOPS_RUNS_DIR', runs);
  vi.stubEnv('NIGHTOPS_REPORTS_DIR', reports);
  vi.stubEnv('NIGHTOPS_API_HOST', '127.0.0.1');
  vi.stubEnv('NIGHTOPS_API_PORT', '4310');
  vi.resetModules();
  try {
    await import('../../apps/api/src/server.js');
    expect(createServer).toHaveBeenCalledExactlyOnceWith({ dbPath: resolve(repoRoot, previewDb),
      runsDir: resolve(repoRoot, expectedRuns), reportsDir: resolve(repoRoot, expectedReports) });
    expect(listen).toHaveBeenCalledExactlyOnceWith({ host: '127.0.0.1', port: 4310 });
  } finally {
    vi.doUnmock('../../apps/api/src/index.js');
    vi.resetModules();
    vi.unstubAllEnvs();
  }
});

it('reports an honest empty state without writing SQLite and sends security headers', async () => {
  const result = await app.inject('/api/overview');
  expect(result.json<Overview>()).toMatchObject({ hasData: false, shift: null, recentEvents: [] });
  expect(result.headers['content-security-policy']).toContain("script-src 'self';");
  expect(result.headers['x-content-type-options']).toBe('nosniff');
  expect(result.headers['x-frame-options']).toBe('DENY');
  expect(result.headers['cross-origin-resource-policy']).toBe('same-origin');
  expect(result.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect((await app.inject('/api/morning-report')).json<MorningReportView>()).toEqual({ hasReport: false, report: null, evidenceValidation: null });
  expect((await app.inject('/api/morning-report/export')).statusCode).toBe(404);
  expect((await app.inject(missing)).statusCode).toBe(404);
  expect((await approve(missing)).statusCode).toBe(404);
  expect(existsSync(dbPath)).toBe(false);
});

it('serves static assets and SPA routes without serving outside the site or unknown API routes', async () => {
  mkdirSync(join(site, 'assets'), { recursive: true });
  writeFileSync(join(site, 'index.html'), '<!doctype html><title>Test shell</title>');
  writeFileSync(join(site, 'assets', 'test.js'), 'void 0;');
  writeFileSync(join(root, 'private.txt'), 'outside the site');
  expect((await app.inject('/')).body).toContain('Test shell');
  const asset = await app.inject('/assets/test.js');
  expect(asset.headers['content-type']).toContain('text/javascript');
  expect(asset.body).toBe('void 0;');
  const browser = (url: string) => app.inject({ url, headers: { accept: 'text/html' } });
  expect((await browser('/agents')).body).toContain('Test shell');
  expect((await app.inject('/agents')).statusCode).toBe(404);
  expect((await browser('/api/missing')).json<unknown>()).toEqual({ error: 'Not Found' });
  for (const url of ['/assets/%2e%2e%2f%2e%2e%2fprivate.txt', '/assets/%5cprivate.txt', '/assets/%00', '/assets/missing.js']) {
    expect((await browser(url)).statusCode).toBe(404);
  }
});

it('reads real SQLite and run evidence across all dashboard views and exports the report', async () => {
  const { detail } = sample();
  expect((await app.inject('/api/overview')).json<Overview>()).toMatchObject({ hasData: true, shift: { mode: 'DEMO', status: 'COMPLETED' },
    kpis: { incidentsDetected: 2, repairsVerified: 1, prsReady: 1, escalations: 1, recoveriesCount: 1, qualityGateStatus: 'OK' },
    stageDistribution: [{ stage: 'PR_READY', count: 1 }, { stage: 'ESCALATED', count: 1 }] });
  const agents = (await app.inject('/api/agents')).json<AgentsView>();
  expect(agents.agents).toHaveLength(5);
  expect(agents.agents.every((agent) => agent.completedTasksCount === 1 || agent.completedTasksCount === 2)).toBe(true);
  expect(agents.handoffs).toContainEqual(expect.objectContaining({ agent: 'sentinel', target: 'investigator' }));
  expect((await app.inject('/api/incidents')).json<{ incidents: IncidentDetails[] }>().incidents).toHaveLength(2);
  const incident = (await app.inject(detail)).json<IncidentDetails>();
  expect(incident).toMatchObject({ currentStage: 'PR_READY', attempt: 1, passportPersisted: true, mode: 'DEMO' });
  expect(incident.checkpoints).toHaveLength(10);
  expect(incident.recoveryEvents).toHaveLength(1);
  const recovery = (await app.inject('/api/recovery')).json<RecoveryView>();
  expect(recovery).toMatchObject({ summary: { totalRecoveries: 1, duplicatesPrevented: 1, runRecoveryLogCount: 1 }, sideEffects: [] });
  expect(recovery.journal).toContainEqual(expect.objectContaining({ operation: 'create_pr', status: 'SUCCEEDED' }));
  expect((await app.inject('/api/morning-report')).json<MorningReportView>()).toMatchObject({ hasReport: true,
    evidenceValidation: { valid: true, mode: 'DEMO', meetsMinimumSixHours: false } });
  expect(existsSync(join(runsDir, 'night-shift.log'))).toBe(false);
  for (const format of ['md', 'json', 'html']) {
    const response = await app.inject(`/api/morning-report/export?format=${format}`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-disposition']).toContain(`morning-report.${format}`);
    expect(response.body).toContain(format === 'json' ? 'DEMO' : 'DEMO MODE');
  }
  expect((await app.inject('/api/morning-report/export?format=csv')).statusCode).toBe(400);
  expect((await app.inject('/api/morning-report/export')).headers['content-disposition']).toContain('morning-report.md');
});

it('validates approval and persists review metadata and a redacted event without invalidating closed-run evidence', async () => {
  const { incident, detail, eventsPath } = sample();
  for (const payload of [{ status: 'MERGE' }, { status: 'APPROVED', note: 'x'.repeat(1001) }, { status: 'APPROVED', extra: true }]) {
    expect((await approve(detail, payload)).statusCode).toBe(400);
  }
  const saved = await approve(detail, { status: 'APPROVED', note: 'ghp_fixture123 squ_fixture123' });
  expect(saved.statusCode).toBe(200);
  expect(saved.body).toContain('[REDACTED]');
  expect(saved.body).not.toContain('fixture123');
  expect(readFileSync(eventsPath, 'utf8')).toContain('human.approval_updated');
  expect(readFileSync(eventsPath, 'utf8')).not.toContain('fixture123');
  const report = (await app.inject('/api/morning-report')).json<MorningReportView>();
  expect(report.evidenceValidation?.valid).toBe(true);
  expect(report.report?.fixedIncidents[0]?.action.humanApprovalStatus).toBe('APPROVED');
  const reopened = new NightOpsDatabase(dbPath, { readOnly: true });
  try {
    expect(reopened.getEvidencePassport(incident.incidentId)?.nextDeveloperAction.humanApprovalStatus).toBe('APPROVED');
    expect(reopened.listIncidentEvents(incident.incidentId).at(-1)?.kind).toBe('human.approval_updated');
  } finally { reopened.close(); }
});

it('redacts raw log and SQLite fallback events and composes reports when the artifact is unavailable', async () => {
  const { incident, detail, shift, eventsPath } = sample();
  const event = { runId: shift.runId, incidentId: incident.incidentId, timestamp: new Date().toISOString(), kind: 'test.event',
    error: 'ghp_fixture123 squ_fixture123' };
  appendFileSync(eventsPath, `invalid json\n${JSON.stringify(event)}\n`);
  const live = await app.inject('/api/overview');
  expect(live.body).toContain('test.event');
  expect(live.body).not.toContain('fixture123');
  rmSync(eventsPath);
  const raw = new DatabaseSync(dbPath);
  try { raw.prepare('INSERT INTO incident_events (incident_id, payload) VALUES (?, ?)').run(incident.incidentId, JSON.stringify(event)); }
  finally { raw.close(); }
  for (const endpoint of ['/api/overview', detail]) {
    const response = await app.inject(endpoint);
    expect(response.body).toContain('test.event');
    expect(response.body).toContain('[REDACTED]');
    expect(response.body).not.toContain('fixture123');
  }
  writeFileSync(join(reportsDir, 'morning-report.json'), 'invalid json');
  expect((await app.inject('/api/morning-report')).json<MorningReportView>().report?.runId).toBe(shift.runId);
});

it('returns structured missing-passport, locked-database and corrupt-data errors', async () => {
  const { incident, detail } = sample();
  expect((await approve(missing)).statusCode).toBe(404);
  const raw = new DatabaseSync(dbPath);
  try {
    raw.exec('BEGIN IMMEDIATE');
    expect((await approve(detail)).statusCode).toBe(503);
    raw.exec('ROLLBACK');
    raw.prepare('DELETE FROM evidence_passports WHERE incident_id = ?').run(incident.incidentId);
    expect((await approve(detail)).statusCode).toBe(409);
    expect((await app.inject(detail)).json<IncidentDetails>()).toMatchObject({ passportPersisted: false, passport: { outcomeStage: 'PR_READY' } });
  } finally { raw.close(); }
  writeFileSync(dbPath, 'not a database');
  const unavailable = await app.inject('/api/overview');
  expect(unavailable.statusCode).toBe(503);
  expect(unavailable.json<unknown>()).toEqual({ error: 'NightOps data temporarily unavailable' });
});

it('validates and atomically persists shift control', async () => {
  for (const payload of [{ action: 'restart' }, { action: 'pause', extra: true }, { action: 'pause', reason: 'x'.repeat(301) }]) {
    expect((await control(payload)).statusCode).toBe(400);
  }
  expect(existsSync(defaultControlPath(dbPath))).toBe(false);
  for (const [action, state] of [['pause', 'PAUSED'], ['resume', 'RUNNING'], ['stop', 'STOPPED']]) {
    expect((await control({ action, reason: '  ghp_fixture123  ' })).statusCode).toBe(200);
    expect((await app.inject('/api/control')).json<unknown>()).toMatchObject({ state, reason: '[REDACTED]' });
    expect(readFileSync(defaultControlPath(dbPath), 'utf8')).toContain(state);
  }
});

async function openStream(origin: string) {
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const response = await globalThis.fetch(`${address}/api/stream`, { headers: { Origin: origin }, signal: AbortSignal.timeout(4000) });
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error('Missing snapshot stream');
  return { headers: response.headers, reader };
}

it('streams initial and periodic snapshots with loopback CORS and disconnects cleanly', async () => {
  const { headers, reader } = await openStream('http://localhost:5173');
  try {
    expect(headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(headers.get('connection')).toBe('keep-alive');
    expect(headers.get('x-accel-buffering')).toBe('no');
    expect(headers.get('vary')).toBe('Origin');
    for (let index = 0; index < 2; index++) expect((await reader.read()).value).toContain('event: snapshot');
  } finally { await reader.cancel(); }
});

it('broadcasts both mutations before the next tick and ends connected streams on shutdown', async () => {
  await app.close();
  app = build(60_000);
  const { detail } = sample();
  const { headers, reader } = await openStream('https://untrusted.example');
  try {
    expect(headers.get('access-control-allow-origin')).toBeNull();
    expect((await reader.read()).value).toContain('"hasData":true');
    await control({ action: 'pause' });
    expect((await reader.read()).value).toContain('"state":"PAUSED"');
    await approve(detail, { status: 'APPROVED', note: 'squ_fixture123' });
    const review = (await reader.read()).value;
    expect(review).toContain('human.approval_updated');
    expect(review).toContain('[REDACTED]');
    expect(review).not.toContain('squ_fixture123');
    await app.close();
    expect((await reader.read()).done).toBe(true);
  } finally { await reader.cancel(); }
}, 10_000);

function runningShift() {
  const database = new NightOpsDatabase(dbPath);
  const runId = createRunId();
  const startedAtUtc = new Date(Date.now() - 120_000).toISOString();
  const last = new Date(Date.parse(startedAtUtc) + 60_000).toISOString();
  const shift = { runId, mode: 'SHIFT', status: 'RUNNING', startedAtUtc, endedAtUtc: null } as const;
  try { database.createShiftRun(shift); }
  finally { database.close(); }
  const log = new RunLogWriter(runsDir, runId, 'SHIFT');
  log.writeEvent({ runId, timestamp: startedAtUtc, kind: 'shift.started', details: { mode: 'SHIFT' } });
  log.writeEvent({ runId, timestamp: last, kind: 'poll.source_scanned', action: 'GitHub', details: { repository: 'org/repo' } });
  log.writeEvent({ runId, timestamp: last, kind: 'IDLE_POLL', details: { epochRunId: 'epoch-1' } });
  log.writeEvent({ runId, timestamp: last, kind: 'regression.checked', durationMs: 23,
    details: { exitCode: 0, timedOut: false, counts: { passed: 15, failed: 0, skipped: 0 } } });
  log.writeSummary({ ...shift, targetDurationMinutes: 420, pollIntervalSeconds: 90, lastPollAtUtc: last, pollCount: 1,
    idlePollCount: 1, activePollCount: 0, regressionChecks: [{ timestamp: last, durationMs: 23, exitCode: 0, timedOut: false,
      counts: { passed: 15, failed: 0, skipped: 0 } }],
    counts: { incidentsTotal: 0, repairsVerified: 0, recoveryEvents: 0, agentActions: 0 }, incidents: [] });
  return { runId, last, eventsPath: join(log.directory, 'events.jsonl') };
}

it('projects real idle telemetry, a due time, configuration and non-alarming validation', async () => {
  vi.stubEnv('NIGHTOPS_ALLOWED_REPOS', 'org/repo,org/other');
  vi.stubEnv('SONAR_PROJECT_KEY', 'org_repo');
  vi.stubEnv('NIGHTOPS_API_PORT', 'unrelated-invalid');
  try {
    const { last } = runningShift();
    const result = (await app.inject('/api/overview')).json<Overview>();
    expect(result.shift).toMatchObject({ pollsCompleted: 1, idleCycles: 1, activeCycles: 0, pollErrorsCount: 0, lastCycleAtUtc: last,
      nextCycleAtUtc: new Date(Date.parse(last) + 90_000).toISOString(), pollIntervalSeconds: 90, schedulerStatus: 'WAITING',
      regressionChecks: [{ exitCode: 0, counts: { passed: 15 } }],
      lastSchedulerCheckpointId: 'epoch-1', evidenceValidation: { validationPhase: 'IN_PROGRESS_BELOW_MIN', errors: [] } });
    expect(result.kpis).toMatchObject({ repositoriesMonitored: 2, scansCompleted: 1, successfulScans: 1, failedScans: 0,
      verifiedSuccessRate: null, averageRepairDurationMs: null, lastSchedulerCheckpointId: 'epoch-1' });
    expect(result.repositories).toMatchObject([{ repository: 'org/repo', sonarProjectKey: 'org_repo', status: 'SCANNED', lastScanAtUtc: last },
      { repository: 'org/other', status: 'NO_DATA', lastScanAtUtc: null }]);
    expect(result.agentTopology[0]).toMatchObject({ agentId: 'sentinel', operationalState: 'WAITING', retryCount: 0, evidenceRefs: [] });
    expect(result.agentTopology[0]?.allowedTools).toContain('github_list_failed_runs');
    await control({ action: 'pause' });
    expect((await app.inject('/api/overview')).json<Overview>().shift).toMatchObject({ schedulerStatus: 'PAUSED', nextCycleAtUtc: null });
  } finally { vi.unstubAllEnvs(); }
});

it('only probes integrations on request and exports redacted, matching live JSONL', async () => {
  const token = 'unprefixed-fixture-secret';
  vi.stubEnv('GITHUB_TOKEN', token);
  vi.stubEnv('SONAR_TOKEN', undefined);
  vi.stubEnv('SONAR_HOST_URL', 'https://sonarcloud.io');
  vi.stubEnv('SONAR_ORG', 'org');
  vi.stubEnv('SONAR_PROJECT_KEY', 'org_repo');
  const fetcher = vi.fn<typeof fetch>((input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === '/rate_limit') return Promise.resolve(Response.json({ resources: { core: { limit: 5000, remaining: 4990, reset: 60, token } } }));
    expect(url.searchParams.get('branch')).toBe('main');
    return Promise.resolve(Response.json(url.pathname.includes('qualitygates') ? { projectStatus: { status: 'OK',
      conditions: [{ metricKey: 'coverage', status: 'OK', actualValue: token }] } } : { component: { measures: [{ metric: 'coverage', value: '89' }] } }));
  });
  vi.stubGlobal('fetch', fetcher);
  try {
    expect((await app.inject('/api/logs/export')).statusCode).toBe(404);
    const { runId, last, eventsPath } = runningShift();
    appendFileSync(eventsPath, `malformed line\n${JSON.stringify({ runId, timestamp: last, kind: 'poll.source_error', action: 'GitHub',
      details: { repository: 'org/repo' }, error: `HTTP 429: ${token}` })}\n`);
    const passive = await app.inject('/api/integrations');
    expect(passive.json<IntegrationsStatus>().github).toMatchObject({ status: 'DEGRADED', lastError: 'HTTP 429: [REDACTED]' });
    expect(fetcher).not.toHaveBeenCalled();
    const probed = await app.inject('/api/integrations?probe=1');
    const data = probed.json<IntegrationsStatus>();
    expect(data.github.rateLimit).toEqual({ limit: 5000, remaining: 4990, reset: 60 });
    expect(data.sonarqube.mainBaseline).toMatchObject({ branch: 'main', baselineOnly: true, neverSubstitutesPrGate: true,
      qualityGate: { status: 'OK', conditions: [{ actualValue: '[REDACTED]' }] }, measures: { coverage: 89 } });
    expect(probed.body).not.toContain(token);
    expect((await app.inject('/api/integrations?probe=0')).json<IntegrationsStatus>().github.rateLimit).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(3);
    fetcher.mockRejectedValue(new Error(token));
    const unavailable = await app.inject('/api/integrations?probe=1');
    expect(unavailable.statusCode).toBe(200);
    expect(unavailable.body).not.toContain(token);
    expect(unavailable.json<IntegrationsStatus>()).toMatchObject({ github: { status: 'DEGRADED' },
      sonarqube: { status: 'DEGRADED' } });
    const exported = await app.inject(`/api/logs/export?runId=${runId}`);
    expect(exported.headers['content-disposition']).toBe('attachment; filename="nightops-sanitized-events.jsonl"');
    expect(exported.body).not.toContain(token);
    const events = exported.body.trim().split('\n').map((line) => RunEventRecordSchema.parse(JSON.parse(line)));
    expect(events).toHaveLength(5);
    expect(events.at(-1)?.error).toContain('[REDACTED]');
    expect((await app.inject(`/api/logs/export?runId=${createRunId()}`)).statusCode).toBe(404);
  } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
});

function liveFiles() {
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).sort().map((entry) => {
    const path = join(root, entry);
    return [entry, statSync(path).isFile() ? readFileSync(path).toString('base64') : null] as const;
  });
}

it('enriches legacy timeout reports in both routes without changing files', async () => {
  const { runId, last, eventsPath } = runningShift();
  const initial = (await app.inject('/api/morning-report')).json<MorningReportView>().report;
  if (!initial) throw new Error('Missing composed report');
  const legacy = { ...initial, monitoringSummary: undefined, regressionSummary: undefined, executiveSummary: undefined };
  mkdirSync(reportsDir, { recursive: true });
  for (const directory of [reportsDir, join(runsDir, runId)]) writeFileSync(join(directory, 'morning-report.json'), JSON.stringify(legacy));
  appendFileSync(eventsPath, `${JSON.stringify({ runId, timestamp: last, kind: 'regression.checked', durationMs: 123,
    details: { exitCode: 1, timedOut: true, counts: null, diagnosticTail: 'ghp_fixture123' } })}\n`);
  const before = liveFiles();
  for (const path of ['/api/morning-report', `/api/replay/runs/${runId}`]) {
    const result = await app.inject(path);
    expect(result.statusCode).toBe(200);
    expect(result.json<MorningReportView>()).toMatchObject({ report: { monitoringSummary: { idlePolls: 1 },
      regressionSummary: { passed: 1, failed: 1, timedOut: 1, consecutiveFailures: 1 }, shiftRecommendedActions: [expect.stringContaining('timeouts')] } });
    expect(result.body).not.toContain('fixture123');
  }
  expect(liveFiles()).toEqual(before);
});

it('replays run evidence without touching live files or opening a missing DB', async () => {
  const { shift, incident } = sample();
  const running = runningShift();
  const before = liveFiles();
  const index = (await app.inject('/api/replay/runs')).json<{ runs: ReplayRun[] }>();
  expect(index.runs).toMatchObject([{ runId: shift.runId, mode: 'DEMO', repairsVerified: 1, recoveryEvents: 1 },
    { runId: running.runId, mode: 'SHIFT', pollCount: 1 }]);
  const replay = (await app.inject(`/api/replay/runs/${shift.runId}`)).json<ReplayRunBundle>();
  expect(replay).toMatchObject({ report: { runId: shift.runId }, evidenceValidation: { valid: true } });
  expect(replay.incidents.map(({ incidentId }) => incidentId)).toContain(incident.incidentId);
  expect(replay.passports.map(({ outcomeStage }) => outcomeStage)).toContain('PR_READY');
  for (const id of [createRunId(), '%2e%2e%2fprivate', 'invalid']) expect((await app.inject(`/api/replay/runs/${id}`)).statusCode).toBe(404);
  expect(liveFiles()).toEqual(before);
  rmSync(dbPath);
  expect((await app.inject(`/api/replay/runs/${shift.runId}`)).statusCode).toBe(200);
  expect(existsSync(dbPath)).toBe(false);
});

it('keeps scenario changes, control, approval and reset entirely within the Demo Sandbox', async () => {
  const state = async () => (await app.inject('/api/demo/state')).json<DemoState>();
  const mutate = (url: string, payload?: object) => app.inject({ method: 'POST', url: `/api/demo/${url}`, ...(payload ? { payload } : {}) });
  const first = await state();
  expect(first).toMatchObject({ scenario: 'full-suite', overview: { shift: { mode: 'DEMO' } }, recovery: { summary: { totalRecoveries: 1 } },
    report: { evidenceValidation: { valid: true } } });
  expect(first.scenarios).toHaveLength(9);
  expect(first.incidents.map(({ currentStage }) => currentStage)).toEqual(expect.arrayContaining(['PR_READY', 'BLOCKED', 'ESCALATED']));
  expect(liveFiles()).toEqual([]);
  const { incident } = sample();
  const before = liveFiles();
  expect((await mutate('scenario', { scenario: 'unknown' })).statusCode).toBe(400);
  for (const scenario of first.scenarios.filter((item) => item !== 'full-suite')) {
    const selected = (await mutate('scenario', { scenario })).json<DemoState>();
    expect(selected).toMatchObject({ scenario, report: { evidenceValidation: { valid: true } } });
    expect(selected.incidents).toHaveLength(1);
  }
  expect((await mutate('scenario', { scenario: 'retry-success' })).statusCode).toBe(200);
  const selected = await state();
  const demoId = selected.incidents[0]?.incidentId;
  if (!demoId) throw new Error('Missing Demo Sandbox incident');
  expect(selected.incidents[0]).toMatchObject({ attempt: 2, currentStage: 'PR_READY' });
  expect((await mutate(`incidents/${incident.incidentId}/approval`, { status: 'APPROVED' })).statusCode).toBe(404);
  const approval = await mutate(`incidents/${demoId}/approval`, { status: 'APPROVED', note: 'squ_fixture123' });
  expect(approval.statusCode).toBe(200);
  expect(approval.body).not.toContain('fixture123');
  expect((await state()).report.report?.fixedIncidents[0]?.action.humanApprovalStatus).toBe('APPROVED');
  expect((await mutate('control', { action: 'restart' })).statusCode).toBe(400);
  for (const [action, expected] of [['pause', 'PAUSED'], ['resume', 'RUNNING'], ['stop', 'STOPPED']]) {
    expect((await mutate('control', { action })).json<unknown>()).toMatchObject({ state: expected });
    expect((await state()).overview.control.state).toBe(expected);
  }
  expect((await mutate('reset')).json<DemoState>()).toMatchObject({ scenario: 'full-suite', overview: { control: { state: 'RUNNING' } } });
  expect(liveFiles()).toEqual(before);
}, 30_000);
