import { expect, it } from 'vitest';
import { IncidentCheckpointSchema, IncidentTransitionSchema, canTransition } from '../../packages/shared/src/state-machine.js';

it('permits retries and blocks bypassing verification', () => {
  expect(canTransition('TESTING', 'RETRY_PENDING')).toBe(true);
  expect(canTransition('RETRY_PENDING', 'REPAIR_STARTED')).toBe(true);
  expect(canTransition('SONAR_PENDING', 'PR_READY')).toBe(false);
  expect(canTransition('SONAR_PASSED', 'PR_READY')).toBe(true);
  expect(canTransition('COMPLETED', 'DETECTED')).toBe(false);
});

it('validates checkpoints and disallows unknown stages and negative attempts', () => {
  const checkpoint = { workflowRunId: 'run-example', checkpoint: { state: {} }, currentStage: 'TESTING', completedStages: ['PATCH_CREATED'], attempt: 0 };
  expect(IncidentCheckpointSchema.parse(checkpoint)).toEqual(checkpoint);
  expect(IncidentCheckpointSchema.safeParse({ ...checkpoint, attempt: -1 }).success).toBe(false);
  expect(IncidentTransitionSchema.safeParse({ from: 'NEW', to: 'DETECTED' }).success).toBe(false);
  expect(IncidentTransitionSchema.safeParse({ from: 'SONAR_PENDING', to: 'BLOCKED' }).success).toBe(true);
  expect(IncidentTransitionSchema.safeParse({ from: 'BLOCKED', to: 'PR_READY' }).success).toBe(false);
});
