import { isAbsolute, win32 } from 'node:path';
import { redactSecrets, type WorktreeDiff } from '@nightops/shared';

const protectedPart = /^(?:\.github|\.git|\.nightops|\.env.*|\.gitattributes|\.gitmodules|\.npmrc|\.ssh|\.netrc|node_modules|sonar-project\.properties|package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|Dockerfile.*|(?:docker-)?compose(?:[.-].*)?|terraform|k8s|kubernetes|helm|tsconfig(?:[.-].*)?|(?:eslint|vitest|jest|playwright|babel|vite|webpack|biome|tsup|rollup)\.config\..*|\.eslintrc.*)$/i;
const protectedSuffix = /\.(?:pem|key|tf|tfvars|tfstate)$/i;
const k8sManifest = /^(?:apiVersion|kind):[ \t]*\S/m;
const suppression = /NOSONAR|eslint-disable|@ts-ignore|@ts-expect-error|\.\s*(?:skip|only|todo)\s*\(|passWithNoTests|--(?:no-verify|no-test)\b/i;
const checkRemoval = /\b(?:expect|assert|assertEquals|assertEqual|invariant|test|it|describe|suite|testCase)\s*(?:\.|\()|\.to(?:Equal|Throw|Be)|process\.exit\s*\(/;
const nonRegularMode = /^(?:(?:old|new) mode |(?:new|deleted) file mode (?!100(?:644|755)$)|GIT binary patch|Binary files )/;

export function isProtectedRepairPath(path: string): boolean {
  if (isAbsolute(path) || win32.isAbsolute(path) || path.includes('\\') || path.includes(':')) return true;
  for (let index = 0; index < path.length; index++) if (path.charCodeAt(index) < 32) return true;
  return path.split('/').some((part) => !part || part.endsWith('.') || part.endsWith(' ') ||
    protectedPart.test(part) || protectedSuffix.test(part) || /secret|credential/i.test(part));
}

interface DiffGuardOptions { allowedFiles: readonly string[]; maxChangedFiles?: number; maxDiffLines?: number }

function patchViolations(diff: string): string[] {
  const violations = new Set<string>();
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) inHunk = false;
    if (line.startsWith('@@ ')) inHunk = true;
    if (!inHunk && nonRegularMode.test(line)) violations.add('Binary, symlink, submodule, or file mode change');
    if (inHunk && line.startsWith('+') && suppression.test(line.slice(1))) violations.add('Added a forbidden suppression or test modifier');
    if (inHunk && line.startsWith('-') && checkRemoval.test(line.slice(1))) violations.add('Removed or changed a test assertion or check');
  }
  return [...violations];
}

export function validatePatchDiff(diff: WorktreeDiff, options: DiffGuardOptions): { ok: boolean; violations: string[] } {
  const violations = patchViolations(diff.unifiedDiff);
  const allowed = new Set(options.allowedFiles);
  const lines = diff.changedFiles.reduce((sum, file) => sum + file.insertions + file.deletions, 0);
  if (diff.changedFiles.length === 0 || lines === 0) violations.push('Patch is empty or has no text changes');
  if (diff.changedFiles.length > (options.maxChangedFiles ?? 5)) violations.push('Exceeded maximum changed files');
  if (lines > (options.maxDiffLines ?? 250)) violations.push('Exceeded maximum diff lines');
  if (diff.changedFiles.some(({ path }) => /\.ya?ml$/i.test(path)) && k8sManifest.test(diff.unifiedDiff.split('\n')
    .filter((line) => ['+', '-', ' '].includes(line[0] ?? '')).map((line) => line.slice(1)).join('\n'))) violations.push('Protected Kubernetes manifest');
  for (const { path } of diff.changedFiles) {
    if (isProtectedRepairPath(path)) violations.push(`Protected path: ${redactSecrets(path)}`);
    else if (!allowed.has(path)) violations.push(`File outside investigation scope: ${redactSecrets(path)}`);
  }
  if (redactSecrets(diff.unifiedDiff) !== diff.unifiedDiff) violations.push('Patch contains credential material');
  return { ok: violations.length === 0, violations };
}
