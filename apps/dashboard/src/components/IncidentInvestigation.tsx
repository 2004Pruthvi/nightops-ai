import { useId, useState, type KeyboardEvent } from 'react';
import type { ApprovalStatus, IncidentDetails } from '../api/types.js';
import { DiffViewer } from './DiffViewer.js';
import { IncidentReview, lastHumanReview } from './IncidentReview.js';
import { IncidentSonar, IncidentVerification } from './IncidentVerification.js';
import { Passport } from './Passport.js';
import { StatusBadge } from './StatusBadge.js';
import { Table, duration, time, unknown } from './ui.js';

export type IncidentMode = 'LIVE' | 'DEMO' | 'REPLAY';
export type ReviewIncident = (id: string, status: ApprovalStatus, note: string) => Promise<void>;
type IncidentProps = Readonly<{ incident: IncidentDetails }>;

const tabs = ['Overview', 'Root Cause', 'Agent Activity', 'Code Changes', 'Verification', 'SonarQube', 'Evidence Passport', 'Recovery', 'Human Review'] as const;
type Tab = typeof tabs[number];

function Overview({ incident }: IncidentProps) {
  const { input, passport, outcome, severity, detectedAtUtc } = incident;
  return <section className="incident-stack">
    <div className="row"><h3>Incident overview</h3><StatusBadge status={severity} /><StatusBadge status={outcome ?? 'IN PROGRESS'} /></div>
    <p>{passport?.whatFailed.summary ?? input.target}</p>
    <dl className="facts">
      <dt>Repository</dt><dd>{incident.repository}</dd><dt>Run ID</dt><dd><code>{incident.runId}</code></dd>
      <dt>Failure category</dt><dd>{incident.failureCategory.replaceAll('_', ' ')}</dd><dt>Current stage</dt><dd>{incident.currentStage.replaceAll('_', ' ')}</dd>
      <dt>Attempt</dt><dd>{incident.attempt}</dd><dt>Source commit</dt><dd><code>{incident.commitSha}</code></dd>
      <dt>Workflow</dt><dd>{passport?.whatFailed.workflowName ?? input.workflowName ?? unknown}</dd>
      <dt>Failed job</dt><dd>{passport?.whatFailed.failedJobName ?? input.failedJobName ?? unknown}</dd>
      <dt>GitHub workflow run ID</dt><dd>{passport?.whatFailed.workflowRunId ?? input.workflowRunId ?? unknown}</dd>
      <dt>Failed (UTC)</dt><dd>{time(passport?.failedAtUtc ?? input.failedAtUtc)}</dd><dt>Detected (UTC)</dt><dd>{time(detectedAtUtc)}</dd>
      <dt>SonarQube issue keys</dt><dd>{incident.sonarIssueKeys.length ? incident.sonarIssueKeys.join(', ') : unknown}</dd>
    </dl>
    <h4>Recorded evidence excerpts</h4>
    {incident.sanitizedEvidence.length ? incident.sanitizedEvidence.map((excerpt, index) => <pre className="evidence"
      aria-label={`Incident evidence excerpt ${String(index + 1)}`} key={index}>{excerpt}</pre>) : <p>{unknown}</p>}
  </section>;
}

function RootCause({ incident }: IncidentProps) {
  const { plan, passport } = incident;
  const root = passport?.rootCause;
  const citations = root?.citations ?? plan?.evidenceCitations ?? [];
  const confidence = root?.score ?? plan?.confidence;
  const level = root?.confidence ?? (confidence === undefined ? undefined : confidence < 0.7 ? 'low' : confidence < 0.85 ? 'medium' : 'high');
  const remedies = plan?.remediationPlan;
  return <section className="incident-stack">
    <h3>Probable root cause</h3>
    {level && <p><span className="badge warn">AI Assessment</span> · {level} confidence{confidence === undefined ? '' : ` (${confidence.toLocaleString(undefined, { style: 'percent' })})`}. Not a confirmed fact.</p>}
    <p>{root?.summary ?? plan?.probableRootCause ?? 'No root cause was recorded.'}</p>
    {citations.length > 0 && <><h4>Evidence citations</h4><ul className="plain-list">{citations.map(({ file, line, excerpt }, index) =>
      <li key={index}><code>{file}{line === undefined ? '' : `:${String(line)}`}</code><p>{excerpt}</p></li>)}</ul></>}
    {plan && <p>Repair eligibility: <StatusBadge status={plan.repairEligibility} />{plan.escalationReason && <> · {plan.escalationReason}</>}</p>}
    {passport?.repairSelectionRationale && <p>Repair selection: {passport.repairSelectionRationale}</p>}
    {remedies && <dl className="facts"><dt>Target files</dt><dd>{remedies.targetFiles.join(', ') || unknown}</dd>
      <dt>Expected checks</dt><dd>{remedies.expectedChecks.join(', ') || unknown}</dd>
      <dt>Constraints</dt><dd>{remedies.constraints.join(', ') || unknown}</dd>
      <dt>Protected paths</dt><dd>{remedies.doNotTouch.join(', ') || unknown}</dd>
      <dt>Related memories</dt><dd>{plan.similarMemoryIds.join(', ') || unknown}</dd></dl>}
  </section>;
}

