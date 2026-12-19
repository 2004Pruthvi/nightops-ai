import { discoveryTotals, summarizeRegressionChecks } from '../../../../packages/shared/src/shift-health.js';
import { chronological, isReportEvent, SIX_HOURS_MS } from './events.js';
import { projectAgents } from './replay-agents.js';
import { projectIncidents } from './replay-incidents.js';
import type { DashboardData, IncidentDetails, Overview, RecoveryView, ReplayRun, ReplayRunBundle, RunEventRecord } from './types.js';

type Shift = NonNullable<Overview['shift']>;
type Regressions = Shift['regressionChecks'];
const gateOrder = ['ERROR', 'WARN', 'PENDING', 'UNAVAILABLE', 'OK'] as const;
const within = (at: string, clock: string) => chronological(at, clock) <= 0;
const unique = <T>(values: T[]) => [...new Set(values)];

function recordedRegressions(events: RunEventRecord[]): Regressions {
  return events.flatMap(({ kind, timestamp, durationMs, details }) => {
    const { exitCode, timedOut, counts } = details ?? {};
    if (kind !== 'regression.checked' || durationMs === undefined || typeof exitCode !== 'number' || typeof timedOut !== 'boolean') return [];
    const result = counts && typeof counts === 'object' && !Array.isArray(counts) && typeof counts.passed === 'number' &&
      typeof counts.failed === 'number' && typeof counts.skipped === 'number' ? { passed: counts.passed, failed: counts.failed, skipped: counts.skipped } : null;
    return [{ timestamp, durationMs, exitCode, timedOut, counts: result }];
  });
}

function telemetry(run: ReplayRun, bundle: ReplayRunBundle, events: RunEventRecord[], clock: string, finalFrame: boolean): Shift {
  const { runId, mode, startedAtUtc } = run;
  const closeout = events.findLast(({ kind }) => kind === 'shift.completed' || kind === 'shift.interrupted');
  const endedAtUtc = closeout?.timestamp ?? (finalFrame ? run.endedAtUtc : null);
  const status = closeout?.kind === 'shift.completed' ? 'COMPLETED' : closeout?.kind === 'shift.interrupted' ? 'INTERRUPTED'
    : finalFrame ? run.status : 'RUNNING';
  const elapsedMs = Math.max(0, chronological(endedAtUtc ?? clock, startedAtUtc));
  const summary = finalFrame ? bundle.summary : null;
  const count = (kind: string) => events.filter((event) => event.kind === kind).length;
  const idleCycles = Math.max(count('IDLE_POLL'), summary?.idlePollCount ?? 0);
  const activeCycles = Math.max(count('ACTIVE_POLL'), summary?.activePollCount ?? 0);
  const pollErrorsCount = Math.max(count('POLL_ERROR'), (summary?.pollCount ?? 0) - idleCycles - activeCycles);
  const pollsCompleted = idleCycles + activeCycles + pollErrorsCount;
  const schedulerStatus = status === 'RUNNING' ? events.at(-1)?.kind === 'poll.started' ? 'SCANNING' : 'WAITING' : status;
  const polls = events.filter(({ kind }) => ['IDLE_POLL', 'ACTIVE_POLL', 'POLL_ERROR'].includes(kind));
  const recentPoll = polls.at(-1);
  const epoch = recentPoll?.details?.epochRunId;
  const recordedChecks = recordedRegressions(events);
  const summaryChecks = summary?.regressionChecks ?? [];
  const regressionChecks = recordedChecks.length >= summaryChecks.length ? recordedChecks : summaryChecks;
  return { runId, mode, startedAtUtc, endedAtUtc, status, elapsedMs,
    plannedDurationMs: bundle.summary ? bundle.summary.targetDurationMinutes * 60_000 : null,
    lastCheckpointId: events.findLast(({ checkpointId }) => checkpointId !== undefined)?.checkpointId ?? null,
    lastCycleAtUtc: recentPoll?.timestamp ?? summary?.lastPollAtUtc ?? null, nextCycleAtUtc: null,
    pollIntervalSeconds: bundle.summary?.pollIntervalSeconds ?? null, pollsCompleted, idleCycles, activeCycles, pollErrorsCount,
    ...discoveryTotals(polls), regressionChecks, regressionSummary: summarizeRegressionChecks(regressionChecks),
    lastSchedulerCheckpointId: typeof epoch === 'string' ? epoch : null,
    schedulerStatus, healthySummary: `${String(pollsCompleted)} recorded scans · ${String(pollErrorsCount)} errors`,
    evidenceValidation: finalFrame ? bundle.evidenceValidation : { valid: false, counts: null, errors: [], elapsedMs, elapsedHours: elapsedMs / 3_600_000,
      actualElapsedMs: elapsedMs, meetsMinimumSixHours: elapsedMs >= SIX_HOURS_MS, mode,
      validationPhase: elapsedMs >= SIX_HOURS_MS ? 'MIN_HOURS_REACHED' : 'IN_PROGRESS_BELOW_MIN' } };
}

function repositoryRows(incidents: IncidentDetails[], events: RunEventRecord[]): Overview['repositories'] {
  const sources = events.filter(({ kind, details }) => kind.startsWith('source.') && typeof details?.repository === 'string');
  const names = unique([...incidents.map(({ repository }) => repository), ...sources.flatMap(({ details }) =>
    typeof details?.repository === 'string' ? [details.repository] : [])]);
  return names.map((repository) => {
    const matching = incidents.filter((item) => item.repository === repository);
    const scan = sources.findLast(({ details }) => details?.repository === repository);
    return { repository, sonarProjectKey: null, status: scan?.error ? 'DEGRADED' : scan ? 'SCANNED' : 'NO_DATA', incidentsDetected: matching.length,
      activeIncidents: matching.filter(({ outcome }) => outcome === null).length, fixedIncidents: matching.filter(({ outcome }) => outcome === 'PR_READY').length,
      escalations: matching.filter(({ outcome }) => outcome === 'ESCALATED').length, lastScanAtUtc: scan?.timestamp ?? null, lastError: scan?.error ?? null };
  });
}

