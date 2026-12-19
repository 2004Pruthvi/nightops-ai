import { useId, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { DashboardMode, MorningReportView } from '../api/types.js';
import { Heading, Metrics, Panel, SafeLink, Table, duration, time, unknown } from '../components/ui.js';
import { downloadReport, executiveSummary, reportFormats, type ReportFormat } from './morning-report-export.js';
import { describeValidation, noAutoMerge, outcomeCounts, prioritizedActions, qualityGateCounts, reportElapsed, reportMetrics,
  measuredFacts, monitoringFacts, regressionFacts, regressionResult, reportSource, type Report, type ReportCount, type ReportValidation } from './morning-report-model.js';

interface ReportProps { report: Report; validation: ReportValidation; mode: DashboardMode }
interface ReportEntry { key: string; content: ReactNode }

function ReportList({ title, entries }: Readonly<{ title: string; entries: ReportEntry[] }>) {
  return <Panel title={title}>{entries.length ? <ul className="plain-list">{entries.map(({ key, content }) => <li key={key}>{content}</li>)}</ul>
    : <p className="muted">None recorded.</p>}</Panel>;
}

function ReportToolbar(snapshot: Readonly<ReportProps>) {
  const [feedback, setFeedback] = useState('');
  const [fallback, setFallback] = useState('');
  async function copy() {
    const summary = executiveSummary(snapshot);
    try {
      await navigator.clipboard.writeText(summary);
      setFallback('');
      setFeedback('Executive summary copied.');
    } catch {
      setFallback(summary);
      setFeedback('Clipboard unavailable. Select and copy the executive summary below.');
    }
  }
  function download(format: ReportFormat) {
    try { downloadReport(snapshot, format); setFeedback(''); }
    catch { setFeedback('Could not download the file. Try again or use Print to PDF.'); }
  }
  return <div className="report-toolbar print-hide">
    <div className="row">
      <button type="button" className="button" onClick={() => { void copy(); }}>Copy Executive Summary</button>
      {(['md', 'json', 'html'] as const).map((format) => <button type="button" className="button" key={format}
        onClick={() => { download(format); }}>Export {reportFormats[format]}</button>)}
      <button type="button" className="button" onClick={() => { window.print(); }}>Print to PDF</button>
    </div>
    <p className="muted" role="status">{feedback}</p>
    {fallback && <label className="report-copy-fallback">Executive summary <textarea readOnly value={fallback} rows={8}
      onFocus={(event) => { event.currentTarget.select(); }} /></label>}
  </div>;
}

function Estimate({ repairs }: Readonly<{ repairs: number }>) {
  const id = useId();
  const [minutesPerRepair, setMinutesPerRepair] = useState('60');
  const minutes = minutesPerRepair.trim() ? Number(minutesPerRepair) : Number.NaN;
  const valid = Number.isInteger(minutes) && minutes >= 0 && minutes <= 1_440;
  const hours = valid ? new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(repairs * minutes / 60) : '—';
  return <Panel title="Optional What-If Calculator (Assumption Only — Not Measured Savings)">
    <div className="row report-calculator print-hide"><label htmlFor={id}>Minutes per verified repair</label>
      <input id={id} type="number" min={0} max={1_440} step={1} value={minutesPerRepair} aria-invalid={!valid}
        aria-describedby={`${id}-help`} onChange={(event) => { setMinutesPerRepair(event.currentTarget.value); }} /></div>
    <p id={`${id}-help`} className="muted print-hide">Enter a whole number from 0 to 1,440. The default is an assumption, not a measured baseline.</p>
    <p><strong>Estimated hours saved: </strong><output htmlFor={id}>{hours}</output></p>
    <p className="muted">Formula: verified repairs × assumed minutes per repair ÷ 60.
      {valid && ` (${String(repairs)} × ${String(minutes)} ÷ 60)`} This is an estimate, not measured labor savings.</p>
  </Panel>;
}

function ReportChart({ title, data, color, empty }: Readonly<{ title: string; data: ReportCount[]; color: string; empty: string }>) {
  return <Panel title={title}>
    {data.length ? <>
      <div className="chart report-chart print-hide" aria-hidden="true"><ResponsiveContainer width="100%" height={220} minWidth={0}>
        <BarChart data={data} layout="vertical" accessibilityLayer={false}>
          <CartesianGrid horizontal={false} stroke="var(--color-line)" />
          <XAxis type="number" allowDecimals={false} tick={{ fill: '#bccbd9' }} />
          <YAxis type="category" dataKey="stage" width={105} tick={{ fill: '#bccbd9', fontSize: 12 }} />
          <Tooltip cursor={{ fill: '#263340' }} contentStyle={{ background: '#151e27', color: '#eaf2fa' }} />
          <Bar name="Count" dataKey="count" fill={color} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer></div>
      <Table title={`${title} data`} headings={['Category', 'Count']}>
        {data.map(({ stage, count }) => <tr key={stage}><th scope="row">{stage}</th><td>{count}</td></tr>)}
      </Table>
    </> : <p className="muted">{empty}</p>}
  </Panel>;
}

function ActionList({ report }: Readonly<{ report: Report }>) {
  return <Panel title="Prioritized Action List">
    <p className="muted">Next Recommended Actions from the recorded workflow and human review status.</p>
    <div className="report-priority-grid">{prioritizedActions(report).map(({ key, title, description, entries }) =>
      <section className={`report-priority report-priority--${key}`} key={key}>
        <div className="split"><h3>{title}</h3><span className="badge">{entries.length} recorded</span></div>
        <p className="muted">{description}</p>
        {entries.length ? <ul className="plain-list">{entries.map(({ id, detail, checklist }) => <li key={id}>
          <strong>{id}</strong> · {detail}
          {checklist.length > 0 && <ul className="report-checklist">{checklist.map((item) => <li key={item}>{item}</li>)}</ul>}
        </li>)}</ul> : <p className="muted">None recorded.</p>}
      </section>)}</div>
  </Panel>;
}

function OvernightSummary({ report, validation, mode }: Readonly<ReportProps>) {
  return <Panel title="Overnight Summary">
    <p>Run <strong className="mono">{report.runId}</strong> · {report.mode}</p>
    <p>Overnight Execution Duration: {reportElapsed(report, validation)} · {time(report.startedAtUtc)} → {time(report.endedAtUtc)}</p>
    <p>Evidence Validation: {describeValidation(validation, mode, report)}</p>
    {validation?.errors.length ? <ul className="plain-list">{[...new Set(validation.errors)].map((item) => <li key={item}>{item}</li>)}</ul> : null}
    {report.executiveSummary && <><h3>Executive Summary</h3><p>{report.executiveSummary}</p></>}
    <h3>Measured Stage Durations (Averages)</h3><Metrics values={measuredFacts(report)} />
    <p className="muted">{noAutoMerge}</p>
  </Panel>;
}

function MonitoringHealth({ report }: Readonly<{ report: Report }>) {
  const checks = report.regressionSummary?.checks ?? [];
  return <Panel title="Monitoring & Regression Health">
    {report.monitoringSummary ? <Metrics values={monitoringFacts(report)} /> : <p>No monitoring summary recorded.</p>}
    {report.regressionSummary && <Metrics values={regressionFacts(report)} />}
    {checks.length ? <Table title="Recorded regression checks" headings={['Checked (UTC)', 'Duration', 'Result', 'Exit code', 'Redacted diagnostic tail']}>
      {checks.map((check, index) => <tr key={`${check.timestamp}:${String(index)}`}>
        <th scope="row"><time dateTime={check.timestamp}>{time(check.timestamp)}</time></th><td>{duration(check.durationMs)}</td>
        <td>{regressionResult(check)}</td><td>{check.exitCode}</td><td>{check.diagnosticTail ? <pre className="evidence regression-diagnostic">{check.diagnosticTail}</pre> : unknown}</td>
      </tr>)}
    </Table> : <p>No regression checks recorded.</p>}
  </Panel>;
}

function ReportEvidence({ report }: Readonly<{ report: Report }>) {
  return <>
    <ReportList title="What We Fixed" entries={report.fixedIncidents.map((item) => ({ key: item.incidentId,
      content: `${item.incidentId} · ${item.failure} · Probable cause: ${item.rootCause.summary}` }))} />
    <ReportList title="What We Could Not Fix" entries={report.unresolvedIncidents.map((item) => ({ key: item.incidentId,
      content: `${item.incidentId} · ${item.failure} · ${item.outcomeStage} · Probable cause: ${item.rootCause.summary}` }))} />
    <ReportList title="Quality Gate Results" entries={report.qualityGates.map((item) => ({ key: item.incidentId,
      content: <>{item.incidentId} · {item.status ?? unknown} · {item.notes} <SafeLink url={item.gateUrl}>Open gate</SafeLink></> }))} />
    <ReportList title="Recovery Events" entries={report.recoveryEvents.map((item) => ({
      key: `${item.runId}:${item.incidentId}:${item.detectedAtUtc}:${item.resumedFromCheckpointId ?? item.resumedStage}`,
      content: `${item.incidentId} · ${item.interruptedStage} → ${item.resumedStage} · ${time(item.detectedAtUtc)}`,
    }))} />
    <ReportList title="Pull Requests Ready for Review" entries={report.readyPullRequests.map((item) => ({ key: item.incidentId,
      content: <>{item.repository} #{item.number} <SafeLink url={item.url}>Open pull request</SafeLink></> }))} />
  </>;
}

export function MorningReportPage({ data, mode }: Readonly<{ data: MorningReportView | undefined; mode: DashboardMode }>) {
  const report = data?.report ?? undefined;
  const validation = data?.evidenceValidation ?? null;
  const demo = mode === 'DEMO' || report?.mode === 'DEMO';
  return <div className="morning-report">
    <Heading title="Good morning, Pruthvi. Here is what happened while you were asleep." label="05 / Morning report" />
    <p className={`notice${demo ? ' demo' : ''}`}>{reportSource(mode, report)}</p>
    {!report ? <p className="muted">{data ? (mode === 'REPLAY' ? 'No morning report recorded at this point in the replay.'
      : 'No morning report recorded yet.') : 'Waiting for report data…'}</p> : <>
      <ReportToolbar key={`${mode}:${report.runId}`} mode={mode} report={report} validation={validation} />
      <Metrics className="metrics--6" values={reportMetrics(report)} />
      <OvernightSummary mode={mode} report={report} validation={validation} />
      <MonitoringHealth report={report} />
      <ActionList report={report} />
      <div className="report-grid"><ReportChart title="Incident Outcomes" data={report.counts.totalIncidents ? outcomeCounts(report) : []}
        color="var(--color-signal)" empty="No incidents recorded for this report." />
      <ReportChart title="Quality Gate Distribution" data={report.counts.totalIncidents ? qualityGateCounts(report) : []}
        color="var(--color-nominal)" empty="No gate results recorded for this report." /></div>
      <Estimate repairs={report.counts.fixedIncidents} />
      <ReportEvidence report={report} />
    </>}
  </div>;
}
