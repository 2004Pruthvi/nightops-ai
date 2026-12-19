import { z } from 'zod';
import { EvidencePassportSchema, IncidentOutcomeSchema } from './evidence-passport.js';
import { IncidentIdSchema, UtcTimestampSchema } from './incident.js';
import { IncidentStateSchema } from './state-machine.js';
import { RecoveryEventSchema, RegressionCheckRecordSchema, ShiftRunSchema } from './triage.js';

const count = z.int().nonnegative();
export const MORNING_HEADLINE = 'Good morning, Pruthvi. Here is what happened while you were asleep.';
const incidentSummary = z.strictObject({
  incidentId: IncidentIdSchema, repository: z.string(), failure: z.string(),
  outcomeStage: IncidentOutcomeSchema, rootCause: EvidencePassportSchema.shape.rootCause,
  action: EvidencePassportSchema.shape.nextDeveloperAction,
});

export const MorningReportSchema = ShiftRunSchema.omit({ status: true }).extend({
  headline: z.literal(MORNING_HEADLINE),
  durationMs: count.nullable(),
  counts: z.strictObject({ totalIncidents: count, fixedIncidents: count, unresolvedIncidents: count,
    inProgressIncidents: count, readyPullRequests: count, recoveryEvents: count }),
  fixedIncidents: z.array(incidentSummary.extend({
    changedFiles: EvidencePassportSchema.shape.changedFiles, unifiedDiff: z.string().nullable(),
    testsBefore: EvidencePassportSchema.shape.testsBefore, testsAfter: EvidencePassportSchema.shape.testsAfter,
  })),
  unresolvedIncidents: z.array(incidentSummary),
  inProgressIncidents: z.array(z.strictObject({ incidentId: IncidentIdSchema, repository: z.string(),
    currentStage: IncidentStateSchema })),
  qualityGates: z.array(EvidencePassportSchema.shape.sonarReport.extend({ incidentId: IncidentIdSchema })),
  recoveryEvents: z.array(RecoveryEventSchema),
  readyPullRequests: z.array(z.strictObject({ incidentId: IncidentIdSchema, repository: z.string(),
    number: z.int().positive(), url: z.string() })),
  nextRecommendedActions: z.array(z.strictObject({ incidentId: IncidentIdSchema, checklist: z.array(z.string()) })),
  executiveSummary: z.string().optional(),
  monitoringSummary: z.strictObject({ repositories: z.array(z.string()), pollsCompleted: count, idlePolls: count, activePolls: count,
    pollErrors: count, workflowsInspected: count, jobsInspected: count, sonarIssuesExamined: count,
    ignoredReasons: z.record(z.string(), count) }).optional(),
  regressionSummary: z.strictObject({ total: count, passed: count, failed: count, timedOut: count, consecutiveFailures: count,
    recoveredAfterFailure: z.boolean(), lastPassedAtUtc: UtcTimestampSchema.nullable(), checks: z.array(RegressionCheckRecordSchema) }).optional(),
  measuredDurationsMs: z.strictObject({ avgDetectToInvestigateMs: count.nullable(), avgRepairMs: count.nullable(),
    avgVerifyMs: count.nullable(), avgRecoveryMs: count.nullable() }).optional(),
  shiftRecommendedActions: z.array(z.string()).optional(),
  generatedAtUtc: UtcTimestampSchema,
});

export type MorningReport = z.infer<typeof MorningReportSchema>;
