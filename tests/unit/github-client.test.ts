import { GitHubClient } from '@nightops/integrations';
import { expect, it, vi } from 'vitest';
const repo = 'org/repo';
const sha = 'a'.repeat(40);
const branchName = 'nightops/fix-incident-a1';
const input = { branchName, base: 'main', headSha: sha, title: 'Repair', body: 'Evidence', idempotencyKey: 'test:a1' };
const fetchUrl = (url: Parameters<typeof fetch>[0]): string => typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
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
  expect(target === undefined ? undefined : fetchUrl(target)).toMatch(/\/graphql$/);
  expect(fetch.mock.calls[2]?.[1]?.body).toContain('markPullRequestReadyForReview');
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => fetchUrl(url))).toEqual(['https://api.github.com/graphql']);
});

it('reads the GitHub Actions merge SHA without changing the draft PR contract', async () => {
  const mergeSha = 'b'.repeat(40);
  const pull = { ...raw, merge_commit_sha: mergeSha };
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(pull)).mockResolvedValueOnce(Response.json([pull]));
  const client = new GitHubClient({ allowedRepos: [repo], fetch });
  await expect(client.getPullRequestMergeSha(repo, 1)).resolves.toBe(mergeSha);
  const target = fetch.mock.calls[0]?.[0];
  expect(target === undefined ? undefined : fetchUrl(target)).toBe(`https://api.github.com/repos/${repo}/pulls/1`);
  expect(fetch.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET');
  await expect(client.findPullRequestByBranch(repo, branchName)).resolves.toEqual({
    number: 1, nodeId: 'node', url: raw.html_url, branchName, headSha: sha, draft: true, state: 'open',
  });
});

it.each([
  ['omitted', () => Response.json(raw)],
  ['null', () => Response.json({ ...raw, merge_commit_sha: null })],
  ['invalid', () => Response.json({ ...raw, merge_commit_sha: 'HEAD' })],
  ['wrong PR', () => Response.json({ ...raw, number: 2, merge_commit_sha: sha })],
  ['unavailable', () => new Response(null, { status: 503 })],
] as const)('ignores a %s merge SHA', async (_label, response) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(() => Promise.resolve(response()));
  const client = new GitHubClient({ allowedRepos: [repo], fetch });
  await expect(client.getPullRequestMergeSha(repo, 1)).resolves.toBeUndefined();
  await expect(client.getPullRequestMergeSha('other/repo', 1)).resolves.toBeUndefined();
  await expect(client.getPullRequestMergeSha(repo, 0)).resolves.toBeUndefined();
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([[401, {}, /unauthorized/], [403, { 'x-ratelimit-remaining': '0' }, /rate limit/], [429, { 'retry-after': '3' }, /retry after 3/]] as const)(
  'handles HTTP %d', async (status, headers, pattern) => {
    const client = new GitHubClient({ allowedRepos: [repo], token: 'fixture-secret', fetch: () => Promise.resolve(new Response('fixture-secret', { status, headers })) });
    await expect(client.listFailedWorkflowRuns(repo)).rejects.toThrow(pattern);
    const broken = new GitHubClient({ allowedRepos: [repo], token: 'fixture-secret', fetch: () => Promise.reject(new Error('fixture-secret')) });
    await expect(broken.listFailedWorkflowRuns(repo)).rejects.toThrow('[REDACTED]');
  });

it('reads workflow jobs and commit checks and redacts endpoint response text', async () => {
  const token = 'fixture-token-value';
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ jobs: [{ id: 7, name: 'build', status: 'completed', conclusion: 'failure',
      steps: [{ name: token, conclusion: 'failure' }] }] }))
    .mockResolvedValueOnce(Response.json({ check_runs: [{ id: 8, name: 'SonarQube', status: 'completed', conclusion: 'success',
      details_url: null, output: { summary: token, text: null } }] }));
  const client = new GitHubClient({ allowedRepos: [repo], fetch, token });
  await expect(client.getWorkflowRunJobs(repo, 2)).resolves.toEqual([{ id: 7, name: 'build', status: 'completed',
    conclusion: 'failure', steps: [{ name: '[REDACTED]', conclusion: 'failure' }] }]);
  await expect(client.listCommitCheckRuns(repo, sha)).resolves.toEqual([{ id: 8, name: 'SonarQube', status: 'completed',
    conclusion: 'success', details_url: null, output: { summary: '[REDACTED]', text: null } }]);
  expect(fetch.mock.calls.map(([url]) => fetchUrl(url))).toEqual([
    `https://api.github.com/repos/${repo}/actions/runs/2/jobs?per_page=100`,
    `https://api.github.com/repos/${repo}/commits/${sha}/check-runs?per_page=100`,
  ]);
  await expect(client.getWorkflowRunJobs(repo, 0)).rejects.toThrow();
  await expect(client.listCommitCheckRuns(repo, 'HEAD')).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('downloads job logs through redirects without forwarding credentials and drops the partially captured line', async () => {
  const token = 'fixture-token';
  const line = `first line ${token}\n`;
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://logs.example.com/redirect' } }))
    .mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: '/artifact' } }))
    .mockResolvedValueOnce(new Response(`${line}ghp_partial_credential\nend`));
  const client = new GitHubClient({ allowedRepos: [repo], fetch, token });
  await expect(client.getJobLogs(repo, 7, Buffer.byteLength(line) + 5)).resolves.toEqual({ text: 'first line [REDACTED]\n', truncated: true });
  expect(fetch.mock.calls.map(([url, init]) => [fetchUrl(url), new Headers(init?.headers).get('authorization')])).toEqual([
    [`https://api.github.com/repos/${repo}/actions/jobs/7/logs`, `Bearer ${token}`],
    ['https://logs.example.com/redirect', null], ['https://logs.example.com/artifact', null],
  ]);
});

