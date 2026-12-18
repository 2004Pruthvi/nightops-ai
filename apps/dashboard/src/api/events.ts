import type { RunEventRecord } from './types.js';

export const chronological = (left: string, right: string) => Date.parse(left) - Date.parse(right);
export const eventKey = (event: RunEventRecord): string => JSON.stringify([
  event.runId, event.timestamp, event.kind, event.incidentId, event.workflowRunId, event.checkpointId, event.agent, event.stage,
  event.action, event.result, event.error, event.durationMs, event.evidenceRefs, event.details,
]);

export function orderedEvents(events: RunEventRecord[]): RunEventRecord[] {
  return [...new Map(events.map((event) => [eventKey(event), event])).values()]
    .sort((left, right) => chronological(left.timestamp, right.timestamp));
}

export function liveHistory(previous: RunEventRecord[], updated: RunEventRecord[], runId: string | undefined): RunEventRecord[] {
  return orderedEvents([...previous, ...updated].filter((item) => item.runId === runId)).slice(-250);
}

export function isReportEvent(event: RunEventRecord): boolean {
  return ['morning-briefing.completed', 'report.generated', 'report.completed', 'shift.report_written'].includes(event.kind);
}

export function eventLevel(event: RunEventRecord): 'ERROR' | 'WARN' | 'INFO' {
  if (event.error || /error|failed|unavailable/i.test(`${event.kind} ${event.result ?? ''}`)) return 'ERROR';
  return /warn|retry|interrupt|escalat|blocked/i.test(`${event.kind} ${event.stage ?? ''} ${event.result ?? ''}`) ? 'WARN' : 'INFO';
}

export const SIX_HOURS_MS = 6 * 3_600_000;
export const BELOW_MINIMUM = 'Shift in progress — awaiting 6h minimum';
export function validationLabel(phase: string | undefined): string {
  switch (phase) {
    case 'IN_PROGRESS_BELOW_MIN': return BELOW_MINIMUM;
    case 'MIN_HOURS_REACHED': return 'Six-hour minimum reached — shift still in progress';
    case 'VALIDATED': return 'Evidence validated';
    case 'INVALID': return 'Evidence validation incomplete';
    default: return 'Validation not recorded';
  }
}
