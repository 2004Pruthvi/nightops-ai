import { useEffect, useRef, useState } from 'react';
import { ArrowRight, CornerDownLeft } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Overview, RunEventRecord } from '../api/types.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { Heading, Metrics, Panel, duration, time, unknown } from '../components/ui.js';

function ActivityFeed({ events }: Readonly<{ events: RunEventRecord[] }>) {
  const [paused, setPaused] = useState(false);
  const log = useRef<HTMLUListElement>(null);
  useEffect(() => { if (!paused && log.current) log.current.scrollTop = log.current.scrollHeight; }, [events, paused]);
  return <Panel title="Live Activity Feed"><button className="button" type="button" aria-pressed={paused}
    onClick={() => { setPaused(!paused); }}>Pause auto-scroll</button>
    {events.length ? <ul className="event-log" aria-live="off" ref={log} aria-label="Recorded events" tabIndex={0}>
      {events.map((event, index) => <li key={`${event.timestamp}:${event.kind}:${String(index)}`}>
        <time dateTime={event.timestamp}>{time(event.timestamp)}</time> <strong>{event.agent ?? 'Shift'}</strong>{' '}
        <span>{event.stage ?? '—'} · {event.action ?? event.kind}{event.result ? ` · ${event.result}` : ''}</span>
        {event.error && <span className="bad"> {event.error}</span>}
      </li>)}
    </ul> : <p className="muted">No activity recorded for this shift.</p>}
  </Panel>;
}

export function OperationsOverviewPage({ overview }: Readonly<{ overview: Overview | undefined }>) {
  const [selected, setSelected] = useState<string>();
  const { shift, kpis, stageDistribution, agentTopology } = overview ?? {};
  const agent = agentTopology?.find(({ agentId }) => agentId === selected);
  return <>
    <Heading title="Operations Overview" label="01 / Shift operations">SQLite and run evidence. No inferred agent activity.</Heading>
    {overview && <>
      <Metrics values={[
        ['Shift Status', <StatusBadge status={shift?.status ?? 'NO DATA'} />], ['Elapsed Time', duration(shift?.elapsedMs)],
        ['Active Agents', shift ? `${String(kpis?.activeAgents)} / ${String(kpis?.totalAgents)}` : unknown],
        ['Incidents Detected', kpis?.incidentsDetected], ['Repairs Verified', kpis?.repairsVerified], ['Pull Requests Ready', kpis?.prsReady],
        ['Escalations', kpis?.escalations], ['Quality Gate Status', <StatusBadge status={kpis?.qualityGateStatus ?? 'NO DATA'} />],
        ['Last Checkpoint', kpis?.lastCheckpoint ?? unknown],
      ]} />
      <Panel title="5-Agent Workflow Pipeline">
        <ol className="pipeline">{agentTopology?.map((entry) => <li key={entry.agentId}><button type="button" aria-pressed={entry.agentId === selected}
          onClick={() => { setSelected(entry.agentId); }}><span>{entry.displayName}</span><StatusBadge status={entry.status} /></button>
          <ArrowRight size={16} className="pipeline-arrow" aria-hidden="true" /></li>)}</ol>
        <p className="loop"><CornerDownLeft size={16} aria-hidden="true" /> Quality Guardian → Repair Engineer on retry</p>
        {agent && <p className="notice">{agent.responsibility} Last action: {agent.lastAction ?? unknown}. <a href="/agents">Open Agent Control Room</a></p>}
      </Panel>
      <div className="overview-grid"><Panel title="Incident Stage Distribution">
        {stageDistribution?.length ? <div className="chart"><ResponsiveContainer width="100%" height={260} minWidth={0}>
          <BarChart data={stageDistribution}><CartesianGrid vertical={false} stroke="var(--color-line)" />
            <XAxis dataKey="stage" tick={{ fill: '#bccbd9', fontSize: 11 }} /><YAxis allowDecimals={false} tick={{ fill: '#bccbd9' }} />
            <Tooltip cursor={{ fill: '#263340' }} contentStyle={{ background: '#151e27', color: '#eaf2fa' }} />
            <Bar name="Incidents" dataKey="count" fill="var(--color-signal)" isAnimationActive={false} />
          </BarChart></ResponsiveContainer></div> : <p className="muted">No incidents recorded for this shift.</p>}
      </Panel><ActivityFeed events={overview.recentEvents} /></div>
    </>}
  </>;
}
