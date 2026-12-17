import { Activity, Bot, FileText, History, ListFilter, Pause, Play, RefreshCw, Square, Wifi, WifiOff } from 'lucide-react';
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import type { Connection, ControlAction, Overview } from '../api/types.js';
import { StatusBadge } from './StatusBadge.js';
import { duration } from './ui.js';

export const pages = [
  { href: '/', label: 'Operations Overview', icon: Activity },
  { href: '/agents', label: 'Agent Control Room', icon: Bot },
  { href: '/incidents', label: 'Incident Explorer', icon: ListFilter },
  { href: '/recovery', label: 'Recovery Timeline', icon: History },
  { href: '/morning-report', label: 'Morning Report', icon: FileText },
] as const;

function ShiftClock({ shift }: Readonly<{ shift: Overview['shift'] | undefined }>) {
  const [now, setNow] = useState(Date.now);
  const running = shift?.status === 'RUNNING';
  useEffect(() => {
    if (!running) return;
    const timer = globalThis.setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { globalThis.clearInterval(timer); };
  }, [running]);
  return <span className="mono" aria-label="Shift elapsed time">{duration(running ? Math.max(0, now - Date.parse(shift.startedAtUtc)) : shift?.elapsedMs)}</span>;
}

interface Props {
  overview: Overview | undefined; connection: Connection; active: string; navigate: (path: string) => void;
  refresh: () => void; onControl: (action: ControlAction) => void; busy: boolean; children: ReactNode;
}
function follow(event: MouseEvent<HTMLAnchorElement>, path: string, navigate: Props['navigate']) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  navigate(path);
}

export function LayoutShell({ overview, connection, active, navigate, refresh, onControl, busy, children }: Readonly<Props>) {
  const control = overview?.control;
  const shift = overview?.shift;
  const current = control?.updatedAtUtc ? control.state : shift?.status ?? 'NO DATA';
  const canResume = control?.state === 'PAUSED' || control?.state === 'STOPPED';
  const FeedIcon = connection === 'live' ? Wifi : WifiOff;
  return <div className="shell">
    <a className="skip" href="#main-content">Skip to main content</a>
    <header className="shell-header">
      <div className="topbar"><div className="brand">
        <svg width="34" height="34" viewBox="0 0 34 34" fill="none" aria-hidden="true"><path d="M17 2 31 9v16l-14 7-14-7V9z" stroke="currentColor" strokeWidth="1.5"/><path d="m8 19 5-7 4 10 3-6h6" stroke="currentColor" strokeWidth="2"/></svg>
        <div><strong>NightOps AI</strong><span>SRE COMMAND CENTER</span></div>
      </div><div className="top-controls">
        <div role="status" aria-label="Shift control status"><StatusBadge status={current} /></div><ShiftClock shift={shift} />
        <button type="button" className="button" disabled={busy || !overview} onClick={() => { onControl(canResume ? 'resume' : 'pause'); }}>
          {canResume ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}{canResume ? 'Resume' : 'Pause'}</button>
        <button type="button" className="button outline-danger" disabled={busy || !overview || control?.state === 'STOPPED'} onClick={() => { onControl('stop'); }}><Square size={14} aria-hidden="true" /> Stop</button>
        <span className={`connection ${connection === 'live' ? 'good' : 'muted'}`} role="status"><FeedIcon size={16} aria-hidden="true" />
          {connection === 'live' ? 'Live · 10s sync' : connection === 'connecting' ? 'Connecting' : connection === 'reconnecting' ? 'Reconnecting' : 'Offline'}</span>
        <button type="button" className="button" onClick={refresh}><RefreshCw size={15} aria-hidden="true" /> Refresh</button>
      </div></div>
      <nav aria-label="Primary">{pages.map(({ href, label, icon: Icon }) => <a key={href} href={href}
        aria-current={active === href ? 'page' : undefined} onClick={(event) => { follow(event, href, navigate); }}><Icon size={16} aria-hidden="true" />{label}</a>)}</nav>
    </header>
    <main id="main-content" tabIndex={-1}>
      {shift?.mode === 'DEMO' && <p className="notice demo"><strong>DEMO MODE</strong> · Simulated evidence. No production incidents or pull requests.</p>}
      {overview && !overview.hasData && <p className="notice"><strong>No shift data recorded yet</strong> · Run <code>npm run demo</code> for labeled sample evidence, or start a worker shift.</p>}
      {children}
    </main>
  </div>;
}
