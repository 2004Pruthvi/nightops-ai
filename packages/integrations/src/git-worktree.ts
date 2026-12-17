import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { CommitShaSchema, IncidentIdSchema, RepairBranchSchema, WorktreeDiffSchema, type WorktreeDiff } from '@nightops/shared';
import { httpUrl, safeText } from './http.js';

const exec = promisify(execFile);
const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
export interface RepairWorktree { worktreePath: string; branchName: string; baseCommitSha: string }
export interface PrepareWorktreeInput { repositoryPath: string; incidentId: string; attempt: number; baseCommitSha: string }
export type RepairBranchState =
  | { hasCommittedPatch: false; headSha: string | null; worktreePath: string; worktree?: RepairWorktree; dirty: boolean }
  | { hasCommittedPatch: true; headSha: string; worktree: RepairWorktree; diff: WorktreeDiff; dirty: boolean };
interface GitOptions { auth?: { url: string; token: string }; objectDirectory?: string; remote?: boolean }

function gitEnv(auth?: GitOptions['auth']): NodeJS.ProcessEnv {
  const env = Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR'].map((key) => [key, process.env[key]]));
  return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: nullDevice, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: auth ? '1' : '0',
    ...(auth ? { GIT_CONFIG_KEY_0: `http.${auth.url}.extraHeader`, GIT_CONFIG_VALUE_0: `Authorization: Basic ${encodedAuth(auth.token)}` } : {}),
  };
}

function encodedAuth(token: string): string { return Buffer.from(`x-access-token:${token}`).toString('base64'); }

async function git(cwd: string, args: string[], options: GitOptions = {}): Promise<string> {
  try {
    const { stdout } = await exec('git', ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
      '-c', 'credential.helper=', '-c', 'http.followRedirects=false', '-c', 'protocol.allow=never',
      ...(options.remote ? ['-c', 'protocol.https.allow=always', '-c', 'protocol.file.allow=always'] : []), ...args], {
      cwd, env: { ...gitEnv(options.auth), GIT_ALTERNATE_OBJECT_DIRECTORIES: options.objectDirectory },
      timeout: 30_000, maxBuffer: 2_000_000, windowsHide: true,
    });
    return stdout;
  } catch (error) {
    const token = options.auth?.token;
    throw new Error(safeText(error, token, token ? encodedAuth(token) : undefined));
  }
}

