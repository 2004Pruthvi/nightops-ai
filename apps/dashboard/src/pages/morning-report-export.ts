import type { DashboardMode } from '../api/types.js';
import { duration, unknown } from '../components/ui.js';
import { describeValidation, measuredFacts, monitoringFacts, noAutoMerge, prioritizedActions, regressionFacts, regressionResult, reportElapsed, reportMetrics, reportSource,
  type Report, type ReportValidation } from './morning-report-model.js';

export const reportFormats = { md: 'Markdown', json: 'JSON', html: 'HTML' } as const;
export type ReportFormat = keyof typeof reportFormats;
const contentTypes = { md: 'text/markdown', json: 'application/json', html: 'text/html' };

interface Snapshot { mode: DashboardMode; report: Report; validation: ReportValidation }

const factRows = (facts: readonly (readonly [string, string | number])[]) => facts.map(([label, value]) => `${label}: ${String(value)}`);

function summaryRows({ mode, report, validation }: Snapshot): string[] {
  return [reportSource(mode, report), `Run: ${report.runId} (${report.mode})`,
    `Original UTC: ${report.startedAtUtc} → ${report.endedAtUtc ?? unknown} · Recorded duration: ${reportElapsed(report, validation)}`,
    `Report generated: ${report.generatedAtUtc}`,
    `Evidence validation: ${describeValidation(validation, mode, report)}`,
    reportMetrics(report).map(([label, value]) => `${label}: ${String(value)}`).join(' · '), noAutoMerge];
}

export function executiveSummary(snapshot: Snapshot): string {
  const actions = prioritizedActions(snapshot.report).slice(0, 2).flatMap(({ title, entries }) => entries.map(({ id, detail }) => `${title}: ${id} · ${detail}`));
  const { report } = snapshot;
  return [report.headline, ...summaryRows(snapshot), ...(report.executiveSummary ? [report.executiveSummary] : []),
    ...factRows(monitoringFacts(report)), ...factRows(regressionFacts(report)), 'Measured Stage Durations (Averages)',
    ...factRows(measuredFacts(report)), ...actions].join('\n');
}

