import { useMemo, useState, type MouseEvent } from 'react';
import type { AgentsView, IncidentDetails, RunEventRecord } from '../api/types.js';
import { AgentPipeline } from '../components/AgentPipeline.js';
import { InspectorDialog } from '../components/InspectorDialog.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { Heading, Panel, Table, duration, time, unknown } from '../components/ui.js';

interface Props {
  data: AgentsView | undefined;
  incidents: IncidentDetails[] | undefined;
  navigate: (path: string) => void;
}

type Agent = AgentsView['agents'][number];

function IncidentLink({ id, navigate }: Readonly<{ id: string; navigate: Props['navigate'] }>) {
  const path = `/incidents/${encodeURIComponent(id)}`;
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    navigate(path);
  };
  return <a href={path} onClick={follow}>{id}</a>;
}

function AgentFacts({ agent, navigate }: Readonly<{ agent: Agent; navigate: Props['navigate'] }>) {
  return <dl className="facts">
    <dt>Current incident</dt><dd>{agent.currentIncidentId ? <IncidentLink id={agent.currentIncidentId} navigate={navigate} /> : unknown}</dd>
    <dt>Last action</dt><dd>{agent.lastAction ?? unknown}</dd>
    <dt>Completed tasks</dt><dd>{agent.completedTasksCount}</dd>
    <dt>Retries</dt><dd>{agent.retryCount}</dd>
    <dt>Latest checkpoint</dt><dd><code>{agent.latestCheckpointId ?? unknown}</code></dd>
    <dt>Duration</dt><dd>{duration(agent.lastDurationMs)}</dd>
    <dt>Last recorded update</dt><dd>{agent.lastUpdatedAtUtc ? <time dateTime={agent.lastUpdatedAtUtc}>{time(agent.lastUpdatedAtUtc)}</time> : unknown}</dd>
  </dl>;
}

function AgentInspector({ agent, actions, navigate, close }: Readonly<{
  agent: Agent; actions: ReturnType<typeof useTraceEvidence>['actions']; navigate: Props['navigate']; close: () => void;
}>) {
  return <InspectorDialog title={`Agent Inspector · ${agent.displayName}`} onClose={close}>
    <div className="split"><p className="mono muted">{agent.agentId}</p><StatusBadge status={agent.operationalState} /></div>
    <p>{agent.responsibility}</p>
    <AgentFacts agent={agent} navigate={navigate} />
    <p className="muted">The last update reflects recorded activity; no separate heartbeat is available.</p>
    <section className="inspector-section">
      <h3>Allowed tools</h3>
      {agent.allowedTools.length ? <ul className="plain-list">{agent.allowedTools.map((tool) => <li key={tool}><code>{tool}</code></li>)}</ul>
        : <p className="muted">No tools recorded.</p>}
    </section>
    <section className="inspector-section">
      <h3>Sanitized evidence summaries</h3>
      <dl className="facts">
        <dt>Last input</dt><dd>{agent.lastInputSummary ?? unknown}</dd>
        <dt>Last output</dt><dd>{agent.lastOutputSummary ?? unknown}</dd>
        <dt>Memory hits</dt><dd>{agent.memoryHitsCount}</dd>
      </dl>
    </section>
    <section className="inspector-section">
      <h3>Recorded tool calls and actions</h3>
      {actions.length ? <ol className="plain-list">{actions.map(([key, event]) => <li key={key}>
        <time dateTime={event.timestamp}>{time(event.timestamp)}</time> · {event.action ?? event.kind}
        {event.result && ` · ${event.result}`}{event.checkpointId && <> · <code>{event.checkpointId}</code></>}
        {event.incidentId && <> · <IncidentLink id={event.incidentId} navigate={(path) => { close(); navigate(path); }} /></>}
      </li>)}</ol> : <p className="muted">No tool calls or actions recorded in this view.</p>}
    </section>
    <section className="inspector-section">
      <h3>Evidence references</h3>
      {agent.evidenceRefs.length ? <ul className="plain-list">{agent.evidenceRefs.map((ref) => <li key={ref}><code>{ref}</code></li>)}</ul>
        : <p className="muted">No references recorded.</p>}
    </section>
  </InspectorDialog>;
}

function eventKey(event: RunEventRecord) {
  return JSON.stringify([event.runId, event.incidentId, event.timestamp, event.kind, event.agent, event.checkpointId, event.action, event.stage, event.result]);
}

