import { calculateDeploymentMetrics } from './metrics.js';
import type { DeploymentEvent } from './types.js';

export interface HealthThresholds {
  readonly minSuccessRate: number;
  readonly maxRollbackRatio: number;
  readonly maxP95LatencyMs: number;
  readonly requestAvailabilityTarget: number;
}

export const defaultHealthThresholds: HealthThresholds = Object.freeze({
  minSuccessRate: 0.95,
  maxRollbackRatio: 0.05,
  maxP95LatencyMs: 500,
  requestAvailabilityTarget: 0.99,
});

export type HealthSignal = 'successRate' | 'rollbackRatio' | 'p95LatencyMs' | 'errorBudget';

type SignalStatus = 'pass' | 'fail' | 'unknown';

interface HealthCheck {
  readonly signal: HealthSignal;
  readonly status: SignalStatus;
  readonly observed: number | null;
  readonly threshold: number;
}

function withinUnitInterval(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function validateThresholds(thresholds: HealthThresholds): void {
  const { minSuccessRate, maxRollbackRatio, maxP95LatencyMs, requestAvailabilityTarget } = thresholds;
  if (!withinUnitInterval(minSuccessRate) || !withinUnitInterval(maxRollbackRatio)
    || !withinUnitInterval(requestAvailabilityTarget) || requestAvailabilityTarget === 1
    || !Number.isFinite(maxP95LatencyMs) || maxP95LatencyMs < 0) {
    throw new RangeError('Invalid deployment health thresholds');
  }
}

function check(signal: HealthSignal, observed: number | null, threshold: number, accepts: (n: number) => boolean): HealthCheck {
  if (observed === null) return { signal, status: 'unknown', observed, threshold };
  return { signal, status: accepts(observed) ? 'pass' : 'fail', observed, threshold };
}

export function evaluateServiceHealth(events: readonly DeploymentEvent[], thresholds = defaultHealthThresholds) {
  validateThresholds(thresholds);
  const metrics = calculateDeploymentMetrics(events);
  const { minSuccessRate, maxRollbackRatio, maxP95LatencyMs, requestAvailabilityTarget } = thresholds;
  // Compare availability to the SLO directly to avoid rounding 1 - target at the boundary.
  const availability = metrics.errorRate === null ? null : 1 - metrics.errorRate;
  const budgetConsumed = metrics.errorRate === null ? null : metrics.errorRate / (1 - requestAvailabilityTarget);
  const checks = [
    check('successRate', metrics.successRate, minSuccessRate, (n) => n >= minSuccessRate),
    check('rollbackRatio', metrics.rollbackRatio, maxRollbackRatio, (n) => n <= maxRollbackRatio),
    check('p95LatencyMs', metrics.p95LatencyMs, maxP95LatencyMs, (n) => n <= maxP95LatencyMs),
    check('errorBudget', budgetConsumed, 1, () => availability !== null && availability >= requestAvailabilityTarget),
  ];
  const status = checks.some((item) => item.status === 'fail') ? 'unhealthy'
    : checks.some((item) => item.status === 'unknown') ? 'unknown' : 'healthy';
  return { status, metrics, checks } as const;
}
