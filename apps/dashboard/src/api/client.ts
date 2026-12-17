import type { AgentsView, ApprovalStatus, Connection, ControlAction, IncidentDetails, MorningReportView, Overview, RecoveryView } from './types.js';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isOverview(value: unknown): value is Overview {
  return record(value) && typeof value.hasData === 'boolean' && record(value.control) && typeof value.control.state === 'string' &&
    (value.shift === null || record(value.shift) && typeof value.shift.runId === 'string') && record(value.kpis) &&
    Array.isArray(value.recentEvents) && Array.isArray(value.stageDistribution) && Array.isArray(value.agentTopology);
}
const isAgents = (value: unknown): value is AgentsView => record(value) && Array.isArray(value.agents) && Array.isArray(value.handoffs);
const isIncidents = (value: unknown): value is { incidents: IncidentDetails[] } => record(value) && Array.isArray(value.incidents);
const isRecovery = (value: unknown): value is RecoveryView => record(value) && record(value.summary) && Array.isArray(value.recoveries) &&
  Array.isArray(value.checkpoints) && Array.isArray(value.journal);
const isReport = (value: unknown): value is MorningReportView => record(value) && typeof value.hasReport === 'boolean' &&
  (value.report === null || record(value.report) && Array.isArray(value.report.fixedIncidents));

async function get<T>(path: string, guard: (value: unknown) => value is T, signal: AbortSignal): Promise<T> {
  const response = await globalThis.fetch(`/api/${path}`, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Could not load NightOps data. Try refreshing.');
  const value: unknown = await response.json();
  if (!guard(value)) throw new Error('Unexpected NightOps response.');
  return value;
}
async function post(path: string, data: object): Promise<void> {
  const response = await globalThis.fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  if (!response.ok) throw new Error(response.status === 409 ? 'Wait for a persisted Evidence Passport before reviewing this incident.' : 'Could not save the change. Try again.');
}

export const api = {
  overview: (signal: AbortSignal) => get('overview', isOverview, signal),
  agents: (signal: AbortSignal) => get('agents', isAgents, signal),
  incidents: (signal: AbortSignal) => get('incidents', isIncidents, signal),
  recovery: (signal: AbortSignal) => get('recovery', isRecovery, signal),
  report: (signal: AbortSignal) => get('morning-report', isReport, signal),
  control: (action: ControlAction) => post('control', { action }),
  approval: (id: string, status: ApprovalStatus, note: string) => post(`incidents/${encodeURIComponent(id)}/approval`, { status, ...(note ? { note } : {}) }),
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
        const value: unknown = JSON.parse(event.data);
        if (!isOverview(value)) { status('offline'); return; }
        delay = 1000;
        snapshot(value);
        status('live');
      } catch { status('offline'); }
    });
    stream.addEventListener('unavailable', () => { status('offline'); });
    stream.onerror = () => {
      stream.close();
      status('reconnecting');
      retry = globalThis.setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30_000);
    };
  }
  connect();
  return () => { source?.close(); globalThis.clearTimeout(retry); };
}
