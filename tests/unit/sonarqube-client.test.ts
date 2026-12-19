import { SonarQubeClient } from '@nightops/integrations';
import { expect, it, vi } from 'vitest';
const options = { organization: 'example', projectKey: 'project', timeoutMs: 50 };
const fetchUrl = (url: Parameters<typeof fetch>[0] | undefined) => typeof url === 'string' ? url : url instanceof URL ? url.href : url?.url;

// Keep the poll delay on the same fake clock as the request abort timer.
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }),
}));

it.each(['OK', 'ERROR', 'WARN', 'NONE', 'PENDING', 'UNKNOWN'])('maps %s without a default branch fallback', async (status) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ projectStatus: { status } }));
  const client = new SonarQubeClient({ ...options, fetch });
  await expect(client.getQualityGateStatus()).rejects.toThrow(/selector/);
  expect(fetch).not.toHaveBeenCalled();
  await expect(client.getQualityGateStatus({ pullRequest: 1 })).resolves.toMatchObject({
    status: status === 'NONE' ? 'PENDING' : ['UNKNOWN', 'WARN'].includes(status) ? 'UNAVAILABLE' : status,
  });
  const target = fetch.mock.calls[0]?.[0];
  expect(typeof target === 'string' ? target : target instanceof URL ? target.href : target?.url).toContain('pullRequest=1');
});

it.each([401, 403, 404, 503])('fails closed on HTTP %d', async (status) => {
  const client = new SonarQubeClient({ ...options, fetch: () => Promise.resolve(new Response(null, { status })) });
  await expect(client.getQualityGateStatus({ analysisId: 'analysis' })).resolves.toMatchObject({ status: 'UNAVAILABLE' });
});

const head = 'a'.repeat(40);
const merge = 'b'.repeat(40);
const ce = { id: 'ce-1', status: 'SUCCESS', analysisId: 'analysis-1' };
const pollOptions = { timeoutMs: 500, intervalMs: 500 };
const ceResponse = (revision?: string) => Response.json({ queue: [], current: { ...ce, revision } });
const gateResponse = () => Response.json({ projectStatus: { status: 'OK' } });

it('strips SonarCloud condition metadata from branch and polled PR gates', async () => {
  const coverage = { metricKey: 'new_coverage', status: 'OK', actualValue: '100.0', errorThreshold: '80' };
  const duplication = { metricKey: 'new_duplicated_lines_density', status: 'OK' };
  const response = () => Response.json({ projectStatus: { status: 'OK', conditions: [
    { ...coverage, comparator: 'LT', periodIndex: 1 },
    { ...duplication, comparator: 'GT', periodIndex: 1 },
  ] } });
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(response())
    .mockResolvedValueOnce(ceResponse(head)).mockResolvedValueOnce(response());
  const client = new SonarQubeClient({ ...options, fetch });
  const expected = { status: 'OK', notes: 'SonarQube Quality Gate: OK', conditions: [coverage, duplication] };

  await expect(client.getQualityGateStatus({ branch: 'main' })).resolves.toStrictEqual(expected);
  await expect(client.pollPullRequestGate(1, head, pollOptions)).resolves.toStrictEqual({
    ...expected, analysisId: ce.analysisId, ceTaskId: ce.id, gateUrl: 'https://sonarcloud.io/dashboard?id=project&pullRequest=1',
  });
});

it.each([head, merge])('verifies a SonarCloud analysis with no CE revision (%s)', async (revision) => {
  const acceptableRevisions = vi.fn(() => Promise.resolve([merge]));
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(ceResponse())
    .mockResolvedValueOnce(Response.json({ analyses: [{ key: 'other', revision: head }, { key: ce.analysisId, revision }] }))
    .mockResolvedValueOnce(gateResponse());
  const client = new SonarQubeClient({ ...options, projectKey: 'org/project', fetch });
  await expect(client.pollPullRequestGate(7, head, { ...pollOptions, acceptableRevisions })).resolves.toMatchObject({
    status: 'OK', analysisId: ce.analysisId, ceTaskId: ce.id, gateUrl: 'https://sonarcloud.io/dashboard?id=org%2Fproject&pullRequest=7',
  });
  expect(fetch.mock.calls.map(([url]) => fetchUrl(url))).toEqual([
    'https://sonarcloud.io/api/ce/component?organization=example&component=org%2Fproject&pullRequest=7',
    'https://sonarcloud.io/api/project_analyses/search?organization=example&project=org%2Fproject&pullRequest=7&ps=5',
    'https://sonarcloud.io/api/qualitygates/project_status?organization=example&analysisId=analysis-1',
  ]);
  expect(acceptableRevisions).toHaveBeenCalledTimes(revision === head ? 0 : 1);
});

