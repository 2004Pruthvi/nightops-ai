import { execFile } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep, win32 } from 'node:path';
import { promisify } from 'node:util';
import { redactSecrets } from '@nightops/shared';

export const WORKSPACE_READ_BYTES = 16_384;
const exec = promisify(execFile);
const protectedSegment = /^(?:\.env.*|\.git|\.github|\.nightops|\.ssh|\.npmrc|\.netrc|node_modules|runs|sonar-project\.properties|(?:package-lock\.json|pnpm-lock\.yaml)|dockerfile.*|docker-compose.*|k8s|terraform)$|(?:\.pem|\.key|\.sqlite(?:-wal|-shm)?|\.tf|\.tfvars)$|secret|credential|(?:^|[._-])(?:auth|iam)(?:$|[._-])/i;

export function isSafeWorkspacePath(path: string): boolean {
  if (!path || isAbsolute(path) || win32.isAbsolute(path) || path.includes(':') || path.includes('\0')) return false;
  return path.split(/[/\\]/).every((part) => part && !part.endsWith('.') && !part.endsWith(' ') && !protectedSegment.test(part));
}

function isInside(root: string, path: string): boolean {
  const child = relative(root, path);
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

export function readWorkspaceFile(workspaceRoot: string, path: string): { text: string; truncated: boolean } {
  if (!isSafeWorkspacePath(path)) throw new Error('Workspace path is protected or invalid');
  const root = realpathSync(workspaceRoot);
  const candidate = resolve(root, ...path.split(/[/\\]/));
  const canonical = realpathSync(candidate);
  if (!isInside(root, canonical) || !isSafeWorkspacePath(relative(root, canonical))) {
    throw new Error('Workspace path escapes the root or resolves to a protected path');
  }
  const expected = statSync(canonical);
  if (!expected.isFile()) throw new Error('Workspace path is not a regular file');
  const flags = process.platform === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fd = openSync(canonical, flags);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || expected.dev !== opened.dev || expected.ino !== opened.ino || realpathSync(candidate) !== canonical) {
      throw new Error('Workspace path changed while being opened');
    }
    const bytes = Buffer.alloc(WORKSPACE_READ_BYTES + 1);
    const length = readSync(fd, bytes);
    return { text: bytes.toString('utf8', 0, Math.min(length, WORKSPACE_READ_BYTES)), truncated: length > WORKSPACE_READ_BYTES };
  } finally {
    closeSync(fd);
  }
}

export async function gitDiffSummary(workspaceRoot: string): Promise<string> {
  const cwd = realpathSync(workspaceRoot);
  // Ignore inherited Git overrides, external diff/textconv helpers, hooks and lazy fetching.
  const env = Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR'].map((key) => [key, process.env[key]]));
  const { stdout } = await exec('git', [
    '--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false',
    'diff', '--stat', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', 'HEAD', '--', '.',
  ], {
    cwd, timeout: 5_000, maxBuffer: WORKSPACE_READ_BYTES, windowsHide: true,
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  return redactSecrets(stdout);
}
