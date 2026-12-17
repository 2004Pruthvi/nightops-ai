import { z } from 'zod';

export const IncidentStateSchema = z.enum([
  'DETECTED', 'INVESTIGATING', 'INVESTIGATED', 'REPAIR_PLANNED', 'REPAIR_STARTED', 'PATCH_CREATED',
  'TESTING', 'TESTS_PASSED', 'SONAR_PENDING', 'SONAR_PASSED', 'PR_READY', 'RETRY_PENDING',
  'ESCALATED', 'BLOCKED', 'FAILED', 'REPORTED', 'COMPLETED',
]);

export type IncidentState = z.infer<typeof IncidentStateSchema>;

const transitions: Readonly<Record<IncidentState, readonly IncidentState[]>> = {
  DETECTED: ['INVESTIGATING'],
  INVESTIGATING: ['INVESTIGATED', 'ESCALATED'],
  INVESTIGATED: ['REPAIR_PLANNED', 'ESCALATED'],
  REPAIR_PLANNED: ['REPAIR_STARTED'],
  REPAIR_STARTED: ['PATCH_CREATED', 'RETRY_PENDING', 'ESCALATED', 'FAILED'],
  PATCH_CREATED: ['TESTING'],
  TESTING: ['TESTS_PASSED', 'RETRY_PENDING', 'ESCALATED'],
  TESTS_PASSED: ['SONAR_PENDING'],
  SONAR_PENDING: ['SONAR_PASSED', 'BLOCKED', 'RETRY_PENDING', 'ESCALATED'],
  SONAR_PASSED: ['PR_READY', 'BLOCKED'],
  PR_READY: ['REPORTED'],
  RETRY_PENDING: ['REPAIR_STARTED'],
  ESCALATED: ['REPORTED'],
  BLOCKED: ['REPORTED'],
  FAILED: ['REPORTED'],
  REPORTED: ['COMPLETED'],
  COMPLETED: [],
};

export function canTransition(from: IncidentState, to: IncidentState): boolean {
  return transitions[from].includes(to);
}

export const IncidentTransitionSchema = z.strictObject({ from: IncidentStateSchema, to: IncidentStateSchema })
  .refine(({ from, to }) => canTransition(from, to), { path: ['to'], error: 'Invalid incident state transition' });

export const IncidentCheckpointSchema = z.strictObject({
  workflowRunId: z.string().min(1),
  checkpoint: z.unknown().nonoptional(),
  currentStage: IncidentStateSchema,
  completedStages: z.array(IncidentStateSchema),
  attempt: z.int().nonnegative(),
});