it.each([head, merge])('uses an explicit CE revision without lookup requests (%s)', async (revision) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(ceResponse(revision)).mockResolvedValueOnce(gateResponse());
  const client = new SonarQubeClient({ ...options, fetch });
  const extraLookup = vi.fn(() => Promise.resolve([merge]));
  await expect(client.pollPullRequestGate(7, head, {
    ...pollOptions, acceptableRevisions: revision === head ? extraLookup : [merge],
  })).resolves.toMatchObject({ status: 'OK', analysisId: ce.analysisId });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(extraLookup).not.toHaveBeenCalled();
});

it.each([
  ['unrelated revision', [{ key: ce.analysisId, revision: merge }]],
  ['missing analysis ID', [{ key: 'other', revision: head }]],
  ['invalid revision', [{ key: ce.analysisId, revision: 'HEAD' }]],
  ['older analysis with no revision', [{ key: 'newer', revision: head }, { key: ce.analysisId }]],
] as const)('stays pending when SonarCloud returns %s', async (_label, analyses) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(ceResponse())
    .mockResolvedValueOnce(Response.json({ analyses }));
  const client = new SonarQubeClient({ ...options, fetch });
  const report = await client.pollPullRequestGate(7, head, pollOptions);
  expect(report.status).toBe('PENDING');
  expect(report.gateUrl).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([7, 8])('uses the PR commit only for the latest analysis of PR %d', async (number) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(ceResponse())
    .mockResolvedValueOnce(Response.json({ analyses: [{ key: ce.analysisId }] }))
    .mockResolvedValueOnce(Response.json({ pullRequests: [{ key: String(number), commit: { sha: head } }] }))
    .mockResolvedValueOnce(gateResponse());
  const client = new SonarQubeClient({ ...options, fetch });
  await expect(client.pollPullRequestGate(7, head, pollOptions)).resolves.toMatchObject({ status: number === 7 ? 'OK' : 'PENDING' });
  expect(fetchUrl(fetch.mock.calls[2]?.[0])).toBe('https://sonarcloud.io/api/project_pull_requests/list?organization=example&project=project');
  expect(fetch).toHaveBeenCalledTimes(number === 7 ? 4 : 3);
});

it.each([
  { name: 'minute-truncated PR timestamp', analysisDate: '2026-12-19T06:52:00+0000', status: 'OK' },
  { name: 'stale PR timestamp', analysisDate: '2026-12-19T06:49:00+0000', status: 'PENDING' },
  { name: 'PR timestamp exactly three minutes earlier', analysisDate: '2026-12-19T06:49:35+0000', status: 'OK' },
  { name: 'PR timestamp over three minutes later', analysisDate: '2026-12-19T06:56:00+0000', status: 'PENDING' },
] as const)('verifies a SonarCloud PR when analysis search returns only main: $name', async ({ analysisDate, status }) => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ queue: [], current: {
      ...ce, pullRequest: '7', submittedAt: '2026-12-19T06:49:00+0000', executedAt: '2026-12-19T06:52:35+0000',
    } }))
    .mockResolvedValueOnce(Response.json({ analyses: [{ key: 'main-analysis', revision: head }] }))
    .mockResolvedValueOnce(Response.json({ pullRequests: [{ key: '7', analysisDate, commit: { sha: head } }] }))
    .mockResolvedValueOnce(gateResponse());
  const client = new SonarQubeClient({ ...options, fetch });
  const report = await client.pollPullRequestGate(7, head, pollOptions);
  expect(fetchUrl(fetch.mock.calls[2]?.[0])).toBe('https://sonarcloud.io/api/project_pull_requests/list?organization=example&project=project');
  expect(report.status).toBe(status);
  if (status === 'OK') {
    expect(report).toMatchObject({ analysisId: ce.analysisId, gateUrl: 'https://sonarcloud.io/dashboard?id=project&pullRequest=7' });
    expect(fetchUrl(fetch.mock.calls[3]?.[0])).toBe('https://sonarcloud.io/api/qualitygates/project_status?organization=example&analysisId=analysis-1');
    expect(fetch).toHaveBeenCalledTimes(4);
  } else {
    expect(report.gateUrl).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(3);
  }
});

