import { useCallback, useEffect, useState } from 'react';
import { api, subscribe } from './api/client.js';
import type { Connection, ControlAction, Overview } from './api/types.js';
import { LayoutShell } from './components/LayoutShell.js';
import { LoadState } from './components/ui.js';
import { AgentControlRoomPage } from './pages/AgentControlRoomPage.js';
import { IncidentExplorerPage } from './pages/IncidentExplorerPage.js';
import { MorningReportPage } from './pages/MorningReportPage.js';
import { OperationsOverviewPage } from './pages/OperationsOverviewPage.js';
import { RecoveryTimelinePage } from './pages/RecoveryTimelinePage.js';

export function Dashboard() {
  const [path, setPath] = useState(globalThis.location.pathname);
  const [overview, setOverview] = useState<Overview>();
  const [connection, setConnection] = useState<Connection>('connecting');
  const [revision, bump] = useState(0);
  const [request, reload] = useState(0);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [controlError, setControlError] = useState('');
  const refresh = useCallback(() => { reload((value) => value + 1); }, []);
  useEffect(() => {
    const controller = new AbortController();
    void api.overview(controller.signal).then((value) => {
      if (!controller.signal.aborted) { setOverview(value); setError(undefined); bump((number) => number + 1); }
    }, (reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load overview.');
    });
    return () => { controller.abort(); };
  }, [request]);
  useEffect(() => subscribe((value) => { setOverview(value); setError(undefined); bump((number) => number + 1); }, setConnection), []);
  useEffect(() => {
    const back = () => { setPath(globalThis.location.pathname); };
    globalThis.addEventListener('popstate', back);
    return () => { globalThis.removeEventListener('popstate', back); };
  }, []);
  const navigate = (next: string) => { globalThis.history.pushState(null, '', next); setPath(next); };
  async function control(action: ControlAction) {
    setBusy(true); setControlError('');
    try { await api.control(action); refresh(); }
    catch (reason) { setControlError(reason instanceof Error ? reason.message : 'Could not save shift control.'); }
    finally { setBusy(false); }
  }
  const route = `/${path.split('/')[1] ?? ''}`;
  return <LayoutShell overview={overview} connection={connection} active={route} navigate={navigate} refresh={refresh} busy={busy}
    onControl={(action) => { void control(action); }}>
    <LoadState error={error} loading={!overview} />{controlError && <p className="notice error" role="alert">{controlError}</p>}
    {route === '/agents' ? <AgentControlRoomPage revision={revision} /> : route === '/incidents'
      ? <IncidentExplorerPage key={path} selectedId={path.split('/')[2]} revision={revision} refresh={refresh} /> : route === '/recovery'
        ? <RecoveryTimelinePage revision={revision} /> : route === '/morning-report' ? <MorningReportPage revision={revision} />
          : <OperationsOverviewPage overview={overview} />}
  </LayoutShell>;
}
