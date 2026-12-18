import { AlertTriangle, CheckCircle2, Database, RotateCcw } from 'lucide-react';
import type { MouseEvent } from 'react';
import type { IncidentDetails, RecoveryView } from '../api/types.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { Heading, Metrics, Panel, Table, duration, time, unknown } from '../components/ui.js';

interface Props {
  data: RecoveryView | undefined;
  incidents: IncidentDetails[] | undefined;
  navigate: (path: string) => void;
}

type Recovery = RecoveryView['recoveries'][number];
type Checkpoint = RecoveryView['checkpoints'][number];
type JournalEntry = RecoveryView['journal'][number];
type TimelineEntry = { at: string; checkpoint: Checkpoint; recovery?: never } | { at: string; recovery: Recovery; checkpoint?: never };

function IncidentLink({ id, navigate }: Readonly<{ id: string; navigate: Props['navigate'] }>) {
  const path = `/incidents/${encodeURIComponent(id)}`;
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    navigate(path);
  };
  return <a href={path} onClick={follow}>{id}</a>;
}

function timelineByIncident(data: RecoveryView) {
  const entries: TimelineEntry[] = [
    ...data.checkpoints.map((checkpoint) => ({ at: checkpoint.createdAtUtc, checkpoint })),
    ...data.recoveries.map((recovery) => ({ at: recovery.detectedAtUtc, recovery })),
  ];
  entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const groups = new Map<string, TimelineEntry[]>();
  for (const entry of entries) {
    const id = entry.checkpoint ? entry.checkpoint.incidentId : entry.recovery.incidentId;
    const group = groups.get(id);
    if (group) group.push(entry);
    else groups.set(id, [entry]);
  }
  return groups;
}

function RecoveryMarker({ recovery }: Readonly<{ recovery: Recovery }>) {
  const duplicates = [...new Set(recovery.duplicatesPrevented)];
  const reconciled = [...new Set(recovery.reconciledEffects)];
  return <>
    <div className="row"><AlertTriangle size={17} className="bad" aria-hidden="true" />
      <strong>Crash interruption: {recovery.interruptedStage}</strong>
      {recovery.mode === 'DEMO' && <StatusBadge status="DEMO" />}
    </div>
    <div className="recovery-resume">
      <div className="row"><RotateCcw size={16} aria-hidden="true" /><strong>Resumed stage: {recovery.resumedStage}</strong></div>
      <dl className="facts">
        <dt>Resumed from checkpoint</dt><dd><code>{recovery.resumedFromCheckpointId ?? unknown}</code></dd>
        <dt>Recovery duration</dt><dd>{duration(recovery.recoveryDurationMs)}</dd>
      </dl>
    </div>
    <div className="recovery-evidence">
      <h4>Duplicates prevented</h4>
      {duplicates.length ? <ul className="row recovery-chips">{duplicates.map((entry) => <li className="badge good" key={entry}>
        <CheckCircle2 size={14} aria-hidden="true" />{entry}
      </li>)}</ul> : <p className="muted">None recorded.</p>}
      <h4>Reconciled side effects</h4>
      {reconciled.length ? <ul className="plain-list">{reconciled.map((entry) => <li key={entry}><code>{entry}</code></li>)}</ul>
        : <p className="muted">None recorded.</p>}
    </div>
  </>;
}

function externalId({ outcome }: JournalEntry) {
  if (outcome !== null && typeof outcome === 'object' && !Array.isArray(outcome)) {
    for (const value of [outcome.externalId, outcome.number]) {
      if (typeof value === 'number' || typeof value === 'string' && value.trim()) return value;
    }
  }
  return unknown;
}

