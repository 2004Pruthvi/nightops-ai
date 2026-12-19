import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api/client.js';
import { BELOW_MINIMUM, eventKey, eventLevel, SIX_HOURS_MS, validationLabel } from '../api/events.js';
import type { DashboardData, DashboardMode, IntegrationsStatus, Overview, RunEventRecord } from '../api/types.js';
import { AgentPipeline } from '../components/AgentPipeline.js';
import { follow } from '../components/LayoutShell.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { Heading, Metrics, Panel, SafeLink, Table, duration, time, unknown } from '../components/ui.js';

const integrationNames = { github: 'GitHub Actions', sonarqube: 'SonarQube Cloud', omega: 'Future AGI Omega', tirion: 'Sonar Tirion' };
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  globalThis.setTimeout(() => { URL.revokeObjectURL(url); }, 1000);
}

function ActivityFeed({ events, mode, shift }: Readonly<{ events: RunEventRecord[]; mode: DashboardMode; shift: Overview['shift'] }>) {
  const [paused, setPaused] = useState(false);
  const [query, setQuery] = useState('');
  const [agent, setAgent] = useState('');
  const [level, setLevel] = useState('');
  const [error, setError] = useState('');
  const log = useRef<HTMLUListElement>(null);
  const needle = query.trim().toLowerCase();
  const filtered = events.filter((event) => (!agent || (event.agent ?? 'Shift') === agent) && (!level || eventLevel(event) === level) &&
    (!needle || [event.kind, event.action, event.stage, event.result, event.error, event.incidentId].some((value) => value?.toLowerCase().includes(needle))));
  useEffect(() => { if (!paused && log.current) log.current.scrollTop = log.current.scrollHeight; });
  async function saveLogs() {
    setError('');
    try {
      const blob = mode === 'LIVE' && shift?.mode === 'SHIFT' ? await api.logs(shift.runId)
        : new Blob([`${events.map((event) => JSON.stringify(event)).join('\n')}\n`], { type: 'application/x-ndjson' });
      download(blob, `nightops-${mode.toLowerCase()}-sanitized-events.jsonl`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not download sanitized logs.'); }
  }
  return <Panel title={mode === 'LIVE' ? 'Live Event & Log Stream' : 'Recorded Event & Log Stream'}>
    <div className="row filters"><label>Search logs <input type="search" value={query} onChange={(event) => { setQuery(event.target.value); }} /></label>
      <label>Agent <select value={agent} onChange={(event) => { setAgent(event.target.value); }}><option value="">All agents</option>
        {[...new Set(events.map((event) => event.agent ?? 'Shift'))].map((name) => <option key={name}>{name}</option>)}</select></label>
      <label>Level <select value={level} onChange={(event) => { setLevel(event.target.value); }}><option value="">All levels</option>
        {['INFO', 'WARN', 'ERROR'].map((name) => <option key={name}>{name}</option>)}</select></label>
      <button className="button" type="button" aria-pressed={paused} onClick={() => { setPaused(!paused); }}>Pause auto-scroll</button>
      <button className="button" type="button" disabled={!events.length} onClick={() => { void saveLogs(); }}><Download size={15} aria-hidden="true" /> Download Sanitized Logs</button>
    </div>{error && <p role="alert">{error}</p>}
    <ul className="event-log" aria-live="off" ref={log} aria-label="Recorded events">
      {filtered.map((event) => <li key={eventKey(event)}><time dateTime={event.timestamp}>{time(event.timestamp)}</time>
        <StatusBadge status={eventLevel(event)} /> <strong>{event.agent ?? 'Shift'}</strong> · {event.stage ?? '—'} · {event.action ?? event.kind}
        {event.result && ` · ${event.result}`}{event.error && <span className="bad"> · {event.error}</span>}</li>)}
    </ul>{!filtered.length && <p className="muted">{events.length ? 'No events match the filters.' : 'No activity recorded for this shift.'}</p>}
  </Panel>;
}

function Coverage({ shift, mode }: Readonly<{ shift: Overview['shift']; mode: DashboardMode }>) {
  const elapsed = shift?.evidenceValidation.actualElapsedMs || shift?.elapsedMs || 0;
  const phase = shift?.evidenceValidation.validationPhase;
  const label = mode === 'LIVE' && shift?.mode === 'SHIFT' && shift.status === 'RUNNING' && shift.elapsedMs < SIX_HOURS_MS ? BELOW_MINIMUM : validationLabel(phase);
  return <Panel title="6-Hour Overnight Execution Progress">
    {!shift ? <p>No execution duration recorded.</p> : shift.mode === 'DEMO' ? <p>Simulated evidence does not count toward a six-hour live shift.</p>
      : <><progress aria-label="Elapsed time toward six hours" max={SIX_HOURS_MS} value={Math.min(SIX_HOURS_MS, elapsed)} />
        <p className="mono">{(elapsed / 3_600_000).toFixed(2)} / 6 hours</p><p>{label}</p></>}
  </Panel>;
}

function IntegrationPanel({ overview, integrations, error }: Readonly<{ overview: Overview; integrations: IntegrationsStatus | undefined; error: string | undefined }>) {
  const entries: IntegrationsStatus[keyof IntegrationsStatus][] = integrations
    ? [integrations.github, integrations.sonarqube, integrations.omega, integrations.tirion] : overview.integrationsSummary;
  const baseline = integrations?.sonarqube.mainBaseline;
  const { shift } = overview;
  const regression = shift?.regressionSummary;
  return <Panel title="Repositories & Sponsor Integration Health">
    {overview.repositories.length ? <ul className="plain-list">{overview.repositories.map((item) => <li key={item.repository}>
      <strong>{item.repository}</strong> <StatusBadge status={item.status} /> · Last scan: {time(item.lastScanAtUtc)}
      {item.lastError && <p className="bad">{item.lastError}</p>}</li>)}</ul> : <p>No repository scan data recorded.</p>}
    <dl className="facts">
      <dt>Next scan (UTC)</dt><dd>{shift?.nextCycleAtUtc ? <time dateTime={shift.nextCycleAtUtc}>{time(shift.nextCycleAtUtc)}</time> : unknown}</dd>
      {shift?.workflowsInspected != null && <><dt>Workflows inspected (latest recorded scan)</dt><dd>{shift.workflowsInspected}</dd></>}
      {shift?.sonarIssuesExamined != null && <><dt>Sonar issues examined (latest recorded scan)</dt><dd>{shift.sonarIssuesExamined}</dd></>}
    </dl>
    <p>Hourly regression checks: {regression?.total ? `${String(regression.passed)} passed of ${String(regression.total)}` : 'N/A — no checks recorded'}</p>
    {regression && regression.total > 0 && <dl className="facts">
      <dt>Failed (including timeouts)</dt><dd>{regression.failed}</dd><dt>Timed out</dt><dd>{regression.timedOut}</dd>
      <dt>Consecutive failures</dt><dd>{regression.consecutiveFailures}</dd>
      <dt>Last passed (UTC)</dt><dd>{regression.lastPassedAtUtc ? <time dateTime={regression.lastPassedAtUtc}>{time(regression.lastPassedAtUtc)}</time> : unknown}</dd>
    </dl>}
    <ul className="plain-list integrations">{entries.map((entry) => <li key={entry.id}><strong>{integrationNames[entry.id]}</strong> <StatusBadge status={entry.status} />
      <p>{entry.details}</p>{entry.lastError && <p className="warn">{entry.lastError}</p>}</li>)}</ul>
    {!entries.length && <p>Integration health was not recorded for this view.</p>}{error && <p className="warn">Integration probe unavailable. Showing recorded status only.</p>}
    {baseline && <div className="notice"><h3>Main Branch Baseline — never substitutes PR Gate</h3><StatusBadge status={baseline.qualityGate.status} />
      <Metrics values={[
        ['Bugs', baseline.measures?.bugs ?? 'N/A'], ['Smells', baseline.measures?.codeSmells ?? 'N/A'],
        ['Coverage', baseline.measures?.coverage == null ? 'N/A' : `${String(baseline.measures.coverage)}%`],
        ['Duplications', baseline.measures?.duplicatedLinesDensity == null ? 'N/A' : `${String(baseline.measures.duplicatedLinesDensity)}%`],
      ]} /></div>}
  </Panel>;
}

function LatestRepair({ data, navigate }: Readonly<{ data: DashboardData; navigate: (path: string) => void }>) {
  const repair = data.incidents?.filter((item) => item.runId === data.overview?.shift?.runId && item.outcome === 'PR_READY')
    .sort((a, b) => (b.events.findLast(({ stage }) => stage === 'PR_READY')?.timestamp ?? b.detectedAtUtc)
      .localeCompare(a.events.findLast(({ stage }) => stage === 'PR_READY')?.timestamp ?? a.detectedAtUtc))[0];
  if (!repair) return null;
  const path = `/incidents/${encodeURIComponent(repair.incidentId)}`;
  return <Panel title="Latest Verified Repair"><p><StatusBadge status="PR_READY" /> {repair.input.target}</p>
    <div className="row"><a href={path} onClick={(event) => { follow(event, path, navigate); }}>Inspect {repair.incidentId}</a>
      <SafeLink url={repair.passport?.nextDeveloperAction.prUrl}>Open pull request reference</SafeLink></div></Panel>;
}

export function OperationsOverviewPage({ data, mode, integrations, integrationError, navigate }: Readonly<{
  data: DashboardData; mode: DashboardMode; integrations: IntegrationsStatus | undefined; integrationError: string | undefined; navigate: (path: string) => void;
}>) {
  const [selected, setSelected] = useState<string>();
  const { overview } = data;
  if (!overview) return <Heading title="Operations Overview" label="01 / Shift operations" />;
  const { shift, kpis, stageDistribution, agentTopology } = overview;
  const agent = agentTopology.find(({ agentId }) => agentId === selected);
  return <><Heading title="Operations Overview" label="01 / Shift operations">Track scans, verified repairs, and the overnight evidence trail.</Heading>
    <Metrics className="metrics--kpi" values={[
      ['Repositories Monitored', kpis.repositoriesMonitored], ['Incidents Detected', kpis.incidentsDetected], ['Successful Repairs', kpis.repairsVerified],
      ['Pull Requests Ready', kpis.prsReady], ['Escalations', kpis.escalations], ['Recovery Events', kpis.recoveriesCount],
      ['Verified Success Rate', !kpis.incidentsDetected || kpis.verifiedSuccessRate === null ? 'N/A' : `${(kpis.verifiedSuccessRate * 100).toFixed(1)}%`],
      ['Average Repair Duration', kpis.averageRepairDurationMs === null ? 'N/A' : duration(kpis.averageRepairDurationMs)],
    ]} />
    <div className="overview-grid"><Coverage shift={shift} mode={mode} /><LatestRepair data={data} navigate={navigate} /></div>
    <Panel title="5-Agent Workflow Pipeline"><AgentPipeline agents={agentTopology} selected={selected} onSelect={setSelected} />
      {agent && <p className="notice">{agent.responsibility} Last action: {agent.lastAction ?? unknown}.</p>}
      <a href="/agents" onClick={(event) => { follow(event, '/agents', navigate); }}>Open Agent Control Room</a>
    </Panel>
    <div className="overview-grid"><IntegrationPanel overview={overview} integrations={integrations} error={integrationError} />
      {kpis.incidentsDetected > 0 && <Panel title="CI / Stage Distribution"><div className="chart"><ResponsiveContainer width="100%" height={210} minWidth={0}>
        <BarChart data={stageDistribution}><CartesianGrid vertical={false} stroke="var(--color-line)" /><XAxis dataKey="stage" tick={{ fill: '#bccbd9', fontSize: 12 }} />
          <YAxis allowDecimals={false} tick={{ fill: '#bccbd9' }} /><Tooltip contentStyle={{ background: '#151e27', color: '#eaf2fa' }} />
          <Bar name="Incidents" dataKey="count" fill="var(--color-signal)" isAnimationActive={false} /></BarChart>
        </ResponsiveContainer></div><Table title="Incidents by stage" headings={['Stage', 'Incidents']}>{stageDistribution.map(({ stage, count }) =>
          <tr key={stage}><td>{stage}</td><td>{count}</td></tr>)}</Table></Panel>}
    </div>
    {kpis.incidentsDetected === 0 && <p className="muted">No incidents recorded for this shift.</p>}
    <ActivityFeed events={overview.recentEvents} mode={mode} shift={shift} />
  </>;
}
