import type { ReactNode } from 'react';
import { api } from '../api/client.js';
import { useResource } from '../api/use-resource.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { Heading, LoadState, Panel, SafeLink, duration, time, unknown } from '../components/ui.js';

interface ReportEntry { key: string; content: ReactNode }

function ReportList({ title, entries }: Readonly<{ title: string; entries: ReportEntry[] }>) {
  return <Panel title={title}>{entries.length ? <ul className="plain-list">{entries.map(({ key, content }) => <li key={key}>{content}</li>)}</ul> : <p>None recorded.</p>}</Panel>;
}

export function MorningReportPage({ revision }: Readonly<{ revision: number }>) {
  const { data, error } = useResource(api.report, revision);
  const report = data?.report;
  const validation = data?.evidenceValidation;
  return <><Heading title="Good morning, Pruthvi. Here is what happened while you were asleep." label="05 / Morning report" />
    <LoadState error={error} loading={!data} />
    {data && !report && <p>No morning report recorded yet.</p>}
    {report && <><div className="row"><StatusBadge status={report.mode} />{report.mode === 'DEMO' && <strong className="warn">DEMO MODE · Simulated report</strong>}
      {(['md', 'json', 'html'] as const).map((format) => <a className="button" key={format} href={`/api/morning-report/export?format=${format}`}>Export {format === 'md' ? 'Markdown' : format.toUpperCase()}</a>)}
    </div><Panel title="Overnight Summary"><p>Overnight Execution Duration: {duration(report.durationMs)} · {time(report.startedAtUtc)} → {time(report.endedAtUtc)}</p>
      <p>Evidence Validation: {validation ? validation.valid ? 'Valid' : 'Invalid' : unknown}
        {validation && ` · ${validation.meetsMinimumSixHours ? 'Six-hour minimum met' : 'Six-hour minimum not met'}`}</p>
      {validation?.errors.map((item) => <p key={item}>{item}</p>)}<p>{report.counts.totalIncidents} incidents · {report.counts.fixedIncidents} verified repairs · {report.counts.recoveryEvents} recoveries</p>
    </Panel>
    <ReportList title="What We Fixed" entries={report.fixedIncidents.map((item) => ({ key: item.incidentId,
      content: `${item.incidentId} · ${item.failure} · ${item.rootCause.summary}` }))} />
    <ReportList title="What We Could Not Fix" entries={report.unresolvedIncidents.map((item) => ({ key: item.incidentId,
      content: `${item.incidentId} · ${item.failure} · ${item.outcomeStage} · ${item.rootCause.summary}` }))} />
    <ReportList title="What Needs Your Attention" entries={[
      ...report.inProgressIncidents.map((item) => ({ key: item.incidentId, content: `${item.incidentId} · ${item.currentStage}` })),
      ...[...report.fixedIncidents, ...report.unresolvedIncidents].filter((item) => item.action.humanApprovalStatus !== 'APPROVED')
        .map((item) => ({ key: item.incidentId, content: `${item.incidentId} · ${item.action.humanApprovalStatus}` })),
    ]} />
    <ReportList title="Quality Gate Results" entries={report.qualityGates.map((item) => ({ key: item.incidentId,
      content: <>{item.incidentId} · {item.status ?? unknown} · {item.notes} <SafeLink url={item.gateUrl}>Open gate</SafeLink></> }))} />
    <ReportList title="Recovery Events" entries={report.recoveryEvents.map((item) => ({
      key: `${item.runId}:${item.incidentId}:${item.detectedAtUtc}:${item.resumedFromCheckpointId ?? item.resumedStage}`,
      content: `${item.incidentId} · ${item.interruptedStage} → ${item.resumedStage} · ${time(item.detectedAtUtc)}`,
    }))} />
    <ReportList title="Pull Requests Ready for Review" entries={report.readyPullRequests.map((item) => ({ key: item.incidentId,
      content: <>{item.repository} #{item.number} <SafeLink url={item.url}>Open pull request</SafeLink></> }))} />
    <ReportList title="Next Recommended Actions" entries={report.nextRecommendedActions.flatMap(({ incidentId, checklist }) =>
      Array.from(new Set(checklist), (action) => ({ key: `${incidentId}:${action}`, content: `${incidentId} · ${action}` })))} /></>}
  </>;
}
