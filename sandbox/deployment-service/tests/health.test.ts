import { expect, it } from 'vitest';
import { defaultHealthThresholds, evaluateServiceHealth } from '../src/health.js';
import { event } from './events.js';

it('treats threshold equality as healthy, including full but unexceeded error budget', () => {
  const samples = Array.from({ length: 20 }, (_, i) => event({
    outcome: i === 0 ? 'rolled_back' : 'succeeded', latencyMs: 500, errors: 1,
  }));
  const result = evaluateServiceHealth(samples);
  expect(result.status).toBe('healthy');
  expect(result.checks.map((check) => check.status)).toEqual(['pass', 'pass', 'pass', 'pass']);
  expect(result.checks.find((check) => check.signal === 'errorBudget')?.observed).toBeCloseTo(1);
});

it('surfaces each health breach independently', () => {
  const result = evaluateServiceHealth([event({ outcome: 'rolled_back', latencyMs: 501, errors: 2 })]);
  expect(result.status).toBe('unhealthy');
  expect(result.checks.filter((check) => check.status === 'fail').map((check) => check.signal))
    .toEqual(['successRate', 'rollbackRatio', 'p95LatencyMs', 'errorBudget']);
});

it('reports missing data without masking existing breaches', () => {
  expect(evaluateServiceHealth([]).checks.every((check) => check.status === 'unknown')).toBe(true);
  expect(evaluateServiceHealth([event({ requests: 0 })]).status).toBe('unknown');
  expect(evaluateServiceHealth([event({ requests: 0, outcome: 'failed' })]).status).toBe('unhealthy');
});

it.each([{ requestAvailabilityTarget: 1 }, { minSuccessRate: 2 }, { maxRollbackRatio: -1 }, { maxP95LatencyMs: Number.NaN }])(
  'rejects unusable thresholds %o', (override) => {
    expect(() => evaluateServiceHealth([], { ...defaultHealthThresholds, ...override })).toThrow(RangeError);
  },
);
