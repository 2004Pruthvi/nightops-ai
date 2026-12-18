import type { ShiftControl } from '@nightops/persistence';
import { RegressionCheckRecordSchema, type NightOpsConfig, type RunEventRecord, type ShiftRun, type ShiftSummary } from '@nightops/shared';
import { elapsed, evidenceValidation } from './evidence.js';

export type SchedulerStatus = 'SCANNING' | 'WAITING' | 'PAUSED' | 'STOPPED' | 'COMPLETED' | 'INTERRUPTED' | 'OFFLINE';
export const isPoll = ({ kind }: RunEventRecord): boolean => kind === 'ACTIVE_POLL' || kind === 'IDLE_POLL' || kind === 'POLL_ERROR';

export function schedulerStatus(shift: ShiftRun | undefined, control: ShiftControl, events: RunEventRecord[]): SchedulerStatus {
  if (!shift) return 'OFFLINE';
  if (shift.status === 'COMPLETED') return 'COMPLETED';
  if (control.state === 'STOPPED') return 'STOPPED';
  if (shift.status === 'INTERRUPTED') return 'INTERRUPTED';
  if (control.state === 'PAUSED') return 'PAUSED';
  const latest = events.findLast((event) => isPoll(event) || ['poll.started', 'shift.started', 'shift.paused'].includes(event.kind));
  return latest?.kind === 'poll.started' ? 'SCANNING' : 'WAITING';
}

function eventRegressionChecks(events: RunEventRecord[]) {
  return events.filter(({ kind }) => kind === 'regression.checked').flatMap(({ timestamp, durationMs, details }) => {
    const check = RegressionCheckRecordSchema.safeParse({ timestamp, durationMs, exitCode: details?.exitCode,
      timedOut: details?.timedOut, counts: details?.counts });
    return check.success ? [check.data] : [];
  });
}

function nextCycle(last: string | null, seconds: number | null): string | null {
  if (last === null || seconds === null) return null;
  const next = new Date(Date.parse(last) + seconds * 1000);
  return Number.isFinite(next.getTime()) ? next.toISOString() : null;
}

export function pollTelemetry(events: RunEventRecord[], summary?: ShiftSummary) {
  const polls = events.filter(isPoll);
  const recordedOnly = Math.max(0, (summary?.pollCount ?? 0) - (summary?.idlePollCount ?? 0) - (summary?.activePollCount ?? 0));
  const idleCycles = Math.max(polls.filter(({ kind }) => kind === 'IDLE_POLL').length, summary?.idlePollCount ?? 0);
  const activeCycles = Math.max(polls.filter(({ kind }) => kind === 'ACTIVE_POLL').length, summary?.activePollCount ?? 0);
  const pollErrorsCount = Math.max(polls.filter(({ kind }) => kind === 'POLL_ERROR').length, recordedOnly);
  const epoch = polls.findLast(({ details }) => typeof details?.epochRunId === 'string')?.details?.epochRunId;
  return { pollsCompleted: Math.max(polls.length, summary?.pollCount ?? 0), idleCycles, activeCycles, pollErrorsCount,
    lastCycleAtUtc: polls.at(-1)?.timestamp ?? summary?.lastPollAtUtc ?? null,
    lastSchedulerCheckpointId: typeof epoch === 'string' ? epoch : null,
    regressionChecks: summary?.regressionChecks ?? eventRegressionChecks(events) };
}

export function shiftTelemetry(shift: ShiftRun, control: ShiftControl, status: SchedulerStatus, polls: ReturnType<typeof pollTelemetry>,
  summary: ShiftSummary | undefined, config: NightOpsConfig, runsDir: string) {
  const pollIntervalSeconds = summary?.pollIntervalSeconds ?? (shift.mode === 'SHIFT' && shift.status === 'RUNNING'
    ? config.NIGHTOPS_POLL_INTERVAL_SECONDS : null);
  const nextCycleAtUtc = shift.status === 'RUNNING' && control.state === 'RUNNING' ? nextCycle(polls.lastCycleAtUtc, pollIntervalSeconds) : null;
  const passes = polls.regressionChecks.filter(({ exitCode, timedOut }) => exitCode === 0 && !timedOut).length;
  const last = polls.lastCycleAtUtc === null ? 'No scan timestamp recorded.' : `Last scan: ${polls.lastCycleAtUtc}.`;
  return { ...polls, elapsedMs: elapsed(shift), plannedDurationMs: summary ? summary.targetDurationMinutes * 60_000 : null,
    pollIntervalSeconds, nextCycleAtUtc, schedulerStatus: status,
    healthySummary: `${status}: ${String(config.NIGHTOPS_ALLOWED_REPOS.length)} configured repos, ${String(polls.pollsCompleted)} scans ` +
      `(${String(polls.pollErrorsCount)} poll errors), ${String(passes)}/${String(polls.regressionChecks.length)} regression checks passed. ${last}`,
    evidenceValidation: evidenceValidation(runsDir, shift) };
}
