// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dashboard } from '../../apps/dashboard/src/index.js';
import { api, isSafeHttpsUrl, subscribe } from '../../apps/dashboard/src/api/client.js';
import type { Connection, Overview } from '../../apps/dashboard/src/api/types.js';
import { dashboardFixture } from './dashboard-fixture.js';

// jsdom has no browser layout; exercise what the overview gives the chart, not SVG geometry.
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <>{children}</>,
  BarChart: ({ data, children }: { data: Overview['stageDistribution']; children: ReactNode }) =>
    <div data-testid="stage-chart" data-stages={data.map(({ stage }) => stage).join(',')}>{children}</div>,
  Bar: () => null, CartesianGrid: () => null, Tooltip: () => null, XAxis: () => null, YAxis: () => null,
}));

class MockStream extends EventTarget {
  static streams: MockStream[] = [];
  readonly close = vi.fn();
  onerror?: () => void;
  constructor(readonly url: string) { super(); MockStream.streams.push(this); }
  snapshot(value: unknown) { this.dispatchEvent(new MessageEvent('snapshot', { data: JSON.stringify(value) })); }
  fail() { this.onerror?.(); }
}

const fixture = dashboardFixture();
let responses: Map<string, unknown>;
let root: Root | undefined;
const network = vi.fn<typeof globalThis.fetch>();
const json = (value: unknown) => Response.json(value);
const stream = () => MockStream.streams.at(-1) ?? missing('EventSource');
function missing(name: string): never { throw new Error(`Missing ${name}`); }
function select(selector: string): HTMLElement {
  const element = document.querySelector(selector);
  return element instanceof HTMLElement ? element : missing(selector);
}
function textMatch<K extends keyof HTMLElementTagNameMap>(tag: K, text: string): HTMLElementTagNameMap[K] {
  return [...document.querySelectorAll(tag)].find((entry) => entry.textContent.trim().includes(text)) ?? missing(`${tag} text ${text}`);
}
const body = () => document.body.textContent;
async function update(callback: () => void) {
  await act(async () => { callback(); await Promise.resolve(); });
}
const click = (element: HTMLElement) => update(() => { element.click(); });
const button = (label: string) => textMatch('button', label);
const nav = (path: string) => select(`nav a[href="${path}"]`);
const tab = (index: number) => select(`[role="tab"]:nth-child(${String(index + 1)})`);
const key = (element: HTMLElement, value: string) => update(() => {
  element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
});
async function edit(element: HTMLElement, value: string) {
  if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)) {
    throw new TypeError(`Cannot edit a ${element.tagName} element`);
  }
  await update(() => {
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype
      : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

async function mount(path = '/') {
  globalThis.history.replaceState(null, '', path);
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  const newRoot = createRoot(container);
  root = newRoot;
  await update(() => { newRoot.render(<Dashboard />); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('EventSource', MockStream);
  vi.stubGlobal('fetch', network);
  MockStream.streams = [];
  responses = new Map<string, unknown>([
    ['/api/overview', fixture.overview], ['/api/agents', fixture.agents], ['/api/incidents', fixture.incidents],
    ['/api/recovery', fixture.recovery], ['/api/morning-report', fixture.report],
  ]);
  network.mockReset().mockImplementation((request) => Promise.resolve(
    typeof request === 'string' && responses.has(request) ? json(responses.get(request)) : new Response(null, { status: 404 }),
  ));
});
afterEach(async () => {
  const mounted = root;
  root = undefined;
  if (mounted) await update(() => { mounted.unmount(); });
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('dashboard API client', () => {
  it('reads all dashboard resources and passes the cancellation signal', async () => {
    const signal = new AbortController().signal;
    for (const [load, route, data] of [
      [api.overview, 'overview', fixture.overview], [api.agents, 'agents', fixture.agents],
      [api.incidents, 'incidents', fixture.incidents], [api.recovery, 'recovery', fixture.recovery], [api.report, 'morning-report', fixture.report],
    ] as const) {
      expect(await load(signal)).toEqual(data);
      expect(network).toHaveBeenLastCalledWith(`/api/${route}`, { signal, cache: 'no-store' });
    }
  });

  it('rejects malformed DTOs, surfaces HTTP 500 and 409, and encodes approval paths', async () => {
    const signal = new AbortController().signal;
    for (const load of [api.overview, api.agents, api.incidents, api.recovery, api.report]) {
      network.mockResolvedValueOnce(json({}));
      await expect(load(signal)).rejects.toThrow('Unexpected NightOps response');
    }
    network.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await expect(api.overview(signal)).rejects.toThrow('Could not load NightOps data');
    network.mockResolvedValueOnce(new Response(null, { status: 409 }));
    await expect(api.approval('INC/1', 'CHANGES_REQUESTED', '')).rejects.toThrow('Wait for a persisted Evidence Passport');
    expect(network).toHaveBeenLastCalledWith('/api/incidents/INC%2F1/approval', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"status":"CHANGES_REQUESTED"}',
    });
  });

  it('accepts only well-formed HTTPS links without embedded credentials', () => {
    expect(isSafeHttpsUrl('https://example.test/pr/42')).toBe(true);
    for (const url of [null, undefined, '', 'http://example.test', 'javascript:alert(1)', 'https://user:pass@example.test', 'https://[bad']) {
      expect(isSafeHttpsUrl(url)).toBe(false);
    }
  });

  it('transitions through live, unavailable, reconnecting and offline and clears the retry on unsubscribe', () => {
    vi.useFakeTimers();
    const snapshots = vi.fn<(value: Overview) => void>();
    const states = vi.fn<(status: Connection) => void>();
    const unsubscribe = subscribe(snapshots, states);
    const first = stream();
    expect(first.url).toBe('/api/stream');
    first.snapshot(fixture.overview);
    expect(snapshots).toHaveBeenCalledWith(fixture.overview);
    expect(states).toHaveBeenLastCalledWith('live');
    first.dispatchEvent(new Event('unavailable'));
    expect(states).toHaveBeenLastCalledWith('offline');
    first.fail();
    expect(first.close).toHaveBeenCalledOnce();
    expect(states).toHaveBeenLastCalledWith('reconnecting');
    vi.advanceTimersByTime(999);
    expect(stream()).toBe(first);
    vi.advanceTimersByTime(1);
    const second = stream();
    expect(second).not.toBe(first);
    second.dispatchEvent(new MessageEvent('snapshot', { data: 'invalid JSON' }));
    second.snapshot({ hasData: true });
    expect(states.mock.calls.slice(-2)).toEqual([['offline'], ['offline']]);
    second.snapshot(fixture.overview);
    expect(states).toHaveBeenLastCalledWith('live');
    second.fail();
    unsubscribe();
    vi.advanceTimersByTime(10_000);
    expect(MockStream.streams).toHaveLength(2);
    vi.stubGlobal('EventSource', undefined);
    subscribe(snapshots, states)();
    expect(states).toHaveBeenLastCalledWith('offline');
  });
});

describe('dashboard views', () => {
  it('updates the clock, selects a pipeline agent, and pauses and resumes scrolling on live updates', async () => {
    vi.useFakeTimers();
    const snapshot = structuredClone(fixture.overview);
    const shift = snapshot.shift ?? missing('demo shift');
    vi.setSystemTime(new Date(shift.startedAtUtc));
    shift.status = 'RUNNING';
    shift.endedAtUtc = null;
    responses.set('/api/overview', snapshot);
    await mount();
    expect(select('h1').textContent).toBe('Operations Overview');
    expect(body()).toContain('DEMO MODE');
    const clock = select('[aria-label="Shift elapsed time"]');
    expect(clock.textContent).toBe('0 ms');
    await update(() => { vi.advanceTimersByTime(2200); });
    expect(clock.textContent).toBe('00:00:02');
    expect(select('[data-testid="stage-chart"]').dataset.stages).toBe('PR_READY,ESCALATED');
    await click(button('Sentinel'));
    expect(button('Sentinel').getAttribute('aria-pressed')).toBe('true');
    expect(body()).toContain('Detect failures and collect evidence.');
    const log = select('ul[aria-label="Recorded events"]');
    expect(log.getAttribute('aria-live')).toBe('off');
    expect(log.hasAttribute('tabindex')).toBe(false);
    expect(select('main#main-content').tabIndex).toBe(-1);
    Object.defineProperty(log, 'scrollHeight', { value: 280 });
    await click(button('Pause auto-scroll'));
    expect(button('Pause auto-scroll').getAttribute('aria-pressed')).toBe('true');
    snapshot.recentEvents.push({ runId: shift.runId, timestamp: shift.startedAtUtc, kind: 'fixture.error', error: 'Recorded fixture warning' });
    await update(() => { stream().snapshot(snapshot); });
    expect(body()).toContain('Live · 10s sync');
    expect(log.textContent).toContain('Recorded fixture warning');
    expect(log.scrollTop).toBe(0);
    await click(button('Pause auto-scroll'));
    expect(log.scrollTop).toBe(280);
  });

  it('shows empty and offline states, refreshes HTTP failures, and applies pause, resume, and stop', async () => {
    responses.set('/api/overview', fixture.empty);
    await mount();
    expect(body()).toContain('No shift data recorded yet');
    expect(body()).toContain('No incidents recorded');
    expect(body()).toContain('No activity recorded');
    await update(() => { stream().dispatchEvent(new Event('unavailable')); });
    expect(body()).toContain('Offline');
    await update(() => { stream().fail(); });
    expect(body()).toContain('Reconnecting');
    network.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await click(button('Refresh'));
    expect(select('[role="alert"]').textContent).toContain('Could not load NightOps data');
    responses.set('/api/overview', fixture.overview);
    await click(button('Refresh'));
    expect(document.querySelector('[role="alert"]')).toBeNull();
    network.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await click(button('Pause'));
    expect(select('[role="alert"]').textContent).toContain('Could not save the change');
    for (const [label, action, state] of [['Pause', 'pause', 'PAUSED'], ['Resume', 'resume', 'RUNNING'], ['Stop', 'stop', 'STOPPED']] as const) {
      const overview = { ...fixture.overview, control: { state, updatedAtUtc: '2026-01-01T00:00:00.000Z', reason: null } };
      responses.set('/api/overview', overview);
      network.mockResolvedValueOnce(json(overview.control));
      await click(button(label));
      expect(network).toHaveBeenCalledWith('/api/control', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
      });
      expect(select('[aria-label="Shift control status"]').textContent).toBe(state);
    }
    expect(button('Stop').disabled).toBe(true);
  });

  it('navigates with semantic route state and presents agent handoffs and the recovery journal', async () => {
    await mount();
    await click(nav('/agents'));
    expect(nav('/agents').getAttribute('aria-current')).toBe('page');
    expect(select('h1').textContent).toBe('Agent Control Room');
    expect(document.querySelectorAll('.agent-card')).toHaveLength(5);
    const handoffs = select('[role="region"]:has(table)');
    expect(handoffs.getAttribute('aria-label')).toBe(handoffs.querySelector('caption')?.textContent);
    expect(handoffs.hasAttribute('tabindex')).toBe(false);
    expect(handoffs.textContent).toContain('sentinel → investigator');
    expect(body()).toContain('Recent run-log agent actions');
    await click(nav('/recovery'));
    expect(nav('/recovery').getAttribute('aria-current')).toBe('page');
    expect(select('h1').textContent).toBe('Recovery Timeline');
    expect(body()).toContain('Crash interruption:');
    expect(body()).toContain('Resumed stage: SONAR_PASSED');
    expect(body()).toContain('Duplicate PR creation prevented');
    expect(select('table').textContent).toContain('DEMO-42');
    expect(select('table').textContent).toContain('SUCCEEDED');
    await update(() => {
      globalThis.history.replaceState(null, '', '/agents');
      globalThis.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(nav('/agents').getAttribute('aria-current')).toBe('page');
  });

  it('filters incidents, moves focus between passport tabs, and submits a review with a note', async () => {
    const incident = fixture.incidents.incidents.find(({ outcome }) => outcome === 'PR_READY') ?? missing('verified incident');
    await mount('/incidents');
    expect(select('h1').textContent).toBe('Incident Explorer');
    expect(document.querySelectorAll('tbody tr')).toHaveLength(2);
    await edit(select('#incident-search'), 'health CHECK');
    expect(document.querySelectorAll('tbody tr')).toHaveLength(1);
    await edit(select('#incident-severity'), 'LOW');
    expect(body()).toContain('No matching incidents');
    await edit(select('#incident-severity'), 'HIGH');
    await edit(select('#incident-outcome'), 'ESCALATED');
    expect(body()).toContain('No matching incidents');
    await edit(select('#incident-outcome'), 'PR_READY');
    await click(button(`Inspect ${incident.incidentId}`));
    expect(tab(0).getAttribute('aria-selected')).toBe('true');
    await key(tab(0), 'Enter');
    await key(tab(0), 'ArrowRight');
    expect(document.activeElement).toBe(tab(1));
    expect(tab(1).getAttribute('aria-selected')).toBe('true');
    expect(tab(1).tabIndex).toBe(0);
    expect(select('[role="tabpanel"]:not([hidden])').tabIndex).toBe(0);
    expect(select('pre[aria-label="Unified diff"]').hasAttribute('tabindex')).toBe(false);
    expect(textMatch('span', '+return').classList.contains('diff-add')).toBe(true);
    expect(textMatch('span', '-return').classList.contains('diff-remove')).toBe(true);
    expect(select('.diff-hunk').textContent).toContain('@@');
    await key(tab(1), 'ArrowLeft');
    expect(document.activeElement).toBe(tab(0));
    await key(tab(0), 'ArrowLeft');
    expect(document.activeElement).toBe(tab(2));
    expect(select('a[href^="https:"][target="_blank"]').getAttribute('rel')).toBe('noopener noreferrer');
    const note = select('textarea');
    if (!(note instanceof HTMLTextAreaElement)) throw new TypeError('Expected a review textarea');
    await edit(note, 'Reviewed verification evidence');
    network.mockResolvedValueOnce(new Response(null, { status: 409 }));
    await click(button('Request Changes'));
    expect(select('[role="alert"]').textContent).toContain('Wait for a persisted Evidence Passport');
    network.mockResolvedValueOnce(json({}));
    await click(button('Approve Ready for Human Merge'));
    expect(network).toHaveBeenCalledWith(`/api/incidents/${incident.incidentId}/approval`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"status":"APPROVED","note":"Reviewed verification evidence"}',
    });
    expect(select('[role="tabpanel"]:not([hidden])').textContent).toContain('APPROVED');
    expect(note.value).toBe('');
  });

  it('renders the morning report, safe exports, and validation notes', async () => {
    const data = structuredClone(fixture.report);
    const validation = data.evidenceValidation ?? missing('evidence validation');
    validation.valid = false;
    validation.errors = ['Missing matching shift closeout event'];
    responses.set('/api/morning-report', data);
    await mount('/morning-report');
    expect(select('h1').textContent).toBe('Good morning, Pruthvi. Here is what happened while you were asleep.');
    for (const format of ['md', 'json', 'html']) expect(select(`a[href="/api/morning-report/export?format=${format}"]`)).toBeDefined();
    expect(body()).toContain('Evidence Validation: Invalid · Six-hour minimum not met');
    expect(body()).toContain('Missing matching shift closeout event');
    expect(body()).toContain('DEMO MODE · Simulated report');
    expect(body()).toContain('Next Recommended Actions');
    expect(body()).toContain('Deployment health check regressed');
    expect(body()).toContain('Deployment fault has no corroborating trace');
  });
});
