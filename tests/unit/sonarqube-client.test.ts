import { SonarQubeClient } from '@nightops/integrations';
import { expect, it, vi } from 'vitest';
const options = { organization: 'example', projectKey: 'project', timeoutMs: 50 };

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
