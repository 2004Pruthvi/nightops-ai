import { useId, useState, type ReactNode } from 'react';
import { api } from '../api/client.js';
import type { ApprovalStatus, IncidentDetails } from '../api/types.js';
import { DiffViewer } from './DiffViewer.js';
import { StatusBadge } from './StatusBadge.js';
import { SafeLink, time } from './ui.js';

const tabs = ['Overview (1–5)', 'Diff & Verification (6–10)', 'Recovery & Next Action (11–12)'];
const questions = ['What failed?', 'When did it fail?', 'What evidence was collected?', 'What was the likely root cause?',
  'Why was this repair selected?', 'Which files changed?', 'What did Tirion produce?', 'What were the tests before?',
  'What were the tests after?', 'What did SonarQube report?', 'Was there an interruption?', 'What should the developer do next?'];
const reviewButtons = [['APPROVED', 'Approve Ready for Human Merge'], ['CHANGES_REQUESTED', 'Request Changes'], ['ESCALATED', 'Escalate']] as const;
const json = (value: unknown) => <pre className="evidence">{JSON.stringify(value, null, 2)}</pre>;

export function Passport({ incident, refresh }: Readonly<{ incident: IncidentDetails; refresh: () => void }>) {
  const id = useId();
  const [active, select] = useState(0);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<ApprovalStatus>();
  const p = incident.passport;
  if (!p) return <p>No Evidence Passport has been recorded for this incident.</p>;
  const { nextDeveloperAction: action, tirionOutput: { unifiedDiff, ...tirion } } = p;
  async function review(status: ApprovalStatus) {
    setBusy(true); setError('');
    try { await api.approval(incident.incidentId, status, note); setSaved(status); setNote(''); refresh(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save review.'); }
    finally { setBusy(false); }
  }
  const answers: ReactNode[][] = [
    [json(p.whatFailed), <p>Failed: {time(p.failedAtUtc)} · Detected: {time(p.detectedAtUtc)}</p>, json(p.evidenceCollected), json(p.rootCause), p.repairSelectionRationale],
    [json(p.changedFiles), <>{json(tirion)}<DiffViewer diff={unifiedDiff} /></>, json(p.testsBefore), json(p.testsAfter), <>{json(p.sonarReport)}<SafeLink url={p.sonarReport.gateUrl}>Open SonarQube quality gate</SafeLink></>],
    [json(p.interruptionHistory), <><StatusBadge status={saved ?? action.humanApprovalStatus} /> <SafeLink url={action.prUrl}>Open pull request</SafeLink>
      <ul>{action.checklist.map((item, index) => <li key={`${item}:${String(index)}`}>{item}</li>)}</ul><h3>Human Review &amp; Approval</h3>
      <p>Changes are local review metadata. NightOps does not merge pull requests.</p>
      <label htmlFor={`${id}-note`}>Review note (optional)</label><textarea id={`${id}-note`} maxLength={1000} value={note} onChange={(event) => { setNote(event.target.value); }} />
      <div className="row">{reviewButtons.map(([status, label]) => <button className="button" type="button" key={status} disabled={busy || !incident.passportPersisted}
        onClick={() => { void review(status); }}>{label}</button>)}</div>{error && <p role="alert">{error}</p>}</>],
  ];
  return <><div role="tablist" aria-label="Evidence Passport questions" className="row">{tabs.map((label, index) => <button type="button" className="button" key={label}
    role="tab" id={`${id}-tab-${String(index)}`} aria-selected={active === index} tabIndex={active === index ? 0 : -1}
    aria-controls={`${id}-panel-${String(index)}`} onClick={() => { select(index); }} onKeyDown={(event) => {
      const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!delta) return;
      event.preventDefault();
      const next = (index + delta + tabs.length) % tabs.length;
      select(next); globalThis.document.getElementById(`${id}-tab-${String(next)}`)?.focus();
    }}>{label}</button>)}</div>
    {answers.map((group, index) => <section key={tabs[index]} role="tabpanel" hidden={active !== index} tabIndex={0}
      id={`${id}-panel-${String(index)}`} aria-labelledby={`${id}-tab-${String(index)}`}>
      {group.map((answer, offset) => { const number = index * 5 + offset; return <section className="question" key={questions[number]}>
        <h3>{number + 1}. {questions[number]}</h3>{answer}</section>; })}
    </section>)}
  </>;
}
