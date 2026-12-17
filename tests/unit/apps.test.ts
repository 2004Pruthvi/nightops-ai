import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ShiftRunSchema } from '@nightops/shared';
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
}, 20_000);

it('routes help, fresh status, idle shift, resume, demo and invalid arguments', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-cli-'));
  const run = (command: string, ...flags: string[]) => routeWorkerCli([command, '--workspace', root, '--json', ...flags]);
  try {
    expect((await routeWorkerCli(['--help'])).message).toContain('shift:resume');
    expect(JSON.parse((await run('shift:status')).message)).toMatchObject({ shifts: 0, incidents: 0, checkpoints: 0, recoveryEvents: 0 });
    expect(await run('shift:start', '--once', '--offline')).toMatchObject({ exitCode: 0 });
    expect(JSON.parse((await run('shift:resume')).message)).toEqual({ resumed: 0 });
    const demo = ShiftRunSchema.parse(JSON.parse((await run('demo')).message));
    expect(demo.mode).toBe('DEMO');
    expect(demo.runId).toMatch(/^demo-/);
    expect(JSON.parse((await run('shift:status')).message)).toMatchObject({ shifts: 2, incidents: 2, recoveryEvents: 1 });
    expect((await routeWorkerCli(['shift:start', '--db'])).exitCode).toBe(2);
    expect((await routeWorkerCli(['unknown'])).exitCode).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 20_000);
