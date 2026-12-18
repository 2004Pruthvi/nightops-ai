import type { RunEventRecord } from '@nightops/shared';

export function sourceTelemetry(events: RunEventRecord[]) {
  const latest = new Map<string, RunEventRecord>();
  for (const event of events) {
    if (event.kind !== 'poll.source_error' && event.kind !== 'poll.source_scanned') continue;
    const repository = event.details?.repository;
    if (typeof repository === 'string' && event.action) latest.set(`${repository.toLowerCase()}:${event.action.toLowerCase()}`, event);
  }
  return [...latest.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

export function lastSourceError(events: RunEventRecord[]): string | null {
  const latest = events.findLast(({ kind }) => kind === 'poll.source_error');
  return latest ? latest.error ?? 'Source error recorded without details' : null;
}