function reportSections({ report, validation }: Snapshot) {
  const incident = ({ incidentId, repository, outcomeStage, failure, rootCause }: Report['unresolvedIncidents'][number]) =>
    `${incidentId} (${repository}) · ${outcomeStage} · ${failure} · Probable cause (${rootCause.confidence ?? unknown} confidence): ${rootCause.summary}`;
  return [
    ...(report.executiveSummary ? [{ title: 'Executive Summary', rows: [report.executiveSummary] }] : []),
    { title: 'Monitoring & Regression Health', rows: [...factRows(monitoringFacts(report)), ...factRows(regressionFacts(report)),
      ...(report.regressionSummary?.checks ?? []).map((check) => `${check.timestamp} · ${regressionResult(check)} · ${duration(check.durationMs)} · ` +
        `Exit code: ${String(check.exitCode)}${check.diagnosticTail ? ` · Redacted diagnostic tail: ${check.diagnosticTail}` : ''}`)] },
    { title: 'Measured Stage Durations (Averages)', rows: factRows(measuredFacts(report)) },
    { title: 'Evidence validation notes', rows: validation?.errors ?? [] },
    ...prioritizedActions(report).map(({ title, description, entries }) => ({ title, description,
      rows: entries.map(({ id, detail, checklist }) => [`${id} · ${detail}`, ...checklist].join(' · ')) })),
    { title: 'Verified repairs', rows: report.fixedIncidents.map((item) => `${incident(item)} · ` +
      `Files: ${item.changedFiles.map(({ path }) => path).join(', ') || unknown} · ` +
      `Tests before/after (passed, failed): ${String(item.testsBefore.passed ?? unknown)}, ${String(item.testsBefore.failed ?? unknown)} / ` +
      `${String(item.testsAfter.passed ?? unknown)}, ${String(item.testsAfter.failed ?? unknown)}`) },
    { title: 'Unresolved incidents', rows: report.unresolvedIncidents.map(incident) },
    { title: 'Incidents without passports', rows: report.inProgressIncidents.map(({ incidentId, repository, currentStage }) =>
      `${incidentId} (${repository}) · ${currentStage}`) },
    { title: 'Quality gate results', rows: report.qualityGates.map(({ incidentId, status, notes, gateUrl, analysisId, ceTaskId, conditions }) =>
      [`${incidentId} · ${status ?? unknown} · ${notes}`, `Analysis: ${analysisId ?? unknown}`, `CE task: ${ceTaskId ?? unknown}`,
        ...(gateUrl ? [`Gate: ${gateUrl}`] : []), ...(conditions ?? []).map(({ metricKey, status: conditionStatus, actualValue, errorThreshold }) =>
          `${metricKey}: ${conditionStatus} (${actualValue ?? unknown}; threshold ${errorThreshold ?? unknown})`)].join(' · ')) },
    { title: 'Recovery events', rows: report.recoveryEvents.map(({ incidentId, interruptedStage, resumedStage, detectedAtUtc,
      recoveryDurationMs, resumedFromCheckpointId, duplicatesPrevented }) => `${incidentId} · ${interruptedStage} → ${resumedStage} · ${detectedAtUtc} · ` +
      `${String(recoveryDurationMs)} ms · Checkpoint: ${resumedFromCheckpointId ?? unknown} · ` +
      `Duplicates prevented: ${duplicatesPrevented.join(', ') || 'None recorded'}`) },
    { title: 'Pull requests ready for human review', rows: report.readyPullRequests.map(({ incidentId, repository, number, url }) =>
      `${incidentId} · ${repository} #${String(number)} · ${url}`) },
  ];
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function markdown(value: string): string {
  return escapeHtml(value.replace(/[\r\n]/g, ' ')).replace(/[\\`*_{}[\]()#!|~:@]/g, (item) => `&#${String(item.charCodeAt(0))};`);
}

export function serializeReport(snapshot: Snapshot, format: ReportFormat): string {
  const { mode, report, validation } = snapshot;
  if (format === 'json') return `${JSON.stringify({ dashboardMode: mode, source: reportSource(mode, report), report, evidenceValidation: validation }, null, 2)}\n`;
  const sections = reportSections(snapshot);
  if (format === 'md') {
    const list = (rows: string[]) => rows.map((item) => `- ${markdown(item)}`).join('\n') || '_None recorded._';
    const body = sections.map((section) => `## ${section.title}\n\n${'description' in section ? `${markdown(section.description)}\n\n` : ''}${list(section.rows)}`);
    const diffs = report.fixedIncidents.flatMap(({ incidentId, unifiedDiff }) => unifiedDiff === null ? [] : [
      `### ${markdown(incidentId)} · Proposed diff\n\n${unifiedDiff.split(/\r?\n/).map((line) => `    ${line}`).join('\n')}`,
    ]);
    return [`# ${markdown(report.headline)}`, list(summaryRows(snapshot)), ...body, ...(diffs.length ? ['## Proposed diffs', ...diffs] : []), ''].join('\n\n');
  }
  const list = (rows: string[]) => rows.length ? `<ul>${rows.map((row) => `<li>${escapeHtml(row)}</li>`).join('')}</ul>` : '<p>None recorded.</p>';
  const body = sections.map((section) => `<section><h2>${escapeHtml(section.title)}</h2>` +
    `${'description' in section ? `<p>${escapeHtml(section.description)}</p>` : ''}${list(section.rows)}</section>`).join('\n');
  const diffs = report.fixedIncidents.flatMap(({ incidentId, unifiedDiff }) => unifiedDiff === null ? [] : [
    `<details><summary>${escapeHtml(incidentId)} · Proposed diff</summary><pre>${escapeHtml(unifiedDiff)}</pre></details>`,
  ]).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'">
<title>NightOps Morning Report</title><style>body{font:1rem/1.5 system-ui,sans-serif;margin:2rem auto;max-width:70ch;padding:0 1rem;overflow-wrap:anywhere}
section{border-top:1px solid #bbb}li{margin:.35rem 0}pre{white-space:pre-wrap}@media print{h1,h2{break-after:avoid}}</style></head>
<body><main><h1>${escapeHtml(report.headline)}</h1>${list(summaryRows(snapshot))}${body}
${diffs ? `<section><h2>Proposed diffs</h2>${diffs}</section>` : ''}</main></body></html>\n`;
}

export function downloadReport(snapshot: Snapshot, format: ReportFormat): void {
  const blob = new Blob([serializeReport(snapshot, format)], { type: `${contentTypes[format]};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `nightops-morning-report-${snapshot.mode.toLowerCase()}-${snapshot.report.runId.replace(/[^\w-]/g, '_')}.${format}`;
  document.body.append(link);
  try { link.click(); }
  finally {
    link.remove();
    globalThis.setTimeout(() => { URL.revokeObjectURL(url); }, 1_000);
  }
}
