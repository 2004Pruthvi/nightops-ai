import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { REDACTED } from '@nightops/shared';
import { gitDiffSummary, isSafeWorkspacePath, readWorkspaceFile, WORKSPACE_READ_BYTES } from '../../packages/agents/src/workspace.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'nightops-workspace-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it.each([
  '.env', '.env.local', '.git/HEAD', '.github/workflows/ci.yml', 'runs/foo.jsonl', 'sonar-project.properties',
  'package-lock.json', 'db.sqlite', 'src/mysecret.ts', 'credentials/index.ts', 'foo_auth.ts',
  'src/file.', 'src/file ', 'src./file.ts', 'src /file.ts', '/absolute/path.ts', 'C:\\absolute\\file.ts',
  '\\\\server\\share\\file.ts', '../outside.ts', 'src/../file.ts', '..\\outside.ts', 'file.ts:stream', '', 'src//file.ts',
  'src/file\0.ts',
])('rejects unsafe workspace path %j', (path) => {
  expect(isSafeWorkspacePath(path)).toBe(false);
  expect(() => readWorkspaceFile(root, path)).toThrow('Workspace path is protected or invalid');
});

it('rejects directory reads and links into protected or external directories', () => {
  const workspace = join(root, 'workspace');
  const outside = join(root, 'outside');
  const protectedDir = join(workspace, '.git');
  mkdirSync(protectedDir, { recursive: true });
  mkdirSync(outside);
  for (const [alias, target] of [['external', outside], ['internal', protectedDir]] as const) {
    writeFileSync(join(target, 'file.ts'), 'not readable');
    symlinkSync(target, join(workspace, alias), 'junction');
    const path = `${alias}/file.ts`;
    expect(isSafeWorkspacePath(path)).toBe(true);
    expect(() => readWorkspaceFile(workspace, path)).toThrow('Workspace path escapes the root or resolves to a protected path');
  }
  mkdirSync(join(workspace, 'src'));
  expect(() => readWorkspaceFile(workspace, 'src')).toThrow('Workspace path is not a regular file');
});

it('reads up to the byte cap and distinguishes exact-size from truncated files', () => {
  mkdirSync(join(root, 'src'));
  const path = join(root, 'src', 'file.ts');
  const text = 'é'.repeat(WORKSPACE_READ_BYTES / 2);
  writeFileSync(path, text);
  expect(readWorkspaceFile(root, 'src/file.ts')).toEqual({ text, truncated: false });
  writeFileSync(path, `${text}!`);
  expect(readWorkspaceFile(root, 'src\\file.ts')).toEqual({ text, truncated: true });
});

it('returns a redacted Git diff stat without including the patch content', async () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init');
  const secret = ['ghp', 'fixtureOnly'].join('_');
  const filename = `${secret}.ts`;
  const path = join(root, filename);
  writeFileSync(path, 'before\n');
  git('add', '--', filename);
  const commit = git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit-tree', git('write-tree'), '-m', 'Fixture');
  git('update-ref', 'HEAD', commit);
  writeFileSync(path, 'new patch content\n');
  const summary = await gitDiffSummary(root);
  expect(summary).toContain(`${REDACTED}.ts`);
  expect(summary).toContain('1 file changed');
  expect(summary).not.toContain(secret);
  expect(summary).not.toContain('new patch content');
});