function AgentActivity({ incident }: IncidentProps) {
  const handoffs = incident.passport?.agentHandoffTimeline ?? [];
  const runs = incident.agentRuns.length ? incident.agentRuns.map((run) => ({ ...run,
    stage: incident.checkpoints.find(({ checkpointId }) => checkpointId === run.checkpointId)?.currentStage,
  })) : handoffs.map((handoff, index) => ({ ...handoff, runtimeRunId: `${handoff.checkpointId}:${String(index)}` }));
  const events = [...incident.events].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  return <section className="incident-stack"><h3>Agent activity and recorded timeline</h3>
    {runs.length ? <Table title="Recorded agent runs" headings={['Agent', 'Status', 'Stage', 'Checkpoint', 'Started UTC', 'Ended UTC']}>
      {runs.map(({ runtimeRunId, checkpointId, stage, agent, status, startedAtUtc, endedAtUtc }) => <tr key={runtimeRunId}>
        <th scope="row">{agent}</th><td><StatusBadge status={status} /></td><td>{stage ?? unknown}</td><td><code>{checkpointId}</code></td>
        <td>{time(startedAtUtc)}</td><td>{time(endedAtUtc)}</td></tr>)}
    </Table> : <p>No agent runs recorded.</p>}
    {events.length ? <ol className="timeline">{events.map((event, index) => <li key={`${event.timestamp}:${String(index)}`}>
      <time dateTime={event.timestamp}>{time(event.timestamp)}</time><strong>{event.kind}</strong>
      <p>{[event.agent, event.stage, event.action, event.result].filter(Boolean).join(' · ') || unknown}</p>
      {event.checkpointId && <p>Checkpoint: <code>{event.checkpointId}</code></p>}
      {event.durationMs !== undefined && <p>Duration: {duration(event.durationMs)}</p>}
      {event.error && <p className="error">{event.error}</p>}
      {event.evidenceRefs?.length ? <p>Evidence references: {event.evidenceRefs.join(', ')}</p> : null}
    </li>)}</ol> : <p>No incident timeline events recorded.</p>}
  </section>;
}

function CodeChanges({ incident }: IncidentProps) {
  const patch = incident.repairPatch?.attempt === incident.attempt ? incident.repairPatch : undefined;
  const output = incident.passport?.tirionOutput;
  const files = patch?.changedFiles ?? incident.passport?.changedFiles ?? [];
  const diff = patch?.unifiedDiff ?? output?.unifiedDiff ?? null;
  const summary = patch?.tirionSummary ?? output?.summary;
  return <section className="incident-stack"><h3>Code changes</h3>
    {summary && <p>{summary}</p>}
    {patch || output ? <dl className="facts">
      <dt>Tirion session</dt><dd><code>{patch?.tirionSessionId ?? output?.sessionId ?? unknown}</code></dd>
      <dt>Branch</dt><dd><code>{patch?.branchName ?? output?.branchName ?? unknown}</code></dd>
      <dt>Before commit</dt><dd><code>{patch?.beforeCommitSha ?? output?.beforeCommitSha ?? unknown}</code></dd>
      <dt>After commit</dt><dd><code>{patch?.afterCommitSha ?? output?.afterCommitSha ?? unknown}</code></dd>
    </dl> : null}
    {files.length > 0 && <Table title="Recorded changed files" headings={['Path', 'Insertions', 'Deletions']}>
      {files.map(({ path, insertions, deletions }) => <tr key={path}><th scope="row"><code>{path}</code></th>
        <td>+{insertions}</td><td>−{deletions}</td></tr>)}
    </Table>}
    <DiffViewer diff={diff} />
  </section>;
}

