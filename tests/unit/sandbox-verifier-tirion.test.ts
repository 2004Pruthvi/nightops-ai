import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSubagentSessionStore, LocalSandbox } from '@future-agi/omega-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REDACTED } from '@nightops/shared';
import { readTestCounts, SandboxVerificationRunner } from '../../packages/integrations/src/sandbox-verifier.js';
import { TirionRepairRunner } from '../../packages/integrations/src/tirion-runner.js';

const credentials = {
  GITHUB_TOKEN: 'fixture-github-token-not-live',
  SONAR_TOKEN: 'fixture-sonar-token-not-live',
  OPENAI_API_KEY: 'fixture-openai-key-not-live',
};
const exposedKeys = `${JSON.stringify(Object.keys(credentials))}.filter((key) => Object.hasOwn(process.env, key))`;
const neverExit = 'setInterval(() => {}, 1000);';
const check = (name: string, script: string) => ({ name, command: process.execPath, args: ['-e', script] });
let root: string;

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'nightops-runners-')); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function seedCredentials() {
  for (const [key, value] of Object.entries(credentials)) vi.stubEnv(key, value);
}

function runTirion(script: string, options?: { captureResultFiles?: boolean; timeoutMs?: number }) {
  const executable = join(root, 'tirion.cjs');
  writeFileSync(executable, `const fs = require('node:fs');
const arg = (flag) => process.argv[process.argv.indexOf(flag) + 1];
${script}`);
  return new TirionRepairRunner({ sessionStorePath: join(root, 'sessions.json'), executable: process.execPath,
    args: [executable], ...options }).run({ worktreePath: root, sessionName: 'repair-fixture', repositoryData: 'Sample evidence' });
}

describe('readTestCounts', () => {
  it('parses the last Vitest test summary after stripping ANSI and ignores test-file totals', () => {
    const output = 'Tests  19 passed\r\nTest Files  1 failed | 2 passed (3)\r\n'
      + '  \u001B[1mTests\u001B[0m  \u001B[31m1 failed\u001B[0m | \u001B[32m5 passed\u001B[0m | 2 skipped (8)\r\n';
    expect(readTestCounts(output)).toEqual({ passed: 5, failed: 1, skipped: 2 });
    expect(readTestCounts('Tests  4 passed (4)')).toEqual({ passed: 4, failed: 0, skipped: 0 });
  });

  it('parses valid machine-readable counts and ignores malformed or invalid lines beneath them', () => {
    const output = 'NIGHTOPS_TEST_COUNTS {"passed":2,"failed":0,"skipped":1}\n'
      + 'NIGHTOPS_TEST_COUNTS {"passed":\nNIGHTOPS_TEST_COUNTS {"passed":-1,"failed":0,"skipped":0}';
    expect(readTestCounts(output)).toEqual({ passed: 2, failed: 0, skipped: 1 });
  });

  it.each(['No tests were run', 'Test Files  3 passed (3)', 'Tests not recorded', 'NIGHTOPS_TEST_COUNTS {',
    'NIGHTOPS_TEST_COUNTS {"passed":"2","failed":0,"skipped":0}', `Tests ${'9'.repeat(25)} passed`])('ignores invalid counts: %s', (output) => {
    expect(readTestCounts(output)).toBeUndefined();
  });
});

describe('SandboxVerificationRunner', { timeout: 20_000 }, () => {
  it('requires a test command and distinct command names', () => {
    const test = check('test', '');
    for (const commands of [[check('lint', '')], [test, test]]) {
      expect(() => new SandboxVerificationRunner({ commands })).toThrow('Verification requires unique command names including test');
    }
  });

  it('runs only tests before repair and all configured checks after repair with credentials stripped', async () => {
    seedCredentials();
    const cli = join(root, 'npm-cli.js');
    writeFileSync(cli, 'console.log(process.argv.slice(2).join(" "));');
    vi.stubEnv('npm_execpath', cli);
    const runner = new SandboxVerificationRunner({ commands: [
      { name: 'lint', command: 'npm', args: ['run', 'lint'] },
      check('test', `console.log(JSON.stringify(${exposedKeys})); console.error('Tests  3 passed (3)');`),
      check('build', 'console.log("built");'),
    ] });
    const testResult = { name: 'test', exitCode: 0, timedOut: false, stdout: '[]\n', stderr: 'Tests  3 passed (3)\n',
      testCounts: { passed: 3, failed: 0, skipped: 0 } };
    expect(await runner.run(root, 'before')).toMatchObject([testResult]);
    expect(await runner.run(root, 'after')).toMatchObject([
      { name: 'lint', exitCode: 0, timedOut: false, stdout: 'run lint\n' }, testResult,
      { name: 'build', exitCode: 0, timedOut: false, stdout: 'built\n' },
    ]);
  });

  it('runs a real npm script without loading duplicate npm configs', async () => {
    const repository = join(import.meta.dirname, '../..');
    const runner = new SandboxVerificationRunner({ commands: [{ name: 'test', command: 'npm', args: ['run', 'validate:run', '--', '--help'] }],
      timeoutMs: 20_000 });
    const results = await runner.run(repository, 'before');
    expect(results).toMatchObject([{ name: 'test', exitCode: 0, timedOut: false }]);
    expect(results[0]?.stdout).toContain('Usage: npm run validate:run -- --run <dir>');
  }, 30_000);

  it('reports a timeout for a test process that never exits', async () => {
    const runner = new SandboxVerificationRunner({ commands: [check('test', neverExit)], timeoutMs: 500 });
    expect(await runner.run(root, 'before')).toMatchObject([{ name: 'test', timedOut: true }]);
  });

  it('returns a safe failure if the verification binary does not exist', async () => {
    const secret = ['ghp', 'fixtureMissingBinary'].join('_');
    const command = join(root, secret);
    const runner = new SandboxVerificationRunner({ commands: [{ name: 'test', command, args: [] }] });
    const results = await runner.run(root, 'before');
    expect(results).toMatchObject([{ name: 'test', exitCode: 1, timedOut: false, stdout: '' }]);
    expect(results[0]?.stderr).toContain(REDACTED);
    expect(results[0]?.stderr).not.toContain(secret);
  });

  it('catches sandbox execution rejection and redacts its error text', async () => {
    seedCredentials();
    vi.spyOn(LocalSandbox.prototype, 'run').mockRejectedValueOnce(new Error(`Cannot execute with ${credentials.GITHUB_TOKEN}`));
    const runner = new SandboxVerificationRunner({ commands: [check('test', '')] });
    expect(await runner.run(root, 'before')).toEqual([
      { name: 'test', exitCode: 1, timedOut: false, stdout: '', stderr: `Cannot execute with ${REDACTED}` },
    ]);
  });
});

