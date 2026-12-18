import { Activity, Bot, FileText, History, ListFilter, Pause, Play, RefreshCw, Square, Wifi, WifiOff } from 'lucide-react';
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import type { DashboardMode, Overview } from '../api/types.js';
import type { DashboardSession } from '../api/use-dashboard.js';
import { ModeStrip } from './ModeStrip.js';
import { StatusBadge } from './StatusBadge.js';
import { duration, time } from './ui.js';

export const pages = [
  { href: '/', label: 'Operations Overview', icon: Activity },
  { href: '/agents', label: 'Agent Control Room', icon: Bot },
  { href: '/incidents', label: 'Incident Explorer', icon: ListFilter },
  { href: '/recovery', label: 'Recovery Timeline', icon: History },
  { href: '/morning-report', label: 'Morning Report', icon: FileText },
] as const;
const modes = [['LIVE', 'Live Shift'], ['REPLAY', 'Replay Shift'], ['DEMO', 'Demo Sandbox']] as const;

function ShiftClock({ shift, ticking }: Readonly<{ shift: Overview['shift'] | undefined; ticking: boolean }>) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = globalThis.setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { globalThis.clearInterval(timer); };
  }, [ticking, shift?.runId]);
  const elapsed = ticking && shift ? Math.max(0, now - Date.parse(shift.startedAtUtc)) : shift?.elapsedMs;
  return <span className="mono elapsed" aria-label="Shift elapsed time">{duration(elapsed)}</span>;
}

interface Props {
  session: DashboardSession; active: string; navigate: (path: string) => void; onMode: (mode: DashboardMode) => void;
  startGuide: () => void; children: ReactNode;
}
export function follow(event: MouseEvent<HTMLAnchorElement>, path: string, navigate: Props['navigate']) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  navigate(path);
}

function LiveSignals({ session }: Readonly<{ session: DashboardSession }>) {
  const { connection, lastSync, integrations, integrationError } = session;
  const FeedIcon = connection === 'live' ? Wifi : WifiOff;
  const entries = integrations ? [integrations.github, integrations.sonarqube, integrations.omega, integrations.tirion] : [];
  const state = integrationError ? 'UNAVAILABLE' : entries.some(({ status }) => status === 'DEGRADED' || status === 'MISSING_TOKEN') ? 'WARN'
    : entries.length ? 'OK' : 'PENDING';
  return <div className="header-signals row compact">
    <span className="connection" role="status"><FeedIcon size={15} aria-hidden="true" />
      {connection === 'live' ? 'Live sync' : connection === 'connecting' ? 'Connecting' : connection === 'reconnecting' ? 'Reconnecting' : 'Offline'}</span>
    <span className="mono sync-stamp" title="Last synchronized with the NightOps API">Last sync: {time(lastSync)}</span>
    <span className="integration-pill">Integrations <StatusBadge status={state} /></span>
  </div>;
}

function ShiftControls({ session }: Readonly<{ session: DashboardSession }>) {
  const { overview } = session.data;
  const control = overview?.control;
  const resume = control?.state === 'PAUSED' || control?.state === 'STOPPED';
  const disabled = session.busy || !overview;
  return <>
    <button type="button" className="button" disabled={disabled} onClick={() => { void session.control(resume ? 'resume' : 'pause'); }}>
      {resume ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}{resume ? 'Resume' : 'Pause'}</button>
    <button type="button" className="button outline-danger" disabled={disabled || control?.state === 'STOPPED'}
      onClick={() => { void session.control('stop'); }}><Square size={14} aria-hidden="true" /> Stop</button>
  </>;
}

export function LayoutShell({ session, active, navigate, onMode, startGuide, children }: Readonly<Props>) {
  const { mode } = session;
  const { shift, control } = session.data.overview ?? {};
  const current = mode === 'REPLAY' ? 'REPLAY' : control?.updatedAtUtc ? control.state : shift?.status ?? 'NO DATA';
  return <div className="shell">
    <a className="skip" href="#main-content">Skip to main content</a>
    <header className="shell-header">
      <div className="topbar"><div className="brand">
        <svg width="34" height="34" viewBox="0 0 34 34" fill="none" aria-hidden="true"><path d="M17 2 31 9v16l-14 7-14-7V9z" stroke="currentColor" strokeWidth="1.5"/>
          <path d="m8 19 5-7 4 10 3-6h6" stroke="currentColor" strokeWidth="2"/></svg>
        <div><strong>NightOps AI</strong><span>SRE COMMAND CENTER</span></div>
      </div><div className="mode-switch" role="group" aria-label="Dashboard mode">{modes.map(([value, label]) => <button type="button" key={value}
        disabled={session.busy} aria-pressed={value === mode} onClick={() => { onMode(value); }}>{label}</button>)}</div>
      <div className="top-controls">
        <div role="status" aria-label="Shift control status"><StatusBadge status={current} /></div>
        {mode === 'LIVE' && <ShiftClock shift={shift} ticking={shift?.status === 'RUNNING' && control?.state === 'RUNNING'} />}
        {mode !== 'REPLAY' && <ShiftControls session={session} />}
        <button type="button" className="button" disabled={session.busy} onClick={session.refresh}><RefreshCw size={15} aria-hidden="true" /> Refresh</button>
        <button type="button" className="button primary-action" disabled={session.busy} onClick={startGuide}><Play size={14} aria-hidden="true" /> Start Guided Demo</button>
      </div>{mode === 'LIVE' && <LiveSignals session={session} />}</div>
      <div className="command-context"><ModeStrip session={session} onMode={onMode} /></div>
      <nav aria-label="Primary">{pages.map(({ href, label, icon: Icon }) => <a key={href} href={href}
        aria-current={active === href ? 'page' : undefined} onClick={(event) => { follow(event, href, navigate); }}><Icon size={16} aria-hidden="true" />{label}</a>)}</nav>
    </header>
    <main id="main-content" tabIndex={-1}>{children}</main>
  </div>;
}
