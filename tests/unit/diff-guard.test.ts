import { validatePatchDiff } from '@nightops/integrations';
import { expect, it } from 'vitest';

const sha = 'a'.repeat(40);
function diff(path: string, lines: string) {
  return { beforeCommitSha: sha, afterCommitSha: sha, changedFiles: [{ path, insertions: 1, deletions: 1 }],
    unifiedDiff: `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n${lines}` };
}

it.each(['.github/workflows/ci.yml', '.env.dev', 'sonar-project.properties', 'x/private.key', 'terraform/main.tf'])('rejects protected %s', (path) => {
  expect(validatePatchDiff(diff(path, '-a\n+b'), { allowedFiles: [path] }).ok).toBe(false);
});
it.each(['+// NOSONAR', '+// eslint-disable', '+// @ts-ignore', '+// @ts-expect-error', '+test.skip()', '+test.only()', '-expect(value).toBe(1)'])('rejects cheating: %s', (line) => {
  expect(validatePatchDiff(diff('src.ts', line), { allowedFiles: ['src.ts'] }).ok).toBe(false);
});
it('checks scope and budgets independently', () => {
  const patch = diff('src.ts', '-a\n+b');
  expect(validatePatchDiff(patch, { allowedFiles: ['src.ts'] }).ok).toBe(true);
  expect(validatePatchDiff(patch, { allowedFiles: ['other.ts'], maxChangedFiles: 0, maxDiffLines: 1 }).violations).toHaveLength(3);
});