it.each(['analyses', 'PR list', 'merge SHA'] as const)('stays pending when the %s lookup exhausts the budget', async (lookup) => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  try {
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => undefined))
      .mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => { setTimeout(resolve, 20); });
        return ceResponse();
      });
    if (lookup !== 'analyses') {
      const analyses = [{ key: ce.analysisId, ...(lookup === 'merge SHA' ? { revision: merge } : {}) }];
      fetch.mockResolvedValueOnce(Response.json({ analyses }));
    }
    const acceptableRevisions = vi.fn<() => Promise<readonly string[]>>(() => new Promise(() => undefined));
    const client = new SonarQubeClient({ ...options, timeoutMs: 200, fetch });
    const report = client.pollPullRequestGate(7, head, { timeoutMs: 100, intervalMs: 10, acceptableRevisions });
    await vi.advanceTimersByTimeAsync(100);
    await expect(report).resolves.toMatchObject({ status: 'PENDING' });
    expect(fetch).toHaveBeenCalledTimes(lookup === 'PR list' ? 3 : 2);
    expect(fetch.mock.lastCall?.[1]?.signal?.aborted).toBe(lookup !== 'merge SHA');
    expect(acceptableRevisions).toHaveBeenCalledTimes(lookup === 'merge SHA' ? 1 : 0);
  } finally {
    vi.useRealTimers();
  }
});

it('polls the Compute Engine and fails closed on timeout', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ task: { id: 'id', status: 'PENDING' } }))
    .mockResolvedValueOnce(Response.json({ task: { id: 'id', status: 'SUCCESS', analysisId: 'analysis' } }));
  await expect(new SonarQubeClient({ ...options, fetch }).pollCeTaskUntilComplete('id', { intervalMs: 1, timeoutMs: 500 }))
    .resolves.toMatchObject({ status: 'OK', analysisId: 'analysis' });
  const hung = new SonarQubeClient({ ...options, timeoutMs: 5, fetch: () => new Promise(() => undefined) });
  await expect(hung.getQualityGateStatus({ pullRequest: 1 })).resolves.toMatchObject({ status: 'UNAVAILABLE', notes: 'Request timed out' });
});

it.each([
  { name: 'preserves pending at the polling deadline', sawPending: true, requestMs: 200, intervalMs: 10, calls: 2, status: 'PENDING' },
  { name: 'does not retry with less than 25ms left', sawPending: true, requestMs: 200, intervalMs: 80, calls: 1, status: 'PENDING' },
  { name: 'reports a first-request timeout at the polling deadline', sawPending: false, requestMs: 200, intervalMs: 10, calls: 1, status: 'UNAVAILABLE' },
  { name: 'reports a follow-up request timeout before the polling deadline', sawPending: true, requestMs: 40, intervalMs: 10, calls: 2, status: 'UNAVAILABLE' },
] as const)('$name', async ({ sawPending, requestMs, intervalMs, calls, status }) => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  try {
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => undefined));
    if (sawPending) fetch.mockResolvedValueOnce(Response.json({ task: { id: 'pending-id', status: 'PENDING' } }));
    const result = new SonarQubeClient({ ...options, timeoutMs: requestMs, fetch })
      .pollCeTaskUntilComplete('pending-id', { timeoutMs: 100, intervalMs });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).toHaveBeenCalledTimes(calls);
    if (status === 'PENDING') {
      await expect(result).resolves.toEqual({ status, ceTaskId: 'pending-id', notes: 'Compute Engine analysis is pending; polling deadline reached' });
    } else {
      await expect(result).resolves.toEqual({ status, notes: 'Request timed out' });
    }
    if (calls === 2 || !sawPending) expect(fetch.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
