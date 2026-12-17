import { useState } from 'react';
import { api } from '../api/client.js';
import { useResource } from '../api/use-resource.js';
import { Passport } from '../components/Passport.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { Heading, LoadState, Panel, Table, time } from '../components/ui.js';

export function IncidentExplorerPage({ revision, selectedId, refresh }: Readonly<{ revision: number; selectedId: string | undefined; refresh: () => void }>) {
  const { data, error } = useResource(api.incidents, revision);
  const [search, setSearch] = useState('');
  const [severity, setSeverity] = useState('');
  const [outcome, setOutcome] = useState('');
  const [selected, setSelected] = useState(selectedId);
  const incidents = data?.incidents.filter((item) => (!severity || item.severity === severity) && (!outcome || item.outcome === outcome) &&
    `${item.incidentId} ${item.repository} ${item.input.target}`.toLowerCase().includes(search.trim().toLowerCase()));
  const incident = data?.incidents.find((item) => item.incidentId === selected);
  return <><Heading title="Incident Explorer" label="03 / Incident evidence">Inspect verified outcomes, checkpoint evidence, and local human review.</Heading>
    <LoadState error={error} loading={!data} />
    <div className="panel row filters"><label htmlFor="incident-search">Search incidents</label><input id="incident-search" value={search} onChange={(event) => { setSearch(event.target.value); }} />
      <label htmlFor="incident-severity">Severity</label><select id="incident-severity" value={severity} onChange={(event) => { setSeverity(event.target.value); }}>
        <option value="">All severities</option>{['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((value) => <option key={value}>{value}</option>)}</select>
      <label htmlFor="incident-outcome">Outcome</label><select id="incident-outcome" value={outcome} onChange={(event) => { setOutcome(event.target.value); }}>
        <option value="">All outcomes</option>{['PR_READY', 'ESCALATED', 'BLOCKED', 'FAILED'].map((value) => <option key={value}>{value}</option>)}</select>
    </div>
    {incidents && <Panel title="Recorded incidents">{incidents.length ? <Table title="Incident results" headings={['Incident', 'Repository', 'Severity', 'Stage', 'Outcome', 'Attempts', 'Evidence']}>
      {incidents.map((item) => <tr key={item.incidentId}><td>{item.incidentId} {item.mode === 'DEMO' && <StatusBadge status="DEMO" />}</td><td>{item.repository}</td>
        <td><StatusBadge status={item.severity} /></td><td>{item.currentStage}</td><td><StatusBadge status={item.outcome ?? 'IN PROGRESS'} /></td><td>{item.attempt}</td>
        <td><button type="button" className="button" onClick={() => { setSelected(item.incidentId); }}>Inspect {item.incidentId}</button></td></tr>)}
    </Table> : <p>No matching incidents.</p>}</Panel>}
    {incident && <Panel title={`Evidence Passport Inspector · ${incident.incidentId}`}><Passport key={incident.incidentId} incident={incident} refresh={refresh} />
      <details><summary>Recorded incident timeline</summary><ul>{incident.events.map((event, index) => <li key={`${event.timestamp}:${String(index)}`}>
        {time(event.timestamp)} · {event.kind} · {event.result ?? event.stage}</li>)}</ul></details></Panel>}
  </>;
}
