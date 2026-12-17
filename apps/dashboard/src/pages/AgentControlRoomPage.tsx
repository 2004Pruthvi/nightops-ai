import { api } from '../api/client.js';
import { useResource } from '../api/use-resource.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { Heading, LoadState, Panel, Table, duration, time, unknown } from '../components/ui.js';

export function AgentControlRoomPage({ revision }: Readonly<{ revision: number }>) {
  const { data, error } = useResource(api.agents, revision);
  return <><Heading title="Agent Control Room" label="02 / Agent observability">Recorded agent actions and checkpoint handoffs for the latest shift.</Heading>
    <LoadState error={error} loading={!data} />
    {data && <><div className="agent-grid">{data.agents.map((agent) => <article className="panel agent-card" key={agent.agentId}>
      <div className="split"><h2>{agent.displayName}</h2><StatusBadge status={agent.status} /></div>
      <p className="mono muted">{agent.agentId}</p><p>{agent.responsibility}</p>
      <dl className="facts"><dt>Current incident</dt><dd>{agent.currentIncidentId ? <a href={`/incidents/${agent.currentIncidentId}`}>{agent.currentIncidentId}</a> : unknown}</dd>
        <dt>Last action</dt><dd>{agent.lastAction ?? unknown}</dd><dt>Completed tasks</dt><dd>{agent.completedTasksCount}</dd>
        <dt>Latest checkpoint</dt><dd>{agent.latestCheckpointId ?? unknown}</dd><dt>Duration</dt><dd>{duration(agent.lastDurationMs)}</dd>
        <dt>Last updated</dt><dd>{time(agent.lastUpdatedAtUtc)}</dd></dl>
    </article>)}</div>
    <Panel title="Recorded Agent Handoffs">
      {data.handoffs.length ? <Table title="Agent handoffs in chronological order" headings={['Agent → Target', 'Incident', 'Stage', 'Checkpoint', 'Duration', 'Status']}>
        {data.handoffs.map((handoff) => <tr key={handoff.runtimeRunId}><td>{handoff.agent} → {handoff.target ?? unknown}</td>
          <td><a href={`/incidents/${handoff.incidentId}`}>{handoff.incidentId}</a></td><td>{handoff.stage ?? unknown}</td><td>{handoff.checkpointId}</td>
          <td>{duration(handoff.durationMs)}</td><td><StatusBadge status={handoff.status} /></td></tr>)}
      </Table> : <p className="muted">No agent handoffs recorded.</p>}
      {data.recentHandoffActions.length > 0 && <details><summary>Recent run-log agent actions</summary><ul className="plain-list">
        {data.recentHandoffActions.map((item, index) => <li key={`${item.timestamp}:${String(index)}`}>{time(item.timestamp)} · {item.agent} · {item.action ?? item.kind}</li>)}
      </ul></details>}
    </Panel></>}
  </>;
}
