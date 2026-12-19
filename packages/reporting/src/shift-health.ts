import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DiscoveryTelemetrySchema, RegressionCheckRecordSchema, RunEventRecordSchema, RunIdSchema, ShiftSummarySchema,
  redactSecrets, regressionCheckEventFields, summarizeRegressionChecks, type MorningReport, type RegressionCheckRecord, type RunEventRecord, type ShiftSummary } from '@nightops/shared';

interface ShiftHealthInput {
  runId: string;
  runsDir?: string | undefined;
  summary?: ShiftSummary;
  events?: readonly RunEventRecord[];
  repositories?: readonly string[] | undefined;
  mode?: MorningReport['mode'];
}

function readEvidence(runsDir: string | undefined, runId: string, name: string): string | undefined {
  if (!runsDir || !RunIdSchema.safeParse(runId).success) return undefined;
  try {
    const path = join(realpathSync(runsDir), runId, name);
    if (realpathSync(path) === path && statSync(path).isFile()) return readFileSync(path, 'utf8');
  } catch { return undefined; }
  return undefined;
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

function monitoring(events: readonly RunEventRecord[], summary: ShiftSummary | undefined, repositories: readonly string[]) {
  const totals: NonNullable<MorningReport['monitoringSummary']> = { repositories: [], pollsCompleted: 0, idlePolls: 0, activePolls: 0,
    pollErrors: 0, workflowsInspected: 0, jobsInspected: 0, sonarIssuesExamined: 0, ignoredReasons: {} };
  const observed = new Set(repositories);
  const ignored = new Map<string, number>();
  for (const { kind, details } of events) {
    if ((kind === 'poll.source_scanned' || kind === 'poll.source_error') && typeof details?.repository === 'string') {
      observed.add(redactSecrets(details.repository));
    }
    if (kind === 'IDLE_POLL') totals.idlePolls++;
    else if (kind === 'ACTIVE_POLL') totals.activePolls++;
    else if (kind === 'POLL_ERROR') totals.pollErrors++;
    else continue;
    totals.pollsCompleted++;
    const { data } = DiscoveryTelemetrySchema.safeParse(details?.telemetry);
    if (!data) continue;
    totals.workflowsInspected += data.workflowsInspected;
    totals.jobsInspected += data.jobsInspected;
    totals.sonarIssuesExamined += data.sonarIssuesExamined;
    for (const [reason, count] of Object.entries(data.ignoredReasons)) {
      const safe = redactSecrets(reason);
      ignored.set(safe, (ignored.get(safe) ?? 0) + count);
    }
  }
  if (summary && summary.pollCount > totals.pollsCompleted) {
    totals.pollsCompleted = summary.pollCount;
    totals.idlePolls = summary.idlePollCount;
    totals.activePolls = summary.activePollCount;
    totals.pollErrors = Math.max(0, summary.pollCount - summary.idlePollCount - summary.activePollCount);
  }
  return { ...totals, repositories: [...observed], ignoredReasons: Object.fromEntries(ignored) };
}

function regressions(records: readonly RegressionCheckRecord[]) {
  const checks = records.toSorted((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)).map((check) => ({ ...check,
    ...(check.diagnosticTail === undefined ? {} : { diagnosticTail: redactSecrets(check.diagnosticTail).slice(-1_024) }) }));
  return { ...summarizeRegressionChecks(checks), checks };
}

export function buildShiftHealthReportData({ runsDir, runId, summary, events, repositories = [], mode }: ShiftHealthInput) {
  const rawSummary = readEvidence(summary ? undefined : runsDir, runId, 'summary.json');
  const storedSummary = summary ?? (rawSummary === undefined ? undefined : ShiftSummarySchema.safeParse(parseJson(rawSummary)).data);
  const shiftSummary = storedSummary?.runId === runId && (mode === undefined || mode === storedSummary.mode) ? storedSummary : undefined;
  const records = (events ?? (readEvidence(runsDir, runId, 'events.jsonl') ?? '').split(/\r?\n/).flatMap((line) => {
    const parsed = RunEventRecordSchema.safeParse(parseJson(line));
    return parsed.success ? [parsed.data] : [];
  })).filter((event) => event.runId === runId && (mode === undefined || event.details?.mode === undefined || event.details.mode === mode));
  if (!runsDir && !shiftSummary && events === undefined) return {};
  const checks = records.filter(({ kind }) => kind === 'regression.checked').flatMap((event) => {
    const parsed = RegressionCheckRecordSchema.safeParse(regressionCheckEventFields(event));
    return parsed.success ? [parsed.data] : [];
  });
  const regressionSummary = regressions(checks.length >= (shiftSummary?.regressionChecks.length ?? 0) ? checks : shiftSummary?.regressionChecks ?? []);
  const shiftRecommendedActions: string[] = [];
  if (regressionSummary.timedOut > 0) shiftRecommendedActions.push('Review regression timeouts and rerun the suite; check runner load and the configured timeout.');
  if (regressionSummary.failed > regressionSummary.timedOut) shiftRecommendedActions.push('Inspect failed regression checks and rerun the failing tests.');
  return { monitoringSummary: monitoring(records, shiftSummary, repositories), regressionSummary, shiftRecommendedActions };
}

export function summarizeShift(counts: MorningReport['counts'], health: Pick<MorningReport, 'monitoringSummary' | 'regressionSummary'>): string {
  const { monitoringSummary: polls, regressionSummary: checks } = health;
  const incidents = counts.totalIncidents === 0 ? 'No incidents were recorded.' :
    `Incidents: ${String(counts.totalIncidents)} recorded, ${String(counts.fixedIncidents)} with verified repairs, ` +
    `${String(counts.unresolvedIncidents)} unresolved, ${String(counts.inProgressIncidents)} in progress. ` +
    `Ready PRs: ${String(counts.readyPullRequests)}. Recoveries: ${String(counts.recoveryEvents)}.`;
  const monitoringLine = polls?.pollsCompleted ? `Monitoring completed ${String(polls.pollsCompleted)} polls ` +
    `with ${String(polls.pollErrors)} poll errors recorded.` : 'No completed monitoring polls were recorded.';
  const regressionLine = checks?.total ? `Regression checks: ${String(checks.passed)} passed, ${String(checks.failed)} failed ` +
    `(${String(checks.timedOut)} timed out).${checks.recoveredAfterFailure ? ' A later check passed after a failure.' : ''}` :
    'No regression checks were recorded.';
  return `${incidents} ${monitoringLine} ${regressionLine}`;
}
