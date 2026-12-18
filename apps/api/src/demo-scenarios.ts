import type { InvestigationPlan, SonarReport, TriageInput } from '@nightops/shared';

export const demoScenarios = ['full-suite', 'end-to-end-repair', 'ts-compile', 'unit-test', 'sonar-smell', 'retry-success',
  'low-confidence-escalation', 'crash-recovery', 'verification-blocked'] as const;
export type DemoScenario = typeof demoScenarios[number];

interface Edit {
  file: string;
  line: number;
  before: string;
  hunk: string;
}

interface IncidentFixture {
  number: number;
  title: string;
  category: TriageInput['failureCategory'];
  severity: TriageInput['severity'];
  evidence: string[];
  cause: string;
  confidence: number;
}

export interface RepairFixture extends IncidentFixture {
  edits: readonly Edit[];
  repair: string;
  failedTests: readonly string[];
  issue?: Omit<NonNullable<SonarReport['issues']>[number], 'key'>;
  retryEdits?: readonly Edit[];
  blocked?: true;
  recover?: true;
}

export interface EscalationFixture extends IncidentFixture {
  escalationReason: string;
}

const metrics = 'sandbox/deployment-service/src/metrics.ts';
const releaseSummary = 'sandbox/deployment-service/src/release-summary.ts';
const health = 'sandbox/deployment-service/src/health.ts';

// Recorded source variants; don't open or mutate the actual deployment-service checkout.
const compile: Edit = { file: metrics, line: 40, before: 'successRate: ratio(successful, total, 2),', hunk: `@@ -38,5 +38,5 @@ export function calculateDeploymentMetrics(events: readonly DeploymentEvent[]) {
   return {
     total, successful, failed, rollbacks, requests, errors,
-    successRate: ratio(successful, total, 2),
+    successRate: ratio(successful, total),
     rollbackRatio: ratio(rollbacks, total),
     p95LatencyMs: nearestRankP95(latencies),` };
const timezone: Edit = { file: releaseSummary, line: 30, before: "timeZone: 'UTC', calendar: 'iso8601'", hunk: `@@ -28,5 +28,5 @@
 export function summarizeReleases(events: readonly DeploymentEvent[], timeZone = 'UTC'): DailyReleaseSummary[] {
   const formatter = new Intl.DateTimeFormat('en-CA', {
-    timeZone: 'UTC', calendar: 'iso8601', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit',
+    timeZone, calendar: 'iso8601', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit',
   });
   const days = new Map<string, DeploymentEvent[]>();` };
const comparator: Edit = { file: releaseSummary, line: 39, before: 'return [...days.keys()].sort().map((day) => {', hunk: `@@ -38,5 +38,5 @@ export function summarizeReleases(events: readonly DeploymentEvent[], timeZone = 'UTC'): DailyReleaseSummary[] {
   }
-  return [...days.keys()].sort().map((day) => {
+  return [...days.keys()].sort(compareStrings).map((day) => {
     const bucket = days.get(day) ?? [];
-    return { day, timeZone, services: [...new Set(bucket.map((event) => event.service))].sort(), metrics: calculateDeploymentMetrics(bucket) };
+    return { day, timeZone, services: [...new Set(bucket.map((event) => event.service))].sort(compareStrings), metrics: calculateDeploymentMetrics(bucket) };
   });` };
const serviceComparatorOnly: Edit = { file: releaseSummary, line: 41,
  before: 'services: [...new Set(bucket.map((event) => event.service))].sort()', hunk: `@@ -39,4 +39,4 @@ export function summarizeReleases(events: readonly DeploymentEvent[], timeZone = 'UTC'): DailyReleaseSummary[] {
   return [...days.keys()].sort().map((day) => {
     const bucket = days.get(day) ?? [];
-    return { day, timeZone, services: [...new Set(bucket.map((event) => event.service))].sort(), metrics: calculateDeploymentMetrics(bucket) };
+    return { day, timeZone, services: [...new Set(bucket.map((event) => event.service))].sort(compareStrings), metrics: calculateDeploymentMetrics(bucket) };
   });` };
const unknownHealth: Edit = { file: health, line: 43, before: "if (observed === null) return { signal, status: 'fail', observed, threshold };", hunk: `@@ -42,4 +42,4 @@
 function check(signal: HealthSignal, observed: number | null, threshold: number, accepts: (n: number) => boolean): HealthCheck {
-  if (observed === null) return { signal, status: 'fail', observed, threshold };
+  if (observed === null) return { signal, status: 'unknown', observed, threshold };
   return { signal, status: accepts(observed) ? 'pass' : 'fail', observed, threshold };
 }` };
const rollbackRate: Edit = { file: metrics, line: 40, before: 'successRate: ratio(successful, successful + failed),', hunk: `@@ -38,5 +38,5 @@ export function calculateDeploymentMetrics(events: readonly DeploymentEvent[]) {
   return {
     total, successful, failed, rollbacks, requests, errors,
-    successRate: ratio(successful, successful + failed),
+    successRate: ratio(successful, total),
     rollbackRatio: ratio(rollbacks, total),
     p95LatencyMs: nearestRankP95(latencies),` };