it('keeps the byte-bounded log tail across chunks and redacts it after dropping the cut line', async () => {
  const token = 'fixture-token';
  const end = `FAIL café ${token}\n  at test.ts:12`;
  const bytes = Buffer.from(`Setting up auth\ncredential=${token}\n${end}`);
  const split = bytes.indexOf(0xc3) + 1; // Split the UTF-8 character across stream chunks.
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(bytes.subarray(0, split));
    controller.enqueue(bytes.subarray(split));
    controller.close();
  } });
  const client = new GitHubClient({ allowedRepos: [repo], token, fetch: () => Promise.resolve(new Response(body)) });
  await expect(client.getJobLogs(repo, 7, Buffer.byteLength(end) + 5, { tail: true }))
    .resolves.toEqual({ text: 'FAIL café [REDACTED]\n  at test.ts:12', truncated: true });
});

it.each([
  ['setup\nFAIL', 4, { text: 'FAIL', truncated: true }],
  ['credential=fixture-token', 8, { text: '', truncated: true }],
  ['FAIL', 4, { text: 'FAIL', truncated: false }],
] as const)('respects log line boundaries in tail mode for %j', async (log, maxBytes, expected) => {
  const client = new GitHubClient({ allowedRepos: [repo], fetch: () => Promise.resolve(new Response(log)) });
  await expect(client.getJobLogs(repo, 7, maxBytes, { tail: true })).resolves.toEqual(expected);
});

it.each(['ghp_part', 'ghp_partial_credential\nFAIL outside cap\n'])('cancels a capped log download without exposing a cut credential (%j)', async (lastChunk) => {
  const prefix = 'setup\nFirst failure\n';
  const chunks = [prefix, lastChunk];
  const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
    const chunk = chunks.shift();
    if (chunk === undefined) controller.error(new Error('Read past download cap'));
    else controller.enqueue(new TextEncoder().encode(chunk));
  });
  const cancel = vi.fn();
  const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
  const client = new GitHubClient({ allowedRepos: [repo], fetch: () => Promise.resolve(new Response(body)) });
  await expect(client.getJobLogs(repo, 7, 32, { tail: true, maxDownloadBytes: Buffer.byteLength(`${prefix}ghp_part`) }))
    .resolves.toEqual({ text: prefix, truncated: true });
  expect(pull).toHaveBeenCalledTimes(2);
  expect(cancel).toHaveBeenCalledOnce();
});

it('refuses an insecure job-log redirect and does not call the destination', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null,
    { status: 302, headers: { location: 'http://logs.example.com/artifact' } }));
  const client = new GitHubClient({ allowedRepos: [repo], fetch });
  await expect(client.getJobLogs(repo, 7)).rejects.toThrow('Insecure GitHub job-log redirect');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('adopts the draft found via the body marker when the head-filtered lookup misses', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json([{ ...raw, body: `Evidence\n\n<!-- nightops-idempotency-key: ${input.idempotencyKey} -->` }]));
  const client = new GitHubClient({ allowedRepos: [repo], fetch });
  await expect(client.createOrReuseDraftPullRequest(repo, input)).resolves.toMatchObject({ number: 1, draft: true, branchName });
  expect(fetch.mock.calls.map(([url, init]) => [new URL(fetchUrl(url)).searchParams.get('base'), init?.method])).toEqual([
    [null, undefined], ['main', undefined],
  ]);
});