function useTraceEvidence(data: AgentsView | undefined, incident: IncidentDetails | undefined, id: string) {
  return useMemo(() => {
    const handoffs = (data?.handoffs ?? []).filter((item) => !id || item.incidentId === id)
      .sort((a, b) => Date.parse(a.startedAtUtc) - Date.parse(b.startedAtUtc));
    const events = new Map<string, RunEventRecord>();
    for (const event of data?.recentHandoffActions ?? []) {
      if (event.agent && (!id || event.incidentId === id)) events.set(eventKey(event), event);
    }
    for (const event of incident?.events ?? []) {
      if (event.agent) {
        const scoped = { ...event, incidentId: event.incidentId ?? incident?.incidentId };
        events.set(eventKey(scoped), scoped);
      }
    }
    const actions = [...events].sort(([, a], [, b]) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    const agents = new Set<string>();
    for (const { agent, target } of handoffs) {
      agents.add(agent);
      if (target) agents.add(target);
    }
    for (const { agent } of incident?.agentRuns ?? []) agents.add(agent);
    for (const [, { agent }] of actions) if (agent) agents.add(agent);
    return { handoffs, actions, agents };
  }, [data, incident, id]);
}

export function AgentControlRoomPage({ data, incidents, navigate }: Readonly<Props>) {
  const [selected, setSelected] = useState<string>();
  const [traceId, setTraceId] = useState('');
  const incidentOptions = new Map(incidents?.map((incident) => [incident.incidentId, incident]));
  const ids = new Set([...incidentOptions.keys(), ...data?.handoffs.map(({ incidentId }) => incidentId) ?? []]);
  for (const { incidentId } of data?.recentHandoffActions ?? []) if (incidentId) ids.add(incidentId);
  const activeTrace = ids.has(traceId) ? traceId : '';
  const incident = incidentOptions.get(activeTrace);
  const { handoffs, actions, agents } = useTraceEvidence(data, incident, activeTrace);
  const agent = data?.agents.find(({ agentId }) => agentId === selected);
  return <>
    <Heading title="Agent Control Room" label="02 / Agent observability">Recorded agent actions and checkpoint handoffs for the latest shift.</Heading>
    {data && <>
      <Panel title="5-Agent Workflow Pipeline">
        <div className="agent-trace row">
          <label htmlFor="agent-trace-incident">Trace incident</label>
          <select id="agent-trace-incident" value={activeTrace} disabled={!ids.size} onChange={(event) => { setTraceId(event.target.value); }}>
            <option value="">All incidents</option>
            {[...ids].map((id) => <option key={id} value={id}>{id}{incidentOptions.get(id)?.mode === 'DEMO' ? ' (DEMO)' : ''}</option>)}
          </select>
          {activeTrace && <><button className="button" type="button" onClick={() => { setTraceId(''); }}>Clear trace</button>
            <IncidentLink id={activeTrace} navigate={navigate} />
            {incident?.mode === 'DEMO' && <StatusBadge status="DEMO" />}</>}
        </div>
        <AgentPipeline agents={data.agents} selected={agent?.agentId} onSelect={setSelected} {...(activeTrace ? { traced: agents } : {})} />
        {activeTrace && <p className="agent-trace-summary muted" role="status">
          {agents.size ? `Highlighting recorded agents for ${activeTrace}.` : `No agent activity recorded for ${activeTrace}.`}
        </p>}
      </Panel>
      <div className="agent-grid">{data.agents.map((entry) => <article className="panel agent-card" key={entry.agentId}
        data-traced={Boolean(activeTrace && agents.has(entry.agentId)) || undefined}>
        <div className="split"><h2>{entry.displayName}</h2><StatusBadge status={entry.operationalState} /></div>
        <p className="mono muted">{entry.agentId}</p><p>{entry.responsibility}</p>
        <AgentFacts agent={entry} navigate={navigate} />
        <button className="button agent-inspect" type="button" aria-haspopup="dialog" onClick={() => { setSelected(entry.agentId); }}>
          Inspect {entry.displayName}
        </button>
      </article>)}</div>
      <Panel title="Recorded Agent Handoffs">
        {handoffs.length ? <Table title="Agent handoffs in chronological order" headings={['Started at UTC', 'Agent → Target', 'Incident', 'Stage', 'Checkpoint', 'Duration', 'Status']}>
          {handoffs.map((handoff) => <tr key={handoff.runtimeRunId}>
            <td><time dateTime={handoff.startedAtUtc}>{time(handoff.startedAtUtc)}</time></td><td>{handoff.agent} → {handoff.target ?? unknown}</td>
            <td><IncidentLink id={handoff.incidentId} navigate={navigate} /></td><td>{handoff.stage ?? unknown}</td><td><code>{handoff.checkpointId}</code></td>
            <td>{duration(handoff.durationMs)}</td><td><StatusBadge status={handoff.status} /></td>
          </tr>)}
        </Table> : <p className="muted">No agent handoffs recorded{activeTrace ? ' for this incident' : ''}.</p>}
        {actions.length > 0 && <details open={activeTrace ? true : undefined}><summary>{activeTrace ? 'Recorded incident agent actions' : 'Recent run-log agent actions'}</summary>
          <ol className="plain-list agent-actions">
            {actions.map(([key, item]) => <li key={key}>
              <time dateTime={item.timestamp}>{time(item.timestamp)}</time> · <strong>{item.agent}</strong> · {item.action ?? item.kind}
              {item.stage && ` · ${item.stage}`}{item.result && ` · ${item.result}`}
            </li>)}
          </ol>
        </details>}
      </Panel>
      {agent && <AgentInspector agent={agent} actions={actions.filter(([, event]) => event.agent === agent.agentId)}
        navigate={navigate} close={() => { setSelected(undefined); }} />}
    </>}
  </>;
}
