import { z } from 'zod';
import { IncidentIdSchema } from './incident.js';

const count = z.int().nonnegative();
const id = z.int().positive();
const text = z.string();
export const CommitShaSchema = text.regex(/^[a-f0-9]{40}$/);
export const RepairBranchSchema = text.regex(/^nightops\/fix-[a-z0-9-]+-a[1-9][0-9]*$/i, 'Expected a NightOps repair branch');
export const ChangedFileSchema = z.strictObject({ path: text.min(1), insertions: count, deletions: count });
export const WorktreeDiffSchema = z.strictObject({
  beforeCommitSha: CommitShaSchema, afterCommitSha: CommitShaSchema,
  changedFiles: z.array(ChangedFileSchema), unifiedDiff: text,
});
export const RepairPatchSchema = WorktreeDiffSchema.extend({
  incidentId: IncidentIdSchema, attempt: id.max(3), worktreePath: text.min(1), branchName: RepairBranchSchema,
  tirionSessionId: text.min(1), tirionExitCode: z.int(), tirionSummary: text,
});

export const SonarMetricsSnapshotSchema = z.strictObject({
  bugs: count.optional(), vulnerabilities: count.optional(), codeSmells: count.optional(),
  coverage: z.number().min(0).max(100).optional(), duplicatedLinesDensity: z.number().min(0).max(100).optional(),
});
export const SonarReportSchema = z.strictObject({
  status: z.enum(['PENDING', 'UNAVAILABLE', 'ERROR', 'WARN', 'OK']), notes: text,
  analysisId: text.min(1).optional(), ceTaskId: text.min(1).optional(), gateUrl: z.url().optional(),
  conditions: z.array(z.strictObject({ metricKey: text, status: text, actualValue: text.optional(), errorThreshold: text.optional() })).optional(),
  issues: z.array(z.object({ key: text, rule: text, component: text, message: text, line: id.optional(),
    type: text.optional(), impacts: z.array(z.object({ softwareQuality: text })).optional() })).optional(),
});

export const TestCountsSchema = z.strictObject({ passed: count, failed: count, skipped: count });
export const VerificationCheckSummarySchema = z.strictObject({
  name: text.min(1), exitCode: z.int(), timedOut: z.boolean(), stdout: text, stderr: text,
  testCounts: TestCountsSchema.optional(),
});
export const VerificationVerdictSchema = z.strictObject({
  incidentId: IncidentIdSchema, attempt: id.max(3), checks: z.array(VerificationCheckSummarySchema),
  testsBefore: TestCountsSchema.nullable(), testsAfter: TestCountsSchema.nullable(),
  sonarReport: SonarReportSchema.optional(), prNumber: id.optional(), prUrl: z.url().optional(),
  prState: z.enum(['NONE', 'DRAFT', 'READY']),
  verdict: z.enum(['LOCAL_PASSED', 'VERIFIED_PR_READY', 'RETRY_NEEDED', 'BLOCKED', 'ESCALATED']),
  feedback: z.strictObject({ kind: z.enum(['repair', 'diffGuard', 'test', 'sonar', 'publication']), messages: z.array(text) }).optional(),
});
export const GitHubFailedRunSchema = z.object({
  id, name: text, head_sha: CommitShaSchema, html_url: z.url(), conclusion: z.literal('failure'),
  head_branch: text.nullable().optional(), updated_at: text.optional(), event: text.optional(),
  head_repository: z.object({ full_name: text }).nullish(),
});
export const PullRequestResultSchema = z.strictObject({
  number: id, nodeId: text.min(1), url: z.url(), branchName: RepairBranchSchema,
  headSha: CommitShaSchema, draft: z.boolean(), state: z.enum(['open', 'closed']),
});

export type RepairPatch = z.infer<typeof RepairPatchSchema>;
export type WorktreeDiff = z.infer<typeof WorktreeDiffSchema>;
export type SonarMetricsSnapshot = z.infer<typeof SonarMetricsSnapshotSchema>;
export type SonarReport = z.infer<typeof SonarReportSchema>;
export type VerificationCheckSummary = z.infer<typeof VerificationCheckSummarySchema>;
export type VerificationVerdict = z.infer<typeof VerificationVerdictSchema>;
export type RepairFeedback = NonNullable<VerificationVerdict['feedback']>;
export type GitHubFailedRun = z.infer<typeof GitHubFailedRunSchema>;
export type PullRequestResult = z.infer<typeof PullRequestResultSchema>;
export type TestCounts = z.infer<typeof TestCountsSchema>;
