import { GitHubClient } from '@nightops/integrations';
import { expect, it, vi } from 'vitest';
const repo = 'org/repo';
const sha = 'a'.repeat(40);
const branchName = 'nightops/fix-incident-a1';
const input = { branchName, base: 'main', headSha: sha, title: 'Repair', body: 'Evidence', idempotencyKey: 'test:a1' };
const raw = { number: 1, node_id: 'node', html_url: 'https://example.com/pr/1', draft: true, state: 'open',
  head: { ref: branchName, sha }, base: { ref: 'main' } };

it('rejects repositories and unsafe branches before fetch', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const client = new GitHubClient({ allowedRepos: [repo], fetch });
  await expect(client.listFailedWorkflowRuns('other/repo')).rejects.toThrow(/allowlisted/);
  for (const branch of ['main', 'master', 'arbitrary']) {
    await expect(client.createOrReuseDraftPullRequest(repo, { ...input, branchName: branch })).rejects.toThrow(/repair branch/);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('reuses a draft and only uses GraphQL to mark it Ready', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json([raw])).mockResolvedValueOnce(Response.json(raw))
    .mockResolvedValueOnce(Response.json({ data: { markPullRequestReadyForReview: { pullRequest: { id: 'node', isDraft: false, headRefOid: sha } } } }));
  const client = new GitHubClient({ allowedRepos: [repo], fetch });
  const draft = await client.createOrReuseDraftPullRequest(repo, input);
  expect(draft.draft).toBe(true);
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  await expect(client.markPullRequestReadyForReview(repo, draft)).resolves.toMatchObject({ draft: false });
  const target = fetch.mock.calls[2]?.[0];
  expect(typeof target === 'string' ? target : target instanceof URL ? target.href : target?.url).toMatch(/\/graphql$/);
  expect(fetch.mock.calls[2]?.[1]?.body).toContain('markPullRequestReadyForReview');
  expect(Object.getOwnPropertyNames(GitHubClient.prototype).some((name) => name.toLowerCase().includes('merge'))).toBe(false);
});

it.each([[401, {}, /unauthorized/], [403, { 'x-ratelimit-remaining': '0' }, /rate limit/], [429, { 'retry-after': '3' }, /retry after 3/]] as const)(
  'handles HTTP %d', async (status, headers, pattern) => {
    const client = new GitHubClient({ allowedRepos: [repo], token: 'fixture-secret', fetch: () => Promise.resolve(new Response('fixture-secret', { status, headers })) });
    await expect(client.listFailedWorkflowRuns(repo)).rejects.toThrow(pattern);
    const broken = new GitHubClient({ allowedRepos: [repo], token: 'fixture-secret', fetch: () => Promise.reject(new Error('fixture-secret')) });
    await expect(broken.listFailedWorkflowRuns(repo)).rejects.toThrow('[REDACTED]');
  });