function projectRecovery(incidents: IncidentDetails[], recoveries: RecoveryView['recoveries']): RecoveryView {
  const checkpoints = incidents.flatMap((incident) => incident.checkpoints.map(({ incidentId, currentStage: stage, checkpointId, createdAtUtc, attempt }) =>
    ({ incidentId, stage, checkpointId, createdAtUtc, attempt }))).sort((a, b) => chronological(a.createdAtUtc, b.createdAtUtc));
  return { recoveries, checkpoints, sideEffects: [], journal: [], summary: { totalRecoveries: recoveries.length, interruptedStages: recoveries.length,
    duplicatesPrevented: recoveries.reduce((total, item) => total + item.duplicatesPrevented.length, 0),
    lastRecoveryDurationMs: recoveries.at(-1)?.recoveryDurationMs ?? null, runRecoveryLogCount: recoveries.length } };
}

function kpiSnapshot(shift: Shift, incidents: IncidentDetails[], agents: NonNullable<DashboardData['agents']>, recovery: RecoveryView,
  repositories: Overview['repositories']): Overview['kpis'] {
  const verified = incidents.filter(({ outcome, currentStage }) => outcome === 'PR_READY' || currentStage === 'PR_READY');
  const patchDurations = verified.flatMap((incident) => {
    const latest = incident.checkpoints.findLast(({ currentStage }) => currentStage === 'PATCH_CREATED');
    const start = latest && incident.checkpoints.findLast(({ currentStage, attempt }) => currentStage === 'REPAIR_STARTED' && attempt === latest.attempt);
    return latest && start ? [Math.max(0, chronological(latest.createdAtUtc, start.createdAtUtc))] : [];
  });
  return { incidentsDetected: incidents.length, repairsVerified: verified.length,
    prsReady: verified.filter(({ passport, currentStage }) => passport ? passport.nextDeveloperAction.prState === 'READY' : currentStage === 'PR_READY').length,
    escalations: incidents.filter(({ outcome, currentStage }) => (outcome ?? currentStage) === 'ESCALATED').length,
    blockedOrFailed: incidents.filter(({ outcome, currentStage }) => ['BLOCKED', 'FAILED'].includes(outcome ?? currentStage)).length,
    recoveriesCount: recovery.summary.totalRecoveries, activeAgents: agents.agents.filter(({ status }) => status === 'ACTIVE').length,
    totalAgents: agents.agents.length, qualityGateStatus: gateOrder.find((gate) => incidents.some(({ passport }) => passport?.sonarReport.status === gate)) ?? 'NO_DATA',
    lastCheckpoint: shift.lastCheckpointId, repositoriesMonitored: repositories.length,
    scansCompleted: shift.pollsCompleted, successfulScans: shift.idleCycles + shift.activeCycles, failedScans: shift.pollErrorsCount,
    verifiedSuccessRate: incidents.length ? verified.length / incidents.length : null,
    averageRepairDurationMs: patchDurations.length ? patchDurations.reduce((sum, item) => sum + item, 0) / patchDurations.length : null,
    lastSchedulerCheckpointId: shift.lastSchedulerCheckpointId };
}

export function projectReplay(run: ReplayRun, bundle: ReplayRunBundle, timeline: RunEventRecord[], cursorIndex: number): DashboardData {
  const cursor = Math.max(0, Math.min(timeline.length, Math.trunc(cursorIndex)));
  const events = timeline.slice(0, cursor);
  const finalFrame = cursor === timeline.length;
  const clock = events.at(-1)?.timestamp ?? (finalFrame ? run.endedAtUtc ?? run.startedAtUtc : run.startedAtUtc);
  const shift = telemetry(run, bundle, events, clock, finalFrame);
  const recoveries = bundle.recoveries.filter((item) => within(item.detectedAtUtc, clock) && (finalFrame || cursor > 0))
    .sort((a, b) => chronological(a.detectedAtUtc, b.detectedAtUtc));
  const incidents = projectIncidents(bundle, events, clock, finalFrame, recoveries);
  const agents = projectAgents(events, incidents, shift.status === 'RUNNING');
  const recovery = projectRecovery(incidents, recoveries);
  const repositories = repositoryRows(incidents, events);
  const stages = new Map<IncidentDetails['currentStage'], number>();
  for (const { currentStage } of incidents) stages.set(currentStage, (stages.get(currentStage) ?? 0) + 1);
  const overview: Overview = { hasData: true, shift, control: { state: 'RUNNING', updatedAtUtc: null, reason: null },
    kpis: kpiSnapshot(shift, incidents, agents, recovery, repositories), repositories, integrationsSummary: [],
    stageDistribution: Array.from(stages, ([stage, count]) => ({ stage, count })), recentEvents: events.slice(-250), agentTopology: agents.agents };
  const report = finalFrame || events.some(isReportEvent) ? bundle.report : null;
  return { overview, agents, incidents, recovery, report: { hasReport: report !== null, report,
    evidenceValidation: report && finalFrame ? bundle.evidenceValidation : null } };
}
