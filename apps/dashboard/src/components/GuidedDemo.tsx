import { ArrowLeft, ArrowRight, CircleHelp, X } from 'lucide-react';
import type { DashboardData } from '../api/types.js';
import { SafeLink, unknown } from './ui.js';

export const demoScenes = [
  { title: 'Problem', route: '/', description: 'A deployment service regresses overnight. Check the shift counters and open the recorded failure evidence.' },
  { title: 'Sentinel Detection', route: '/agents', description: 'Sentinel captures the failing CI signal and passes it to the Investigator.' },
  { title: 'Investigator Root Cause & Memory', route: '/incidents', tab: 'Root Cause', description: 'Review the cited source and confidence. An empty memory lookup is not a memory hit.' },
  { title: 'Repair Engineer + Tirion Worktree', route: '/incidents', tab: 'Code Changes', description: 'Inspect the scoped patch produced in an isolated worktree. Toggle the split view for the before and after.' },
  { title: 'Quality Guardian Tests & SonarQube', route: '/incidents', tab: 'SonarQube', description: 'Local checks and the PR-specific quality gate are separate requirements. A failed or unavailable gate cannot promote a PR.' },
  { title: 'Crash Interruption & Checkpoint Recovery', route: '/recovery', description: 'Follow the checkpoint through the restart and see which external effects were reconciled instead of repeated.' },
  { title: 'Verified Ready PR', route: '/incidents', tab: 'Evidence Passport', description: 'Inspect the evidence behind PR readiness. A human still owns the merge decision.' },
  { title: 'Morning Report', route: '/morning-report', description: 'Read the executive summary and next actions, or export and print the simulated shift report.' },
] as const;

function featured(data: DashboardData) {
  return data.incidents?.reduce<NonNullable<DashboardData['incidents']>[number] | undefined>((best, entry) => {
    if (entry.outcome !== 'PR_READY') return best;
    return !best || (entry.passport?.changedFiles.length ?? 0) > (best.passport?.changedFiles.length ?? 0) ? entry : best;
  }, undefined);
}

export function guideDestination(index: number, data: DashboardData): { path: string; tab?: string } {
  const scene = demoScenes[index] ?? demoScenes[0];
  const incident = scene.route === '/incidents' ? featured(data) : undefined;
  return { path: incident ? `/incidents/${encodeURIComponent(incident.incidentId)}` : scene.route,
    ...('tab' in scene ? { tab: scene.tab } : {}) };
}

function SceneEvidence({ index, data }: Readonly<{ index: number; data: DashboardData }>) {
  const incident = featured(data);
  const passport = incident?.passport;
  switch (index) {
    case 0: return <p>{incident?.input.target ?? 'Loading simulated evidence…'}</p>;
    case 1: return <p>{incident?.events.find(({ agent }) => agent === 'sentinel')?.action ?? unknown} · {incident?.repository ?? unknown}</p>;
    case 2: return <p>{passport?.rootCause.summary ?? unknown} · Memory hits: {incident?.plan?.similarMemoryIds.length ?? unknown}</p>;
    case 3: return <p>{passport?.tirionOutput.summary ?? unknown} · Branch: {passport?.tirionOutput.branchName ?? unknown}</p>;
    case 4: return <p>Recorded passing tests: {passport?.testsAfter.passed ?? unknown} · PR quality gate: {passport?.sonarReport.status ?? unknown}</p>;
    case 5: return <p>Recorded recoveries: {data.recovery?.summary.totalRecoveries ?? unknown} · Duplicate effects prevented: {data.recovery?.summary.duplicatesPrevented ?? unknown}</p>;
    case 6: return <p>PR state: {passport?.nextDeveloperAction.prState ?? unknown} · <SafeLink url={passport?.nextDeveloperAction.prUrl}>Open simulated PR reference</SafeLink></p>;
    default: return <p>Prioritize unresolved incidents, review ready PRs, and keep a copy of the report.</p>;
  }
}

export function GuidedDemo({ index, data, busy, onScene, onClose }: Readonly<{
  index: number; data: DashboardData; busy: boolean; onScene: (index: number) => void; onClose: () => void;
}>) {
  const scene = demoScenes[index] ?? demoScenes[0];
  const last = index === demoScenes.length - 1;
  return <section className="panel guided-demo print-hide" aria-label="Guided Demo">
    <div className="split"><span className="eyebrow"><CircleHelp size={16} aria-hidden="true" /> Guided Demo · DEMO MODE (Simulated Sandbox)</span>
      <button className="button" type="button" onClick={onClose}><X size={15} aria-hidden="true" /> Exit Guided Demo</button></div>
    <div aria-live="polite"><p className="mono muted">Scene {index + 1} of {demoScenes.length}</p><h2>{scene.title}</h2><p>{scene.description}</p>
      <SceneEvidence index={index} data={data} /></div>
    <div className="row"><button className="button" type="button" disabled={busy || index === 0} onClick={() => { onScene(index - 1); }}>
      <ArrowLeft size={15} aria-hidden="true" /> Previous scene</button>
      <button className="button primary-action" type="button" disabled={busy} onClick={last ? onClose : () => { onScene(index + 1); }}>
        {last ? 'Finish Guided Demo' : 'Next scene'}<ArrowRight size={15} aria-hidden="true" /></button></div>
  </section>;
}