describe('TirionRepairRunner', { timeout: 20_000 }, () => {
  it.each([
    [{ summary: 'JSON summary', lastMessage: 'JSON last message' }, 'JSON summary'],
    [{ lastMessage: 'JSON last message' }, 'JSON last message'],
  ])('captures the summary from result JSON %j', async (data, summary) => {
    const result = await runTirion(`fs.writeFileSync(arg('--result-file'), ${JSON.stringify(JSON.stringify(data))});
fs.writeFileSync(arg('--output-last-message'), 'Text fallback');`);
    expect(result).toMatchObject({ exitCode: 0, timedOut: false, succeeded: true, summary });
  });

  it.each([
    ['malformed', `fs.writeFileSync(arg('--result-file'), '{');`],
    ['wrong shape', `fs.writeFileSync(arg('--result-file'), '{"summary":42}');`],
    ['oversized', `fs.writeFileSync(arg('--result-file'), JSON.stringify({ summary: 'a'.repeat(32_769) }));`],
    ['non-file', `fs.mkdirSync(arg('--result-file'));`],
    ['missing', ''],
  ])('falls back to the text message for a %s result file', async (_label, makeResult) => {
    const result = await runTirion(`${makeResult}\nfs.writeFileSync(arg('--output-last-message'), 'Text fallback');`);
    expect(result).toMatchObject({ exitCode: 0, succeeded: true, summary: 'Text fallback' });
  });

  it('omits both file options with capture disabled and uses the command summary', async () => {
    const result = await runTirion(`process.exitCode = Number(process.argv.includes('--result-file') || process.argv.includes('--output-last-message'));`,
      { captureResultFiles: false });
    expect(result).toMatchObject({ exitCode: 0, succeeded: true });
    expect(result.summary).toMatch(/^Subagent tirion-repair succeeded/);
  });

  it('forwards Tirion home, isolates credentials, and redacts returned and persisted evidence', async () => {
    seedCredentials();
    vi.stubEnv('TIRION_HOME', 'fixture-tirion-home');
    const stdout = `stdout ${REDACTED}\n{"exposed":[],"home":"fixture-tirion-home"}\n`;
    const stderr = `stderr ${REDACTED}\n`;
    const result = await runTirion(`console.log('stdout ${credentials.GITHUB_TOKEN}');
console.log(JSON.stringify({ exposed: ${exposedKeys}, home: process.env.TIRION_HOME }));
console.error('stderr ${credentials.SONAR_TOKEN}');
fs.writeFileSync(arg('--result-file'), JSON.stringify({ summary: 'summary ${credentials.OPENAI_API_KEY}' }));`);
    expect(result).toMatchObject({ succeeded: true, stdout, stderr, summary: `summary ${REDACTED}` });
    const path = join(root, 'sessions.json');
    const session = await new FileSubagentSessionStore(path).get(result.sessionId);
    expect(session?.result).toMatchObject({ stdout, stderr, evidence: { stdoutPreview: stdout, stderrPreview: stderr } });
    const persisted = readFileSync(path, 'utf8');
    for (const secret of Object.values(credentials)) expect(persisted).not.toContain(secret);
  });

  it('returns a timed-out repair as unsuccessful', async () => {
    const result = await runTirion(neverExit, { timeoutMs: 1_000 });
    expect(result).toMatchObject({ timedOut: true, succeeded: false });
  });
});
