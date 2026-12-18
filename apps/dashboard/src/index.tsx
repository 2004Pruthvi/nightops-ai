import { useCallback, useEffect, useState } from 'react';
import type { DashboardMode } from './api/types.js';
import { useDashboard } from './api/use-dashboard.js';
import { GuidedDemo, guideDestination } from './components/GuidedDemo.js';
import { LayoutShell } from './components/LayoutShell.js';
import { LoadState } from './components/ui.js';
import { AgentControlRoomPage } from './pages/AgentControlRoomPage.js';
import { IncidentExplorerPage } from './pages/IncidentExplorerPage.js';
import { MorningReportPage } from './pages/MorningReportPage.js';
import { OperationsOverviewPage } from './pages/OperationsOverviewPage.js';
import { RecoveryTimelinePage } from './pages/RecoveryTimelinePage.js';

function incidentId(path: string): string | undefined {
  const id = path.split('/')[2];
  try { return id ? decodeURIComponent(id) : undefined; } catch { return undefined; }
}

export function Dashboard() {
  const [path, setPath] = useState(globalThis.location.pathname);
  const [scene, setScene] = useState<number>();
  const route = `/${path.split('/')[1] ?? ''}`;
  const session = useDashboard(route);
  const { data, error, mode } = session;
  useEffect(() => {
    const back = () => { setPath(globalThis.location.pathname); };
    globalThis.addEventListener('popstate', back);
    return () => { globalThis.removeEventListener('popstate', back); };
  }, []);
  const navigate = useCallback((next: string) => {
    if (next !== globalThis.location.pathname) globalThis.history.pushState(null, '', next);
    setPath(next);
  }, []);
  function switchMode(next: DashboardMode) {
    if (next === mode) return;
    setScene(undefined);
    if (route === '/incidents') navigate('/incidents');
    session.switchMode(next);
  }
  function startGuide() {
    session.switchMode('DEMO');
    setScene(0);
    navigate('/');
    void session.chooseScenario('full-suite');
  }
  function showScene(index: number) {
    setScene(index);
    navigate(guideDestination(index, data).path);
  }
  const guide = scene !== undefined && mode === 'DEMO' ? scene : undefined;
  const selectedTab = guide === undefined ? undefined : guideDestination(guide, data).tab;
  return <LayoutShell session={session} active={route} navigate={navigate} onMode={switchMode} startGuide={startGuide}>
    <LoadState error={error} loading={!data.overview && !session.noRuns} />
    {session.actionError && <p className="notice error" role="alert">{session.actionError}</p>}
    {guide !== undefined && <GuidedDemo index={guide} data={data} busy={session.busy || !data.overview}
      onScene={showScene} onClose={() => { setScene(undefined); }} />}
    {route === '/agents' ? <AgentControlRoomPage key={mode} data={data.agents} incidents={data.incidents} navigate={navigate} />
      : route === '/incidents' ? <IncidentExplorerPage key={mode} selectedId={incidentId(path)} initialTab={selectedTab}
        incidents={data.incidents} mode={mode} navigate={navigate} review={session.review} />
        : route === '/recovery' ? <RecoveryTimelinePage data={data.recovery} incidents={data.incidents} navigate={navigate} />
          : route === '/morning-report' ? <MorningReportPage key={mode} data={data.report} mode={mode} />
            : <OperationsOverviewPage key={mode} data={data} mode={mode} integrations={session.integrations} integrationError={session.integrationError} navigate={navigate} />}
  </LayoutShell>;
}
