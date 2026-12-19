import type { DeploymentEvent, DeploymentMetrics } from './types.js';

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

function nearestRankP95(values: number[]): number | null {
  values.sort((a, b) => a - b);
  return values[Math.ceil(values.length * 0.95) - 1] ?? null;
}

function validateSamples(event: DeploymentEvent): void {
  if (!Number.isFinite(event.latencyMs) || event.latencyMs < 0) {
    throw new RangeError('Deployment latency must be finite and nonnegative');
  }
  if (!Number.isSafeInteger(event.requests) || !Number.isSafeInteger(event.errors)
    || event.requests < 0 || event.errors < 0 || event.errors > event.requests) {
    throw new RangeError('Deployment request counts must be nonnegative safe integers with errors <= requests');
  }
}

export function calculateDeploymentMetrics(events: readonly DeploymentEvent[]): DeploymentMetrics {
  const outcomes: Record<DeploymentEvent['outcome'], number> = { succeeded: 0, failed: 0, rolled_back: 0 };
  const latencies: number[] = [];
  let requests = 0;
  let errors = 0;
  for (const event of events) {
    validateSamples(event);
    outcomes[event.outcome]++;
    latencies.push(event.latencyMs);
    requests += event.requests;
    errors += event.errors;
    if (!Number.isSafeInteger(requests)) throw new RangeError('Total deployment request count exceeds safe integer range');
  }
  const { succeeded: successful, failed, rolled_back: rollbacks } = outcomes;
  const total = events.length;

  return {
    total, successful, failed, rollbacks, requests, errors,
    successRate: ratio(successful, total),
    rollbackRatio: ratio(rollbacks, total),
    p95LatencyMs: nearestRankP95(latencies),
    errorRate: ratio(errors, requests),
  };
}

export function calculateErrorBudgetRemaining(metrics: DeploymentMetrics, maxErrorRate = 0.05): number | null {
  if (metrics.errorRate === null) return null;
  if (!Number.isFinite(maxErrorRate) || maxErrorRate <= 0 || maxErrorRate > 1) {
    throw new RangeError('Error budget threshold must be in (0, 1]');
  }
  return Math.max(0, maxErrorRate - metrics.errorRate);
}
