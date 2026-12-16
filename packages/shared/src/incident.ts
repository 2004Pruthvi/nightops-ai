import { z } from 'zod';

export const SeveritySchema = z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);
export const FailureCategorySchema = z.enum(['CI_TEST_FAILURE', 'CI_BUILD_TYPE_FAILURE', 'SONAR_ISSUE', 'UNKNOWN_FAILURE']);
export const IncidentIdSchema = z.string().regex(/^INC-\d{8}-[a-f\d]+$/);
export const UtcTimestampSchema = z.iso.datetime();
const positiveId = z.int().positive();

export const SentinelIncidentSchema = z.strictObject({
  incidentId: IncidentIdSchema,
  dedupeKey: z.string().regex(/^[a-f\d]{64}$/),
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  commitSha: z.string().regex(/^[a-f\d]{40}$/),
  workflowRunId: positiveId.nullable(),
  jobId: positiveId.nullable(),
  failureCategory: FailureCategorySchema,
  severity: SeveritySchema,
  sanitizedEvidence: z.array(z.string()),
  sonarIssueKeys: z.array(z.string()),
  detectedAtUtc: UtcTimestampSchema,
});

export type SentinelIncident = z.infer<typeof SentinelIncidentSchema>;
