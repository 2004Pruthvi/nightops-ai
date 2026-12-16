import type { DeploymentEvent } from '../src/types.js';

export function event(overrides: Partial<DeploymentEvent> = {}): DeploymentEvent {
  return { id: 'deploy-1', service: 'release-api', deployedAt: '2026-12-20T12:00:00Z',
    outcome: 'succeeded', latencyMs: 100, requests: 100, errors: 0, ...overrides };
}
