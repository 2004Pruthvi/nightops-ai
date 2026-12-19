import { z } from 'zod';
import type { RegressionCheckRecord, RunEventRecord } from './triage.js';

const count = z.int().nonnegative();
export const DiscoveryTelemetrySchema = z.strictObject({
  repositoriesInspected: count, workflowsInspected: count, jobsInspected: count, sonarIssuesExamined: count,
  candidatesDiscovered: count, eligibleIncidents: count, ignoredReasons: z.record(z.string(), count),
});
export type DiscoveryTelemetry = z.infer<typeof DiscoveryTelemetrySchema>;

export function latestDiscoveryTelemetry(polls: readonly RunEventRecord[]) {
  for (let index = polls.length - 1; index >= 0; index--) {
    const { data } = DiscoveryTelemetrySchema.safeParse(polls[index]?.details?.telemetry);
    if (data) return data;
  }
  return undefined;
}

export function summarizeRegressionChecks(records: readonly RegressionCheckRecord[]) {
  const checks = records.toSorted((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  let passed = 0;
  let timedOut = 0;
  let consecutiveFailures = 0;
  let recoveredAfterFailure = false;
  let lastPassedAtUtc: string | null = null;
  for (const check of checks) {
    if (check.timedOut) timedOut++;
    if (check.exitCode === 0 && !check.timedOut) {
      passed++;
      recoveredAfterFailure ||= consecutiveFailures > 0;
      consecutiveFailures = 0;
      lastPassedAtUtc = check.timestamp;
    } else consecutiveFailures++;
  }
  return { total: checks.length, passed, failed: checks.length - passed, timedOut, consecutiveFailures, recoveredAfterFailure, lastPassedAtUtc };
}

export function discoveryTotals(polls: readonly RunEventRecord[]) {
  const latest = latestDiscoveryTelemetry(polls);
  return { workflowsInspected: latest?.workflowsInspected ?? null, jobsInspected: latest?.jobsInspected ?? null,
    sonarIssuesExamined: latest?.sonarIssuesExamined ?? null, ignoredReasons: latest?.ignoredReasons ?? null };
}
