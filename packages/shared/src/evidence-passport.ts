import { z } from 'zod';
import { FailureCategorySchema, IncidentIdSchema, SeveritySchema, UtcTimestampSchema } from './incident.js';
import { CommitShaSchema, RepairBranchSchema, SonarMetricsSnapshotSchema, SonarReportSchema } from './remediation.js';
import { RunIdSchema, ShiftModeSchema } from './triage.js';

const count = z.int().nonnegative();
const text = z.string();
const texts = z.array(text);

export const IncidentOutcomeSchema = z.enum(['PR_READY', 'ESCALATED', 'BLOCKED', 'FAILED']);
export const EvidencePassportSchema = z.strictObject({
  incidentId: IncidentIdSchema,
  runId: RunIdSchema,
  mode: ShiftModeSchema,
  outcomeStage: IncidentOutcomeSchema,
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  severity: SeveritySchema,
  whatFailed: z.strictObject({
    category: FailureCategorySchema, workflowName: text.nullable(), workflowRunId: z.int().positive().nullable(),
    failedJobName: text.nullable(), sonarIssueKeys: texts, summary: text,
  }),
  failedAtUtc: UtcTimestampSchema.nullable(),
  detectedAtUtc: UtcTimestampSchema,
  evidenceCollected: z.strictObject({
    logExcerpts: texts,
    referencedFiles: texts,
    sonarSnapshotBefore: SonarMetricsSnapshotSchema.extend({ qualityGate: text.optional() }).nullable(),
  }),
  rootCause: z.strictObject({
    summary: text,
    confidence: z.enum(['low', 'medium', 'high']).nullable(),
    score: z.number().min(0).max(1).nullable(),
    citations: z.array(z.strictObject({ file: text, line: z.int().positive().optional(), excerpt: text })),
  }),
  repairSelectionRationale: text,
  changedFiles: z.array(z.strictObject({ path: text, insertions: count, deletions: count })),
  tirionOutput: z.strictObject({
    sessionId: text.nullable(), beforeCommitSha: CommitShaSchema.nullable(), afterCommitSha: CommitShaSchema.nullable(),
    branchName: RepairBranchSchema.nullable(), unifiedDiff: text.nullable(), summary: text,
  }),
  testsBefore: z.strictObject({ passed: count.nullable(), failed: count.nullable(), skipped: count.nullable(), failedNames: texts.nullable() }),
  testsAfter: z.strictObject({
    passed: count.nullable(), failed: count.nullable(), skipped: count.nullable(), newlyPassingNames: texts.nullable(),
    buildPassed: z.boolean().nullable(), typecheckPassed: z.boolean().nullable(), lintPassed: z.boolean().nullable(),
    checks: z.array(z.strictObject({ name: text, exitCode: z.int(), timedOut: z.boolean() })),
  }),
  sonarReport: z.strictObject({
    status: SonarReportSchema.shape.status.nullable(),
    analysisId: text.nullable(), ceTaskId: text.nullable(), gateUrl: text.nullable(),
    newIssuesCount: count.nullable(), resolvedIssuesCount: count.nullable(), notes: text,
    conditions: SonarReportSchema.shape.conditions.unwrap().nullable(),
  }),
  interruptionHistory: z.strictObject({
    wasInterrupted: z.boolean(), recoveryCount: count,
    events: z.array(z.strictObject({
      detectedAtUtc: UtcTimestampSchema, interruptedStage: text, resumedFromCheckpointId: text.nullable(),
      duplicatesPrevented: texts, recoveryDurationMs: count,
    })),
  }),
  nextDeveloperAction: z.strictObject({
    humanApprovalStatus: z.enum(['PENDING_REVIEW', 'APPROVED', 'CHANGES_REQUESTED', 'ESCALATED']),
    prNumber: z.int().positive().nullable(), prUrl: text.nullable(),
    prState: z.enum(['DRAFT', 'READY', 'NONE']), checklist: texts,
  }),
  agentHandoffTimeline: z.array(z.strictObject({
    agent: text, stage: text, startedAtUtc: UtcTimestampSchema, endedAtUtc: UtcTimestampSchema,
    checkpointId: text, status: text,
  })),
});

export type EvidencePassport = z.infer<typeof EvidencePassportSchema>;
export type IncidentOutcome = z.infer<typeof IncidentOutcomeSchema>;
