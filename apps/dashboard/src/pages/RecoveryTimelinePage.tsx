import { api } from '../api/client.js';
import { useResource } from '../api/use-resource.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { Heading, LoadState, Metrics, Panel, Table, duration, time, unknown } from '../components/ui.js';

export function RecoveryTimelinePage({ revision }: Readonly<{ revision: number }>) {
  const { data, error } = useResource(api.recovery, revision);
  const ids = new Set([...data?.checkpoints.map((item) => item.incidentId) ?? [], ...data?.recoveries.map((item) => item.incidentId) ?? []]);
  return <><Heading title="Recovery Timeline" label="04 / Crash recovery">Persisted checkpoints, restart evidence and side-effect reconciliation.</Heading>
    <LoadState error={error} loading={!data} />
    {data && <><Metrics values={[
      ['Total Recoveries', data.summary.totalRecoveries], ['Duplicates Prevented', data.summary.duplicatesPrevented],
      ['Interrupted Stages', data.summary.interruptedStages], ['Latest Recovery Duration', duration(data.summary.lastRecoveryDurationMs)],
    ]} />
    <Panel title="Checkpoint & Crash-Recovery Timeline">
      {!ids.size && <p>No checkpoints or recoveries recorded.</p>}
      {[...ids].map((id) => {
        const checkpoints = data.checkpoints.filter((item) => item.incidentId === id).map((item) => ({ at: item.createdAtUtc,
          content: <>Saved {item.stage} · <code>{item.checkpointId}</code> · attempt {item.attempt}</>, key: item.checkpointId }));
        const recoveries = data.recoveries.filter((item) => item.incidentId === id).map((item, index) => ({ at: item.detectedAtUtc,
          key: `${item.detectedAtUtc}:${String(index)}`, content: <><strong>Crash interruption:</strong> {item.interruptedStage} · Restart recorded: {time(item.detectedAtUtc)}
            <br />Resumed stage: {item.resumedStage} · {duration(item.recoveryDurationMs)} · {item.resumedFromCheckpointId ?? unknown}
            {item.mode === 'DEMO' && <StatusBadge status="DEMO" />}<div className="row">{item.duplicatesPrevented.map((entry) => <span key={entry} className="badge good">✓ {entry}</span>)}</div></> }));
        return <section className="timeline" key={id}><h3><a href={`/incidents/${id}`}>{id}</a></h3><ol>
          {[...checkpoints, ...recoveries].sort((a, b) => a.at.localeCompare(b.at)).map((item) => <li key={item.key}><time>{time(item.at)}</time>{item.content}</li>)}
        </ol></section>;
      })}
    </Panel>
    <Panel title="Side-Effect Idempotency Journal">{data.journal.length ? <Table title="Recorded side effects" headings={['Side effect key', 'Status', 'External ID', 'Updated at UTC']}>
      {data.journal.map((item) => { const outcome = item.outcome; const external = outcome && typeof outcome === 'object' && !Array.isArray(outcome) ? outcome.externalId ?? outcome.number : null;
        return <tr key={item.idempotencyKey}><td>{item.idempotencyKey}</td><td><StatusBadge status={item.status} /></td>
          <td>{typeof external === 'string' || typeof external === 'number' ? external : unknown}</td><td>{time(item.endedAtUtc ?? item.startedAtUtc)}</td></tr>; })}
    </Table> : <p>No side effects recorded.</p>}</Panel></>}
  </>;
}
