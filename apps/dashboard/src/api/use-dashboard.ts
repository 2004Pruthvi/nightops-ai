import { useCallback, useEffect, useState } from 'react';
import { api, subscribe } from './client.js';
import { liveHistory } from './events.js';
import { useReplayEngine } from './replay-engine.js';
import type { ApprovalStatus, Connection, ControlAction, DashboardData, DashboardMode, DemoScenario, DemoState, Overview } from './types.js';
import { useResource } from './use-resource.js';

const storageKey = 'nightops-dashboard-mode';
const message = (reason: unknown) => reason instanceof Error ? reason.message : 'Unexpected NightOps error.';
function initialMode(): DashboardMode {
  try {
    const saved = globalThis.localStorage.getItem(storageKey);
    return saved === 'DEMO' || saved === 'REPLAY' ? saved : 'LIVE';
  } catch { return 'LIVE'; }
}

function useLiveOverview(enabled: boolean, request: number) {
  const [snapshot, setSnapshot] = useState<{ overview: Overview; received: string; revision: number }>();
  const [connection, setConnection] = useState<Connection>('connecting');
  const [error, setError] = useState<string>();
  const receive = useCallback((overview: Overview) => {
    const received = new Date().toISOString();
    setSnapshot((previous) => ({ overview: { ...overview,
      recentEvents: liveHistory(previous?.overview.recentEvents ?? [], overview.recentEvents, overview.shift?.runId) },
    received, revision: (previous?.revision ?? 0) + 1 }));
    setError(undefined);
  }, []);
  useEffect(() => {
    if (!enabled) return;
    setConnection('connecting');
    return subscribe(receive, setConnection);
  }, [enabled, receive]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void api.overview(controller.signal).then((value) => {
      if (!controller.signal.aborted) receive(value);
    }, (reason: unknown) => {
      if (!controller.signal.aborted) setError(message(reason));
    });
    return () => { controller.abort(); };
  }, [enabled, request, receive]);
  return { snapshot, connection, error };
}

export function useDashboard(route: string) {
  const [mode, setMode] = useState(initialMode);
  const [request, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [selectedRun, setSelectedRun] = useState('');
  const refresh = () => { reload((value) => value + 1); };
  const live = mode === 'LIVE';
  const liveOverview = useLiveOverview(live, request);
  const revision = request + (liveOverview.snapshot?.revision ?? 0);
  const integrations = useResource(api.integrations, request, live);
  const incidents = useResource(api.incidents, revision, live && route !== '/morning-report');
  const agents = useResource(api.agents, revision, live && route === '/agents');
  const recovery = useResource(api.recovery, revision, live && route === '/recovery');
  const report = useResource(api.report, revision, live && route === '/morning-report');
  const demo = useResource(api.demoState, request, mode === 'DEMO');
  const runs = useResource(api.replayRuns, request, mode === 'REPLAY');
  const run = runs.data?.runs.find(({ runId }) => runId === selectedRun) ?? runs.data?.runs[0];
  const runId = run?.runId;
  const loadRun = useCallback((signal: AbortSignal) => api.replayRun(runId ?? '', signal), [runId]);
  const bundle = useResource(loadRun, request, mode === 'REPLAY' && runId !== undefined, runId);
  const replay = useReplayEngine(mode === 'REPLAY' ? run : undefined, bundle.data);
  const liveData: DashboardData = { overview: liveOverview.snapshot?.overview, incidents: incidents.data?.incidents,
    agents: agents.data, recovery: recovery.data, report: report.data };
  const data = (live ? liveData : mode === 'DEMO' ? demo.data : replay.data) ?? {};
  const error = live ? liveOverview.error ?? incidents.error ?? agents.error ?? recovery.error ?? report.error
    : mode === 'DEMO' ? demo.error : runs.error ?? bundle.error;

  function switchMode(next: DashboardMode) {
    if (next === mode) return;
    setMode(next);
    setActionError(undefined);
    try { globalThis.localStorage.setItem(storageKey, next); } catch { /* private storage can be unavailable */ }
  }
  async function mutate(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setActionError(undefined);
    try { await action(); }
    catch (reason) { setActionError(message(reason)); }
    finally { setBusy(false); }
  }
  const selectDemo = (load: () => Promise<DemoState>) => mutate(async () => { demo.replace(await load()); });
  const chooseScenario = (scenario: DemoScenario) => selectDemo(() => api.demoScenario(scenario));
  const resetDemo = () => selectDemo(api.demoReset);
  const control = (action: ControlAction) => mutate(async () => {
    if (mode === 'REPLAY') return;
    await (live ? api.control(action) : api.demoControl(action));
    refresh();
  });
  async function review(id: string, status: ApprovalStatus, note: string) {
    if (mode === 'REPLAY') throw new Error('Replay Shift is read-only.');
    await (live ? api.approval(id, status, note) : api.demoApproval(id, status, note));
    refresh();
  }
  const noRuns = mode === 'REPLAY' && runs.data?.runs.length === 0;
  return { mode, data, error, actionError, busy, refresh, switchMode, control, review, chooseScenario, resetDemo,
    connection: liveOverview.connection, lastSync: liveOverview.snapshot?.received, integrations: live ? integrations.data : undefined,
    integrationError: live ? integrations.error : undefined, demo: demo.data, runs: runs.data?.runs ?? [], runId: runId ?? '',
    selectRun: setSelectedRun, replay, noRuns };
}

export type DashboardSession = ReturnType<typeof useDashboard>;