export function RecoveryTimelinePage({ data, incidents, navigate }: Readonly<Props>) {
  const heading = <Heading title="Recovery Timeline" label="04 / Crash recovery">Persisted checkpoints, restart evidence and side-effect reconciliation.</Heading>;
  if (!data) return heading;
  const timeline = timelineByIncident(data);
  const incidentsById = new Map(incidents?.map((incident) => [incident.incidentId, incident]));
  const demoIncidents = new Set(data.recoveries.filter(({ mode }) => mode === 'DEMO').map(({ incidentId }) => incidentId));
  const resumedFrom = new Set(data.recoveries.map(({ resumedFromCheckpointId }) => resumedFromCheckpointId));
  const reconciledKeys = new Set(data.recoveries.flatMap(({ reconciledEffects }) => reconciledEffects ?? []));
  return <>
    {heading}
    <Metrics values={[
      ['Total Recoveries', data.summary.totalRecoveries], ['Duplicates Prevented', data.summary.duplicatesPrevented],
      ['Interrupted Stages', data.summary.interruptedStages], ['Latest Recovery Duration', duration(data.summary.lastRecoveryDurationMs)],
      ['Recovery Log Entries', data.summary.runRecoveryLogCount], ['Pending Side Effects', data.sideEffects.length],
    ]} />
    <Panel title="Checkpoint & Crash-Recovery Timeline">
      {timeline.size === 0 && <p className="muted">No checkpoints or recoveries recorded.</p>}
      {[...timeline].map(([id, entries]) => {
        const incident = incidentsById.get(id);
        return <section className="timeline recovery-timeline" key={id}>
          <header className="recovery-incident row"><h3><IncidentLink id={id} navigate={navigate} /></h3>
            {incident && <span className="muted">{incident.repository}</span>}
            {(incident?.mode === 'DEMO' || demoIncidents.has(id)) && <StatusBadge status="DEMO" />}
          </header>
          <ol className="recovery-events">
            {entries.map(({ at, checkpoint, recovery }, index) => checkpoint
              ? <li className="recovery-event recovery-checkpoint" key={checkpoint.checkpointId}>
                <time dateTime={at}>{time(at)}</time>
                <div className="row"><Database size={16} aria-hidden="true" /><strong>Saved checkpoint: {checkpoint.stage}</strong>
                  {resumedFrom.has(checkpoint.checkpointId) && <span className="badge good">Used to resume</span>}
                </div>
                <p><code>{checkpoint.checkpointId}</code> · Attempt {checkpoint.attempt}</p>
              </li>
              : <li className="recovery-event recovery-interruption" key={`${recovery.runId}:${at}:${String(index)}`}>
                <p className="recovery-restart">Restart recorded: <time dateTime={at}>{time(at)}</time></p>
                <RecoveryMarker recovery={recovery} />
              </li>)}
          </ol>
        </section>;
      })}
    </Panel>
    <Panel title="Side-Effect Idempotency Journal">
      {data.journal.length ? <Table title="Recorded side effects" headings={['Side effect key', 'Incident', 'Operation', 'Status', 'External ID', 'Started at UTC', 'Updated at UTC']}>
        {data.journal.map((entry) => {
          const updated = entry.endedAtUtc ?? entry.startedAtUtc;
          return <tr key={entry.idempotencyKey} className="journal-entry" data-reconciled={reconciledKeys.has(entry.idempotencyKey) || undefined}>
            <td><code>{entry.idempotencyKey}</code></td>
            <td><IncidentLink id={entry.incidentId} navigate={navigate} />{' '}
              {(incidentsById.get(entry.incidentId)?.mode === 'DEMO' || demoIncidents.has(entry.incidentId)) && <StatusBadge status="DEMO" />}
            </td>
            <td><code>{entry.operation}</code></td>
            <td><StatusBadge status={entry.status} />{reconciledKeys.has(entry.idempotencyKey) && <span className="badge good journal-reconciled">Reconciled</span>}</td>
            <td>{externalId(entry)}</td><td><time dateTime={entry.startedAtUtc}>{time(entry.startedAtUtc)}</time></td>
            <td><time dateTime={updated}>{time(updated)}</time></td>
          </tr>;
        })}
      </Table> : <p className="muted">No side effects recorded.</p>}
    </Panel>
  </>;
}
