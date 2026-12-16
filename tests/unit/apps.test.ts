import { expect, it } from 'vitest';
import { buildServer } from '../../apps/api/src/index.js';
import { routeWorkerCli } from '../../apps/worker/src/index.js';

it('serves a keyless health endpoint', async () => {
  const app = buildServer();
  try {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json<unknown>()).toEqual({ status: 'ok', service: 'nightops-api' });
  } finally {
    await app.close();
  }
});

it('routes help, reserved shift commands, demo and invalid commands', () => {
  expect(routeWorkerCli(['--help']).message).toContain('shift:resume');
  for (const command of ['shift:start', 'shift:status', 'shift:resume']) {
    const { exitCode, message } = routeWorkerCli([command]);
    expect(exitCode).toBe(0);
    expect(message).toContain('scaffold');
  }
  expect(routeWorkerCli(['demo']).message).toMatch(/^DEMO/);
  expect(routeWorkerCli(['unknown']).exitCode).toBe(2);
});
