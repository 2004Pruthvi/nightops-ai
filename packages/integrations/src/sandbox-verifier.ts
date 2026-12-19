import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { LocalSandbox } from '@future-agi/omega-core';
import { TestCountsSchema, type TestCounts, type VerificationCheckSummary } from '@nightops/shared';
import { deadlineMs, safeText } from './http.js';

export interface VerificationCommand { name: string; command: string; args: readonly string[] }
interface VerifierOptions { commands?: readonly VerificationCommand[]; timeoutMs?: number }
const defaults: readonly VerificationCommand[] = [
  { name: 'typecheck', command: 'npm', args: ['run', 'typecheck'] },
  { name: 'lint', command: 'npm', args: ['run', 'lint'] },
  { name: 'test', command: 'npm', args: ['test'] },
  { name: 'build', command: 'npm', args: ['run', 'build'] },
];

function resolveCommand(check: VerificationCommand): { command: string; args: string[] } {
  if (check.command !== 'npm') return { command: check.command, args: [...check.args] };
  const npm = process.env.npm_execpath;
  const adjacent = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const cli = npm && basename(npm) === 'npm-cli.js' ? npm : existsSync(adjacent) ? adjacent : undefined;
  if (cli) return { command: process.execPath, args: [cli, ...check.args] };
  if (process.platform === 'win32') throw new Error('Cannot locate npm-cli.js for shell-free execution');
  return { command: 'npm', args: [...check.args] };
}

function countsFromLine(line: string): TestCounts | undefined {
  if (line.startsWith('NIGHTOPS_TEST_COUNTS ')) {
    try { return TestCountsSchema.parse(JSON.parse(line.slice('NIGHTOPS_TEST_COUNTS '.length))); }
    catch { return undefined; }
  }
  if (!/^Tests\s/u.test(line)) return undefined;
  const counts = { passed: 0, failed: 0, skipped: 0 };
  const matches = [...line.matchAll(/\b(\d+) (passed|failed|skipped)\b/g)];
  for (const [, count, name] of matches) {
    if (name === 'passed' || name === 'failed' || name === 'skipped') counts[name] = Number(count);
  }
  return matches.length ? TestCountsSchema.safeParse(counts).data : undefined;
}

export function readTestCounts(output: string): TestCounts | undefined {
  for (const line of stripVTControlCharacters(output).split(/\r?\n/).reverse()) {
    const counts = countsFromLine(line.trim());
    if (counts) return counts;
  }
  return undefined;
}

export class SandboxVerificationRunner {
  private readonly commands: readonly VerificationCommand[];
  private readonly timeout: number;

  constructor(options: VerifierOptions = {}) {
    this.commands = options.commands ?? defaults;
    if (!this.commands.some(({ name }) => name === 'test') || new Set(this.commands.map(({ name }) => name)).size !== this.commands.length) {
      throw new Error('Verification requires unique command names including test');
    }
    this.timeout = deadlineMs(options.timeoutMs ?? 480_000);
  }

  async run(worktreePath: string, phase: 'before' | 'after'): Promise<VerificationCheckSummary[]> {
    const configDir = await mkdtemp(join(tmpdir(), 'nightops-verifier-'));
    try {
      // npm rejects loading the same path as both the user and global config.
      const userConfig = join(configDir, 'user.npmrc');
      const globalConfig = join(configDir, 'global.npmrc');
      await writeFile(userConfig, '');
      await writeFile(globalConfig, '');
      const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
      const sandbox = new LocalSandbox({ mode: 'local', root: worktreePath, inheritEnv: false, timeoutMs: this.timeout, maxOutputBytes: 32_768,
        env: { NPM_CONFIG_USERCONFIG: userConfig, NPM_CONFIG_GLOBALCONFIG: globalConfig, GIT_CONFIG_GLOBAL: nullDevice,
          GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', CI: 'true' } });
      try {
        const results: VerificationCheckSummary[] = [];
        for (const check of this.commands) {
          if (phase === 'after' || check.name === 'test') results.push(await this.runCheck(sandbox, check));
        }
        return results;
      } finally { await sandbox.dispose(); }
    } finally { await rm(configDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }); }
  }

  private async runCheck(sandbox: LocalSandbox, check: VerificationCommand): Promise<VerificationCheckSummary> {
    try {
      const { exitCode, timedOut, stdout, stderr } = await sandbox.run(resolveCommand(check));
      const testCounts = check.name === 'test' ? readTestCounts(`${stderr}\n${stdout}`) : undefined;
      return { name: check.name, exitCode, timedOut, stdout: safeText(stdout), stderr: safeText(stderr), testCounts };
    } catch (error) {
      return { name: check.name, exitCode: 1, timedOut: false, stdout: '', stderr: safeText(error) };
    }
  }
}
