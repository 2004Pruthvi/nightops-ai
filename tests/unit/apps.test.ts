import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { REDACTED, ShiftRunSchema } from '@nightops/shared';
import { buildServer } from '../../apps/api/src/index.js';
import { routeWorkerCli } from '../../apps/worker/src/index.js';
import { failure } from '../recovery/triage-fixture.js';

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
    const help = await routeWorkerCli(['--help']);
    expect(help.message).toContain('shift:resume');
    expect(await routeWorkerCli(['shift:start', '--help'])).toEqual({ exitCode: 0, message: help.message });
    expect(JSON.parse((await run('shift:status')).message)).toMatchObject({ shifts: 0, incidents: 0, checkpoints: 0, recoveryEvents: 0 });
    expect(await run('shift:resume')).toEqual({ exitCode: 0, message: '{"resumed":0}' });
    const demo = ShiftRunSchema.parse(JSON.parse((await run('demo')).message));
    expect(demo.mode).toBe('DEMO');
    expect(demo.runId).toMatch(/^demo-/);
    const status = await run('shift:status');
    expect(status.exitCode).toBe(0);
    expect(JSON.parse(status.message)).toMatchObject({ shifts: 1, incidents: 2, recoveryEvents: 1, latestShift: demo,
      latestSummary: { runId: demo.runId, mode: 'DEMO', status: 'COMPLETED' }, incidentsByStage: { PR_READY: 1, ESCALATED: 1 } });
    expect(await run('shift:start', '--once', '--offline')).toMatchObject({ exitCode: 0 });
    expect(await run('shift:resume')).toEqual({ exitCode: 0, message: '{"resumed":0}' });
    expect(JSON.parse((await run('shift:status')).message)).toMatchObject({ shifts: 2, incidents: 2, recoveryEvents: 1 });
    expect((await routeWorkerCli(['shift:start', '--db'])).exitCode).toBe(2);
    expect((await routeWorkerCli(['unknown'])).exitCode).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 20_000);

it.each([
  ['--duration-minutes', '0'], ['--duration-minutes', 'NaN'], ['--poll-seconds', '2147484'],
  ['--once', '--once'], ['--unknown'],
])('rejects invalid shift:start options %j', async (...flags) => {
  expect(await routeWorkerCli(['shift:start', ...flags])).toEqual({ exitCode: 2, message: 'Unknown command or invalid argument. Use --help for usage.' });
});

it('rejects non-allowlisted input and redacts input-read failures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-cli-input-'));
  const path = join(root, 'incident.json');
  const secret = 'fixture-input-path-not-live';
  const args = ['shift:start', '--workspace', root, '--db', join(root, 'nightops.sqlite'), '--offline', '--input'];
  vi.stubEnv('NIGHTOPS_ALLOWED_REPOS', 'allowed/repo');
  vi.stubEnv('GITHUB_TOKEN', secret);
  try {
    writeFileSync(path, JSON.stringify({ ...failure, evidence: [secret] }));
    expect(await routeWorkerCli([...args, path])).toEqual({ exitCode: 1, message: 'Repository is not allowlisted' });
    const missing = await routeWorkerCli([...args, join(root, `${secret}.json`)]);
    expect(missing.exitCode).toBe(1);
    expect(missing.message).toContain(`${REDACTED}.json`);
    expect(missing.message).not.toContain(secret);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