const compileFixture: RepairFixture = { number: 101, title: 'TypeScript rejects deployment metrics', category: 'CI_BUILD_TYPE_FAILURE',
  severity: 'HIGH', evidence: [`${metrics}(40,43): error TS2554: Expected 2 arguments, but got 3.`],
  cause: 'A formatting argument was passed to the two-argument ratio helper.', confidence: 0.98,
  edits: [compile], repair: 'Remove the unsupported third argument without changing the ratio denominator.', failedTests: [] };
const unitFixture: RepairFixture = { number: 102, title: 'Release summary puts deployments on the wrong local day', category: 'CI_TEST_FAILURE',
  severity: 'HIGH', evidence: ['FAIL release-summary.test.ts > groups releases by the requested timezone',
    "AssertionError: expected '2025-02-14' to be '2025-02-13' for America/Los_Angeles"],
  cause: 'The date formatter ignores the requested timezone and always buckets by UTC.', confidence: 0.97,
  edits: [timezone], repair: 'Use the caller-supplied timezone when formatting deployment dates.',
  failedTests: ['groups releases by the requested timezone'] };
const endToEnd: RepairFixture = { ...compileFixture, number: 103, title: 'Deployment CI has a compile error and a release-summary regression',
  evidence: [...compileFixture.evidence, ...unitFixture.evidence], cause: `${compileFixture.cause} ${unitFixture.cause}`,
  edits: [compile, timezone], repair: 'Restore the ratio helper call and the release formatter’s requested timezone.', failedTests: unitFixture.failedTests };
const sonarSmell: RepairFixture = { number: 104, title: 'Sonar flags implicit sorting in release summaries', category: 'SONAR_ISSUE',
  severity: 'MEDIUM', evidence: [`typescript:S2871 ${releaseSummary}:39,41 – provide a comparison function for Array.sort().`],
  cause: 'Both release days and service names rely on an implicit sort comparator.', confidence: 0.96,
  edits: [comparator], repair: 'Use the explicit English-locale comparator for day keys and service names.', failedTests: [],
  issue: { rule: 'typescript:S2871', component: releaseSummary, line: 39,
    message: 'Provide a compare function that depends on the intended element ordering.', type: 'CODE_SMELL' } };
const retrySuccess: RepairFixture = { ...sonarSmell, number: 105, title: 'Sonar retry resolves the remaining release sort finding', retryEdits: [serviceComparatorOnly] };
const lowConfidence: EscalationFixture = { number: 106, title: 'Intermittent deploy failure has no corroborating trace', category: 'UNKNOWN_FAILURE',
  severity: 'MEDIUM', evidence: ['Deployment job: upstream response timed out; trace and reproducible input were not captured.'],
  cause: 'An upstream timeout is possible, but the available logs do not identify a failing module.', confidence: 0.24,
  escalationReason: 'Collect the deployment trace and a reproducible input before attempting a source change.' };
const crashRecovery: RepairFixture = { number: 107, title: 'Health repair resumes after interruption during Sonar analysis', category: 'CI_TEST_FAILURE',
  severity: 'HIGH', evidence: ['FAIL health.test.ts > reports unknown health when no samples exist', "AssertionError: expected 'unhealthy' to be 'unknown'"],
  cause: 'The health checker treats missing observations as failed thresholds.', confidence: 0.95,
  edits: [unknownHealth], repair: 'Represent missing observations as unknown without weakening thresholds.',
  failedTests: ['reports unknown health when no samples exist'], recover: true };
const verificationBlocked: RepairFixture = { number: 108, title: 'Quality gate keeps the deployment-metrics repair in draft', category: 'CI_TEST_FAILURE',
  severity: 'HIGH', evidence: ['FAIL metrics.test.ts > includes rollback attempts in the success rate', 'AssertionError: expected 1 to equal 0.5'],
  cause: 'The success-rate denominator excludes rolled-back attempts.', confidence: 0.96,
  edits: [rollbackRate], repair: 'Use all deployment attempts as the success-rate denominator.',
  failedTests: ['includes rollback attempts in the success rate'], blocked: true };

export const sandboxFixtures = {
  'full-suite': [endToEnd, sonarSmell, retrySuccess, verificationBlocked, lowConfidence, crashRecovery],
  'end-to-end-repair': [endToEnd], 'ts-compile': [compileFixture], 'unit-test': [unitFixture], 'sonar-smell': [sonarSmell],
  'retry-success': [retrySuccess], 'low-confidence-escalation': [lowConfidence], 'crash-recovery': [crashRecovery],
  'verification-blocked': [verificationBlocked],
} satisfies Record<DemoScenario, readonly (RepairFixture | EscalationFixture)[]>;

export const fixtureCitations = (edits: readonly Edit[]): InvestigationPlan['evidenceCitations'] =>
  edits.map(({ file, line, before }) => ({ file, line, excerpt: before }));

export function fixtureDiff(edits: readonly Edit[]) {
  return {
    changedFiles: edits.map(({ file: path, hunk }) => ({ path, insertions: hunk.split('\n').filter((line) => line.startsWith('+')).length,
      deletions: hunk.split('\n').filter((line) => line.startsWith('-')).length })),
    unifiedDiff: `${edits.map(({ file, hunk }) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${hunk}`).join('\n')}\n`,
  };
}
