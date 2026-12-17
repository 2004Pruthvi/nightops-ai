import { SonarQubeClient } from '@nightops/integrations';
import { expect, it, vi } from 'vitest';
const options = { organization: 'example', projectKey: 'project', timeoutMs: 50 };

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
