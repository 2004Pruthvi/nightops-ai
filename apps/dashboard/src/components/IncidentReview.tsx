import { useId, useRef, useState } from 'react';
import type { ApprovalStatus, IncidentDetails } from '../api/types.js';
import type { IncidentMode, ReviewIncident } from './IncidentInvestigation.js';
import { StatusBadge } from './StatusBadge.js';
import { SafeLink, time, unknown } from './ui.js';

const buttons = [['APPROVED', 'Approve Ready for Human Merge'], ['CHANGES_REQUESTED', 'Request Changes'], ['ESCALATED', 'Escalate']] as const;
const reviewNotePrefix = 'Human review note: ';

export function lastHumanReview(incident: IncidentDetails) {
  return incident.events.reduce<IncidentDetails['events'][number] | undefined>((latest, event) =>
    event.kind === 'human.approval_updated' && (!latest || Date.parse(event.timestamp) >= Date.parse(latest.timestamp)) ? event : latest, undefined);
}

export function IncidentReview({ incident, mode, review }: Readonly<{ incident: IncidentDetails; mode: IncidentMode; review: ReviewIncident }>) {
  const id = useId();
  const guard = useRef(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<{ status: ApprovalStatus; previousTimestamp: string | undefined }>();
  const action = incident.passport?.nextDeveloperAction;
  const last = lastHumanReview(incident);
  const timestamp = last?.timestamp;
  const status = saved && saved.previousTimestamp === timestamp ? saved.status : action?.humanApprovalStatus;
  const disabledReason = mode === 'REPLAY' ? 'Replay is read-only. Human review cannot be changed.'
    : !action || !incident.passportPersisted ? 'Wait for a persisted Evidence Passport before reviewing this incident.' : null;
  const disabled = busy || disabledReason !== null;
  const persistedNote = action?.checklist.find((line) => line.startsWith(reviewNotePrefix));
  async function submit(next: ApprovalStatus) {
    if (disabledReason || guard.current) return;
    guard.current = true;
    setBusy(true); setError('');
    try {
      await review(incident.incidentId, next, note.trim());
      setSaved({ status: next, previousTimestamp: timestamp }); setNote('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save review.');
    } finally {
      guard.current = false; setBusy(false);
    }
  }
  return <section className="incident-stack incident-review">
    <h3>Human Review &amp; Approval</h3>
    <p>Review decisions are local metadata only. NightOps never auto-merges pull requests and these controls do not change GitHub PR state.</p>
    <div className="row"><strong>Approval status:</strong> {status ? <StatusBadge status={status} /> : <span>{unknown}</span>}</div>
    {timestamp && <p>Last local decision: <time dateTime={timestamp}>{time(timestamp)}</time></p>}
    {persistedNote && <p>{persistedNote}</p>}
    {action?.checklist.length ? <><h4>Developer checklist</h4><ul className="plain-list">
      {action.checklist.filter((line) => !line.startsWith(reviewNotePrefix)).map((line, index) => <li key={index}>{line}</li>)}
    </ul></> : null}
    {action && <div className="row"><span>PR state: {action.prState}</span><SafeLink url={action.prUrl}>Open pull request</SafeLink></div>}
    {disabledReason && <p className="notice" id={`${id}-reason`}>{disabledReason}</p>}
    <div aria-describedby={disabledReason ? `${id}-reason` : undefined} aria-busy={busy} role="group" aria-label="Local review actions">
      <label htmlFor={`${id}-note`}>Review note (optional)</label><textarea id={`${id}-note`} maxLength={1000} value={note} disabled={disabled}
        onChange={(event) => { setNote(event.target.value); }} />
      <div className="row">{buttons.map(([next, label]) => <button type="button" className="button" key={next} disabled={disabled}
        onClick={() => { void submit(next); }}>{label}</button>)}</div>
    </div>
    {error && <p role="alert" className="notice error">{error}</p>}
    <p role="status">{busy ? 'Saving local review…' : saved && !error ? 'Local review saved.' : ''}</p>
  </section>;
}
