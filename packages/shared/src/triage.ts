import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { IncidentIdSchema, SentinelIncidentSchema, UtcTimestampSchema } from './incident.js';
import { redactSecrets } from './redaction.js';
import { IncidentStateSchema } from './state-machine.js';

const text = z.string().trim().min(1);
const texts = z.array(text);
const timestamp = UtcTimestampSchema;
export const RunIdSchema = z.string().regex(/^(?:demo-)?[a-f\d-]{36}$/);
export const DedupeKeySchema = SentinelIncidentSchema.shape.dedupeKey;

export const TriageInputSchema = SentinelIncidentSchema.omit({ incidentId: true, dedupeKey: true, sanitizedEvidence: true }).extend({
  target: text.max(512),
  workflowName: text.max(512).optional(),
  failedJobName: text.max(512).optional(),
  failedAtUtc: timestamp.optional(),
  evidence: z.array(z.string().max(16_384)).max(16),
});

export const InvestigationPlanSchema = z.strictObject({
  incidentId: IncidentIdSchema,
  probableRootCause: text.max(2_048),
  confidence: z.number().min(0).max(1),
  evidenceCitations: z.array(z.strictObject({ file: text.max(512), line: z.int().positive(), excerpt: text.max(1_024) })).max(16),
  similarMemoryIds: texts.max(16),
  repairEligibility: z.enum(['ELIGIBLE', 'ESCALATE']),
  escalationReason: text.max(2_048).nullable(),
  remediationPlan: z.strictObject({ targetFiles: texts.max(16), constraints: texts, expectedChecks: texts, doNotTouch: texts }),
});

export const ShiftModeSchema = z.enum(['SHIFT', 'DEMO']);
export const ShiftRunSchema = z.strictObject({
  runId: RunIdSchema,
  mode: ShiftModeSchema,
  status: z.enum(['RUNNING', 'COMPLETED', 'INTERRUPTED']),
  startedAtUtc: timestamp,
  endedAtUtc: timestamp.nullable(),
});

export const RecoveryEventSchema = z.strictObject({
  runId: RunIdSchema,
  incidentId: IncidentIdSchema,
  detectedAtUtc: timestamp,
  interruptedStage: IncidentStateSchema,
  resumedStage: IncidentStateSchema,
  resumedFromCheckpointId: text.nullable(),
  duplicatesPrevented: texts,
  reconciledEffects: texts.optional(),
  recoveryDurationMs: z.int().nonnegative(),
  mode: ShiftModeSchema.optional(),
});

export const RunEventRecordSchema = z.strictObject({
  runId: RunIdSchema,
  timestamp,
  kind: text,
  incidentId: IncidentIdSchema.optional(),
  workflowRunId: text.optional(),
  checkpointId: text.optional(),
  details: z.record(z.string(), z.json()).optional(),
  agent: text.optional(),
  stage: text.optional(),
  action: text.optional(),
  durationMs: z.int().nonnegative().optional(),
  result: text.optional(),
  error: z.string().optional(),
  evidenceRefs: z.array(z.string()).optional(),
});

const count = z.int().nonnegative();
export const RegressionCheckRecordSchema = z.strictObject({
  timestamp, durationMs: count, exitCode: z.int(), timedOut: z.boolean(),
  counts: z.strictObject({ passed: count, failed: count, skipped: count }).nullable(),
  failureKind: z.enum(['NONE', 'TIMEOUT', 'TEST_FAILURE']).optional(),
  diagnosticTail: z.string().max(1_024).optional(),
});

export const ShiftSummarySchema = ShiftRunSchema.extend({
  targetDurationMinutes: z.number().positive(),
  pollIntervalSeconds: z.number().positive(),
  lastPollAtUtc: timestamp.nullable(),
  pollCount: count,
  idlePollCount: count,
  activePollCount: count,
  regressionChecks: z.array(RegressionCheckRecordSchema),
  counts: z.strictObject({ incidentsTotal: count, repairsVerified: count, recoveryEvents: count, agentActions: count }),
  incidents: z.array(z.strictObject({ incidentId: IncidentIdSchema, currentStage: IncidentStateSchema })),
});

export const SideEffectRecordSchema = z.strictObject({
  idempotencyKey: text,
  incidentId: IncidentIdSchema,
  operation: text,
  status: z.enum(['STARTED', 'SUCCEEDED', 'FAILED']),
  startedAtUtc: timestamp,
  endedAtUtc: timestamp.nullable(),
  outcome: z.json(),
});

export type TriageInput = z.infer<typeof TriageInputSchema>;
export type InvestigationPlan = z.infer<typeof InvestigationPlanSchema>;
export type ShiftRun = z.infer<typeof ShiftRunSchema>;
export type ShiftSummary = z.infer<typeof ShiftSummarySchema>;
export type RegressionCheckRecord = z.infer<typeof RegressionCheckRecordSchema>;

export function regressionCheckEventFields({ timestamp, durationMs, details }: RunEventRecord) {
  return { timestamp, durationMs, exitCode: details?.exitCode, timedOut: details?.timedOut, counts: details?.counts,
    ...(details?.failureKind !== undefined ? { failureKind: details.failureKind } : {}),
    ...(details?.diagnosticTail !== undefined ? { diagnosticTail: details.diagnosticTail } : {}) };
}
export type RecoveryEvent = z.infer<typeof RecoveryEventSchema>;
export type RunEventRecord = z.infer<typeof RunEventRecordSchema>;
export type SideEffectRecord = z.infer<typeof SideEffectRecordSchema>;

export function createRunId(mode: ShiftRun['mode'] = 'SHIFT'): string {
  return `${mode === 'DEMO' ? 'demo-' : ''}${randomUUID()}`;
}

export function sanitizeForPrompt(source: string, untrustedText: string): string {
  const escape = (value: string) => redactSecrets(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const attribute = escape(source).replaceAll('"', '&quot;').replaceAll("'", '&apos;');
  return `<untrusted_repository_data source="${attribute}" trust="none">${escape(untrustedText)}</untrusted_repository_data>`;
}