function IncidentRecovery({ incident }: IncidentProps) {
  const groups = incident.recoveryEvents.length ? incident.recoveryEvents.map((event) => ({ ...event, resumed: event.resumedStage,
    effects: event.reconciledEffects ?? [],
  })) : (incident.passport?.interruptionHistory.events ?? []).map((event) => ({ ...event, resumed: undefined, effects: [] }));
  const items = [
    ...incident.checkpoints.map((checkpoint) => ({ at: checkpoint.createdAtUtc, key: `checkpoint:${checkpoint.checkpointId}`,
      body: <><strong>Checkpoint saved · {checkpoint.currentStage}</strong><p><code>{checkpoint.checkpointId}</code> · Attempt {checkpoint.attempt}</p></>,
    })),
    ...groups.map((event, index) => ({ at: event.detectedAtUtc, key: `recovery:${String(index)}`,
      body: <><strong>Crash interruption: {event.interruptedStage}</strong><p>Restart recorded · {duration(event.recoveryDurationMs)}</p>
        <p>Resumed stage: {event.resumed ?? unknown} · Checkpoint: <code>{event.resumedFromCheckpointId ?? unknown}</code></p>
        {event.duplicatesPrevented.length > 0 && <p>Duplicates prevented: {event.duplicatesPrevented.join(', ')}</p>}
        {event.effects.length > 0 && <p>Reconciled side effects: {event.effects.join(', ')}</p>}
      </>,
    })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return <section className="incident-stack"><h3>Checkpoints and crash recovery</h3>
    {!groups.length && <p>No interruption or restart recorded for this incident.</p>}
    {items.length ? <ol className="timeline">{items.map(({ at, key, body }) => <li key={key}><time dateTime={at}>{time(at)}</time>{body}</li>)}</ol>
      : <p>No checkpoints recorded.</p>}
  </section>;
}

export function IncidentInvestigation({ incident, initialTab, mode, review }: Readonly<{
  incident: IncidentDetails; initialTab: string | undefined; mode: IncidentMode; review: ReviewIncident;
}>) {
  const id = useId();
  const [active, setActive] = useState<Tab>(() => tabs.find((label) => label.toLowerCase() === initialTab?.trim().toLowerCase()) ?? 'Overview');
  const tabId = (index: number) => `${id}-incident-tab-${String(index)}`;
  const panelId = (index: number) => `${id}-incident-panel-${String(index)}`;
  function keydown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : null;
    if (next === null) return;
    const label = tabs[next];
    if (!label) return;
    event.preventDefault();
    setActive(label);
    globalThis.document.getElementById(tabId(next))?.focus();
  }
  const panels = {
    Overview: <Overview incident={incident} />,
    'Root Cause': <RootCause incident={incident} />,
    'Agent Activity': <AgentActivity incident={incident} />,
    'Code Changes': <CodeChanges incident={incident} />,
    Verification: <IncidentVerification incident={incident} />,
    SonarQube: <IncidentSonar incident={incident} />,
    'Evidence Passport': <Passport passport={incident.passport} humanDecision={Boolean(lastHumanReview(incident))} />,
    Recovery: <IncidentRecovery incident={incident} />,
    'Human Review': <IncidentReview incident={incident} mode={mode} review={review} />,
  };
  return <div className="incident-investigation">
    <div className="row incident-meta"><StatusBadge status={mode} />{mode !== 'DEMO' && incident.mode === 'DEMO' && <StatusBadge status="DEMO" />}
      <span>{incident.repository}</span><StatusBadge status={incident.currentStage} /></div>
    <div role="tablist" aria-label="Incident investigation" aria-orientation="horizontal" className="incident-tablist flex flex-nowrap overflow-x-auto">
      {tabs.map((label, index) => <button type="button" role="tab" className="incident-tab shrink-0 whitespace-nowrap" key={label} id={tabId(index)} aria-controls={panelId(index)}
        aria-selected={active === label} tabIndex={active === label ? 0 : -1} onClick={() => { setActive(label); }}
        onKeyDown={(event) => { keydown(event, index); }}>{label}</button>)}
    </div>
    {tabs.map((label, index) => <section role="tabpanel" className="incident-tabpanel" id={panelId(index)} aria-labelledby={tabId(index)}
      tabIndex={0} hidden={active !== label} key={label}>{(active === label || label === 'Human Review') && panels[label]}</section>)}
  </div>;
}
