import { expect, it } from 'vitest';
import { calculateDeploymentMetrics } from '../src/index.js';
import { event } from './events.js';

it('includes rollbacks and failures in the success-rate denominator and weights errors by request volume', () => {
  const samples = [event(), event({ outcome: 'failed', requests: 20, errors: 1 }),
    event({ outcome: 'rolled_back', requests: 80, errors: 9, latencyMs: 300 })];
  expect(calculateDeploymentMetrics(samples)).toEqual({
    total: 3, successful: 1, failed: 1, rollbacks: 1, successRate: 1 / 3, rollbackRatio: 1 / 3,
    p95LatencyMs: 300, requests: 200, errors: 10, errorRate: 0.05,
  });
  expect(calculateDeploymentMetrics([event({ outcome: 'rolled_back' })]).successRate).toBe(0);
});

it('uses nearest-rank p95 without changing input order', () => {
  const events = Array.from({ length: 20 }, (_, index) => event({ latencyMs: 20 - index }));
  expect(calculateDeploymentMetrics(events).p95LatencyMs).toBe(19);
  expect(events[0]?.latencyMs).toBe(20);
});

it('distinguishes no attempts from attempts with no traffic', () => {
  expect(calculateDeploymentMetrics([])).toMatchObject({ total: 0, successRate: null, rollbackRatio: null, p95LatencyMs: null, errorRate: null });
  expect(calculateDeploymentMetrics([event({ requests: 0, latencyMs: 0 })])).toMatchObject({ successRate: 1, p95LatencyMs: 0, errorRate: null });
});

it.each([
  { latencyMs: Number.NaN }, { latencyMs: Number.POSITIVE_INFINITY }, { latencyMs: -1 },
  { requests: -1 }, { requests: 1.5 }, { errors: -1 }, { requests: 0, errors: 1 },
])('rejects invalid telemetry %o', (overrides) => {
  expect(() => calculateDeploymentMetrics([event(overrides)])).toThrow(RangeError);
});

it('rejects an unsafe aggregate count', () => {
  expect(() => calculateDeploymentMetrics([event({ requests: Number.MAX_SAFE_INTEGER }), event()])).toThrow(RangeError);
});

import { calculateErrorBudgetRemaining } from '../src/index.js';

it('calculates remaining error budget from traffic error rate', () => {
  const summary = calculateDeploymentMetrics([event({ requests: 100, errors: 2 })]);
  expect(calculateErrorBudgetRemaining(summary, 0.05)).toBeCloseTo(0.03, 6);
  expect(calculateErrorBudgetRemaining(calculateDeploymentMetrics([]))).toBeNull();
  expect(() => calculateErrorBudgetRemaining(summary, 0)).toThrow(RangeError);
});
