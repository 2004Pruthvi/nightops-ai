export type DeploymentOutcome = 'succeeded' | 'failed' | 'rolled_back';

/** An attempt's final outcome and its observed post-deploy request window. */
export interface DeploymentEvent {
  readonly id: string;
  readonly service: string;
  /** ISO 8601 timestamp with an explicit UTC offset (or Z). */
  readonly deployedAt: string;
  readonly outcome: DeploymentOutcome;
  readonly latencyMs: number;
  readonly requests: number;
  readonly errors: number;
}

export interface DeploymentMetrics {
  readonly total: number;
  readonly successful: number;
  readonly failed: number;
  readonly rollbacks: number;
  readonly successRate: number | null;
  readonly rollbackRatio: number | null;
  readonly p95LatencyMs: number | null;
  readonly requests: number;
  readonly errors: number;
  readonly errorRate: number | null;
}
