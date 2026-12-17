import { z } from 'zod';
import { calculateDeploymentMetrics } from './metrics.js';
import type { DeploymentEvent, DeploymentMetrics } from './types.js';

export interface DailyReleaseSummary {
  readonly day: string;
  readonly timeZone: string;
  readonly services: readonly string[];
  readonly metrics: DeploymentMetrics;
}

const instant = z.iso.datetime({ offset: true });
const compareStrings = (left: string, right: string) => left.localeCompare(right, 'en');

function dayKey(timestamp: string, formatter: Intl.DateTimeFormat): string {
  if (!instant.safeParse(timestamp).success) {
    throw new RangeError('Deployment timestamp must be an ISO 8601 instant with an explicit offset');
  }
  const parts = formatter.formatToParts(new Date(timestamp));
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) throw new RangeError('Unable to format deployment date');
  return `${year.padStart(4, '0')}-${month}-${day}`;
}

/** Bucket attempts by calendar day in the requested zone, not the runtime's local zone. */
export function summarizeReleases(events: readonly DeploymentEvent[], timeZone = 'UTC'): DailyReleaseSummary[] {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone, calendar: 'iso8601', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const days = new Map<string, DeploymentEvent[]>();
  for (const event of events) {
    const day = dayKey(event.deployedAt, formatter);
    const bucket = days.get(day);
    if (bucket) bucket.push(event);
    else days.set(day, [event]);
  }
  return [...days.keys()].sort(compareStrings).map((day) => {
    const bucket = days.get(day) ?? [];
    return { day, timeZone, services: [...new Set(bucket.map((event) => event.service))].sort(compareStrings), metrics: calculateDeploymentMetrics(bucket) };
  });
}
