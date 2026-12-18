import { isAgents, isApproval, isControl, isDemo, isIncidents, isIntegrations, isOverview, isRecovery, isReplayBundle,
  isReplayRuns, isReport } from './guards.js';
import type { ApprovalStatus, Connection, ControlAction, DemoScenario, Overview } from './types.js';

async function decode<T>(response: Response, guard: (value: unknown) => value is T): Promise<T> {
  const value: unknown = await response.json();
  if (!guard(value)) throw new Error('Unexpected NightOps response.');
  return value;
}

async function get<T>(path: string, guard: (value: unknown) => value is T, signal: AbortSignal): Promise<T> {
  const response = await globalThis.fetch(`/api/${path}`, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Could not load NightOps data. Try refreshing.');
  return decode(response, guard);
}
async function post<T>(path: string, data: object, guard: (value: unknown) => value is T): Promise<T> {
  const response = await globalThis.fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  if (!response.ok) throw new Error(response.status === 409 ? 'Wait for a persisted Evidence Passport before reviewing this incident.' : 'Could not save the change. Try again.');
  return decode(response, guard);
}
const approval = (prefix: string, id: string, status: ApprovalStatus, note: string) =>
  post(`${prefix}incidents/${encodeURIComponent(id)}/approval`, { status, ...(note ? { note } : {}) }, isApproval);

export const api = {
  overview: (signal: AbortSignal) => get('overview', isOverview, signal),
  agents: (signal: AbortSignal) => get('agents', isAgents, signal),
  incidents: (signal: AbortSignal) => get('incidents', isIncidents, signal),
  recovery: (signal: AbortSignal) => get('recovery', isRecovery, signal),
  report: (signal: AbortSignal) => get('morning-report', isReport, signal),
  integrations: (signal: AbortSignal) => get('integrations?probe=1', isIntegrations, signal),
  getControl: (signal: AbortSignal) => get('control', isControl, signal),
  control: (action: ControlAction) => post('control', { action }, isControl),
  approval: (id: string, status: ApprovalStatus, note: string) => approval('', id, status, note),
  replayRuns: (signal: AbortSignal) => get('replay/runs', isReplayRuns, signal),
  replayRun: (runId: string, signal: AbortSignal) => get(`replay/runs/${encodeURIComponent(runId)}`, isReplayBundle, signal),
  demoState: (signal: AbortSignal) => get('demo/state', isDemo, signal),
  demoScenario: (scenario: DemoScenario) => post('demo/scenario', { scenario }, isDemo),
  demoReset: () => post('demo/reset', {}, isDemo),
  demoControl: (action: ControlAction) => post('demo/control', { action }, isControl),
  demoApproval: (id: string, status: ApprovalStatus, note: string) => approval('demo/', id, status, note),
  async logs(runId: string): Promise<Blob> {
    const response = await globalThis.fetch(`/api/logs/export?${new URLSearchParams({ runId }).toString()}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('Sanitized logs are unavailable for this shift.');
    return response.blob();
  },
};

export function isSafeHttpsUrl(url: string | null | undefined): url is string {
  if (!url || !/^https:\/\//i.test(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch { return false; }
}

export function subscribe(snapshot: (value: Overview) => void, status: (state: Connection) => void): () => void {
  if (typeof globalThis.EventSource !== 'function') { status('offline'); return () => undefined; }
  let source: EventSource | undefined;
  let retry: ReturnType<typeof globalThis.setTimeout> | undefined;
  let delay = 1000;
  function connect() {
    const stream = new globalThis.EventSource('/api/stream');
    source = stream;
    stream.addEventListener('snapshot', (event: MessageEvent<string>) => {
      try {
        if (source !== stream) return;
        const value: unknown = JSON.parse(event.data);
        if (!isOverview(value)) { status('offline'); return; }
        delay = 1000;
        snapshot(value);
        status('live');
      } catch { status('offline'); }
    });
    stream.addEventListener('unavailable', () => { if (source === stream) status('offline'); });
    stream.onerror = () => {
      if (source !== stream) return;
      source = undefined;
      stream.close();
      status('reconnecting');
      retry = globalThis.setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30_000);
    };
  }
  connect();
  return () => { source?.close(); source = undefined; globalThis.clearTimeout(retry); };
}