export async function readCheckoutIdentity(path: string): Promise<{ head: string; origin: string }> {
  const root = await realpath(path);
  if (await realpath((await git(root, ['rev-parse', '--show-toplevel'])).trim()) !== root ||
      (await git(root, ['rev-parse', '--absolute-git-dir'])).trim() !== (await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim()) {
    throw new Error('A primary Git checkout is required');
  }
  const head = CommitShaSchema.parse((await git(root, ['rev-parse', '--verify', 'HEAD'])).trim());
  const origin = (await git(root, ['config', '--local', '--no-includes', '--get', 'remote.origin.url'])).trim();
  if (/^refs\/heads\/nightops\//i.test((await git(root, ['rev-parse', '--symbolic-full-name', 'HEAD'])).trim())) {
    throw new Error('The primary checkout is on a repair branch');
  }
  return { head, origin };
}

export function repairBranchName(incidentId: string, attempt: number): string {
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error('Invalid repair attempt');
  return RepairBranchSchema.parse(`nightops/fix-${IncidentIdSchema.parse(incidentId).toLowerCase()}-a${String(attempt)}`);
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    const entry = await lstat(path);
    if (!entry.isDirectory() || entry.isSymbolicLink() || await realpath(path) !== path) throw new Error('Unsafe worktree directory');
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

async function branchHead(worktree: RepairWorktree): Promise<string> {
  const path = worktree.worktreePath;
  if (!await directoryExists(path) || await realpath((await git(path, ['rev-parse', '--show-toplevel'])).trim()) !== path ||
      (await git(path, ['symbolic-ref', 'HEAD'])).trim() !== `refs/heads/${RepairBranchSchema.parse(worktree.branchName)}`) {
    throw new Error('Worktree does not match the expected repair branch');
  }
  return CommitShaSchema.parse((await git(path, ['rev-parse', '--verify', 'HEAD'])).trim());
}

async function managedHead(repository: string, worktree: RepairWorktree): Promise<string> {
  const path = worktree.worktreePath;
  const branch = RepairBranchSchema.parse(worktree.branchName);
  const internal = join(repository, '.nightops');
  const parent = join(internal, 'worktrees');
  if (dirname(path) !== parent || basename(path).toLowerCase() !== branch.slice('nightops/fix-'.length) ||
      !await directoryExists(internal) || !await directoryExists(parent)) throw new Error('Worktree is outside the managed directory');
  const head = await branchHead(worktree);
  const common = async (cwd: string) => realpath((await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim());
  const gitDir = await realpath((await git(path, ['rev-parse', '--absolute-git-dir'])).trim());
  if (await common(path) !== await common(repository) || gitDir === await common(repository)) {
    throw new Error('Worktree does not belong to the repository');
  }
  const registered = (await git(repository, ['worktree', 'list', '--porcelain', '-z'])).split('\0\0');
  const normalize = (value: string) => value.replaceAll('\\', '/');
  if (!registered.some((entry) => {
    const [location, ...fields] = entry.split('\0');
    return location !== undefined && normalize(location) === `worktree ${normalize(path)}` && fields.includes(`branch refs/heads/${branch}`);
  })) throw new Error('Not a registered repair worktree');
  return head;
}

async function branchLocation(input: PrepareWorktreeInput) {
  const branchName = repairBranchName(input.incidentId, input.attempt);
  const baseCommitSha = CommitShaSchema.parse(input.baseCommitSha);
  const repository = await realpath(input.repositoryPath);
  const ref = `refs/heads/${branchName}`;
  const refs = await git(repository, ['for-each-ref', '--format=%(refname) %(objectname) %(symref)', ref]);
  const line = refs.split('\n').find((entry) => entry.startsWith(`${ref} `));
  const headSha = line === undefined ? null : CommitShaSchema.parse(line.slice(ref.length + 1).trimEnd());
  const parents = [join(repository, '.nightops'), join(repository, '.nightops', 'worktrees')];
  for (const path of parents) await directoryExists(path);
  const worktreePath = join(repository, '.nightops', 'worktrees', `${input.incidentId}-a${String(input.attempt)}`);
  return { repository, parents, headSha, worktree: { worktreePath, branchName, baseCommitSha } };
}

async function attach(repository: string, parents: string[], worktree: RepairWorktree, headSha: string | null): Promise<void> {
  for (const path of parents) {
    if (!await directoryExists(path)) await mkdir(path, { mode: 0o700 });
    await directoryExists(path);
  }
  const { worktreePath, branchName, baseCommitSha } = worktree;
  await git(repository, ['worktree', 'add', ...(headSha ? [worktreePath, branchName] : ['-b', branchName, worktreePath, baseCommitSha])]);
}

export async function prepareRepairWorktree(input: PrepareWorktreeInput): Promise<RepairWorktree> {
  const { repository, parents, headSha, worktree } = await branchLocation(input);
  if (headSha !== null && headSha !== worktree.baseCommitSha) throw new Error('Repair branch already contains a different commit');
  if (!await directoryExists(worktree.worktreePath)) await attach(repository, parents, worktree, headSha);
  if (await managedHead(repository, worktree) !== worktree.baseCommitSha) throw new Error('Repair branch already contains a different commit');
  return worktree;
}

const statusArgs = ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'];

export async function inspectRepairBranchState(input: PrepareWorktreeInput): Promise<RepairBranchState> {
  const { repository, parents, headSha, worktree } = await branchLocation(input);
  const { worktreePath, baseCommitSha } = worktree;
  const exists = await directoryExists(worktreePath);
  if (headSha) await git(repository, ['merge-base', '--is-ancestor', baseCommitSha, headSha]);
  if (exists && await managedHead(repository, worktree) !== headSha) throw new Error('Repair branch changed during inspection');
  if (headSha === null || headSha === baseCommitSha) {
    return { hasCommittedPatch: false, headSha, worktreePath, ...(exists ? { worktree } : {}),
      dirty: exists && Boolean(await git(worktreePath, [...statusArgs, '--ignored'])) };
  }
  // Compare committed objects, not the index or any edits left after the commit.
  const diff = await readDiff(repository, ['diff', ...diffArgs, baseCommitSha, headSha], baseCommitSha, headSha);
  if (!exists) await attach(repository, parents, worktree, headSha);
  if (await managedHead(repository, worktree) !== headSha) throw new Error('Repair branch changed during inspection');
  return { hasCommittedPatch: true, headSha, worktree, diff, dirty: Boolean(await git(worktreePath, [...statusArgs, '--ignored'])) };
}

/** Discard crash debris only in a registered managed worktree at the expected commit. */
export async function restoreRepairWorktree(worktree: RepairWorktree, expectedSha: string): Promise<void> {
  const sha = CommitShaSchema.parse(expectedSha);
  const path = worktree.worktreePath;
  const repository = dirname(dirname(dirname(path)));
  if (await managedHead(repository, worktree) !== sha) throw new Error('Repair branch changed before reset');
  await git(path, ['reset', '--hard', sha]);
  await git(path, ['clean', '-fdx']);
  if (await git(path, [...statusArgs, '--ignored'])) throw new Error('Repair worktree could not be cleaned');
}

export async function resetWorktreeToBase(worktree: RepairWorktree): Promise<void> {
  await restoreRepairWorktree(worktree, worktree.baseCommitSha);
}

const diffArgs = ['--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--ignore-submodules=none'];

export async function captureWorktreeDiff(worktree: RepairWorktree): Promise<WorktreeDiff> {
  const afterCommitSha = await branchHead(worktree);
  const path = worktree.worktreePath;
  const beforeCommitSha = CommitShaSchema.parse(worktree.baseCommitSha);
  await git(path, ['add', '--all', '--', '.']);
  return readDiff(path, ['diff', '--cached', ...diffArgs, beforeCommitSha], beforeCommitSha, afterCommitSha);
}

async function readDiff(path: string, args: string[], beforeCommitSha: string, afterCommitSha: string): Promise<WorktreeDiff> {
  const stats = await git(path, [...args, '--numstat', '-z', '--']);
  const changedFiles = stats.split('\0').filter(Boolean).map((entry) => {
    const first = entry.indexOf('\t');
    const second = entry.indexOf('\t', first + 1);
    const a = entry.slice(0, first);
    const b = entry.slice(first + 1, second);
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) throw new Error('Binary or ambiguous repair diff');
    return { path: entry.slice(second + 1), insertions: Number(a), deletions: Number(b) };
  });
  const unifiedDiff = await git(path, [...args, '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', '--']);
  return WorktreeDiffSchema.parse({ beforeCommitSha, afterCommitSha, changedFiles, unifiedDiff });
}

export async function assertCleanWorktree(worktree: RepairWorktree, expectedSha: string): Promise<void> {
  if (await branchHead(worktree) !== CommitShaSchema.parse(expectedSha) ||
      await git(worktree.worktreePath, statusArgs)) {
    throw new Error('Unexpected changes in repair worktree');
  }
}

export async function commitWorktreePatch(worktree: RepairWorktree, expected: WorktreeDiff): Promise<string> {
  const actual = await captureWorktreeDiff(worktree);
  if (actual.afterCommitSha !== worktree.baseCommitSha || actual.unifiedDiff !== expected.unifiedDiff ||
      actual.changedFiles.length === 0 || JSON.stringify(actual.changedFiles) !== JSON.stringify(expected.changedFiles)) {
    throw new Error('Worktree changed since the patch was validated');
  }
  const path = worktree.worktreePath;
  const tree = CommitShaSchema.parse((await git(path, ['write-tree'])).trim());
  const sha = CommitShaSchema.parse((await git(path, ['-c', 'user.name=NightOps', '-c', 'user.email=nightops@users.noreply.github.com',
    'commit-tree', tree, '-p', worktree.baseCommitSha, '-m', 'Apply NightOps repair'])).trim());
  const committed = await git(path, ['diff', ...diffArgs, '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', worktree.baseCommitSha, sha, '--']);
  if (committed !== expected.unifiedDiff) throw new Error('Committed tree differs from the validated patch');
  await git(path, ['update-ref', `refs/heads/${worktree.branchName}`, sha, worktree.baseCommitSha]);
  await assertCleanWorktree(worktree, sha);
  return sha;
}

export async function pushRepairBranch(worktree: RepairWorktree, sha: string, destination: string, token?: string): Promise<void> {
  const branch = RepairBranchSchema.parse(worktree.branchName);
  await assertCleanWorktree(worktree, sha);
  const remote = isAbsolute(destination) ? await realpath(destination) : httpUrl(destination);
  if (remote instanceof URL && (remote.protocol !== 'https:' || remote.search || remote.hash)) throw new Error('Git push requires a clean HTTPS URL or a local path');
  const objectDirectory = await realpath((await git(worktree.worktreePath, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'])).trim());
  const scratch = await mkdtemp(join(tmpdir(), 'nightops-push-'));
  try {
    // Use no checkout-owned Git config for the network operation (URL rewriting, credential helpers, hooks).
    await git(scratch, ['-c', 'init.templateDir=', 'init', '--bare', '.']);
    const auth = token && remote instanceof URL ? { auth: { url: remote.href, token } } : {};
    await git(scratch, ['push', '--porcelain', '--', String(remote), `${sha}:refs/heads/${branch}`],
      { remote: true, objectDirectory, ...auth });
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

export async function removeWorktree(repositoryPath: string, worktree: RepairWorktree): Promise<void> {
  const repository = await realpath(repositoryPath);
  if (!await directoryExists(worktree.worktreePath)) return;
  await managedHead(repository, worktree);
  await git(repository, ['worktree', 'remove', '--force', '--', worktree.worktreePath]);
}
