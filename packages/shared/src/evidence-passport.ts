import { z } from 'zod';
import { IncidentIdSchema, SeveritySchema, UtcTimestampSchema } from './incident.js';

const count = z.int().nonnegative();
const text = z.string();
const texts = z.array(text);

export const EvidencePassportSchema = z.strictObject({
  incidentId: IncidentIdSchema,
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  severity: SeveritySchema,
  whatFailed: z.strictObject({
    category: text, workflowName: text, workflowRunId: count, failedJobName: text, sonarIssueKeys: texts, summary: text,
  }),
  failedAtUtc: UtcTimestampSchema,
  detectedAtUtc: UtcTimestampSchema,
  evidenceCollected: z.strictObject({
    logExcerpts: texts,
    referencedFiles: texts,
    sonarSnapshotBefore: z.strictObject({ bugs: count, vulnerabilities: count, codeSmells: count, qualityGate: text }),
  }),
  rootCause: z.strictObject({
    summary: text,
    confidence: z.enum(['low', 'medium', 'high']),
    score: z.number().min(0).max(1),
    citations: z.array(z.strictObject({ file: text, line: z.int().positive().optional(), excerpt: text })),
  }),
  repairSelectionRationale: text,
  changedFiles: z.array(z.strictObject({ path: text, insertions: count, deletions: count })),
  tirionOutput: z.strictObject({
    sessionId: text, beforeCommitSha: text, afterCommitSha: text, branchName: text, unifiedDiff: text, summary: text,
  }),
  testsBefore: z.strictObject({ passed: count, failed: count, failedNames: texts }),
  testsAfter: z.strictObject({
    passed: count, failed: count, newlyPassingNames: texts, buildPassed: z.boolean(),
    typecheckPassed: z.boolean(), lintPassed: z.boolean(),
  }),
  sonarReport: z.strictObject({
    status: z.enum(['OK', 'ERROR', 'WARN', 'PENDING', 'UNAVAILABLE']),
    analysisId: text.nullable(), ceTaskId: text.nullable(), gateUrl: text.nullable(),
    newIssuesCount: count, resolvedIssuesCount: count, notes: text,
  }),
  interruptionHistory: z.strictObject({
    wasInterrupted: z.boolean(), recoveryCount: count,
    events: z.array(z.strictObject({
      detectedAtUtc: UtcTimestampSchema, interruptedStage: text, resumedFromCheckpointId: text,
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
