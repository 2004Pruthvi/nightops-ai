import { redactSecrets, type MorningReport } from '@nightops/shared';

const demoWarning = 'DEMO — DEMO MODE: simulated run, not overnight production evidence.';
const unknown = 'Not recorded';
function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function markdownText(value: string): string {
  // Entity-encode Markdown punctuation as well as HTML so data cannot create links, headings or fences.
  return escapeHtml(value.replaceAll('\r', ' ').replaceAll('\n', ' '))
    .replace(/[\\`*_{}[\]()#!|~]/g, (character) => `&#${String(character.charCodeAt(0))};`);
}

// One evidence projection for both renderers: the layouts cannot disagree on facts or omit a mode banner.
function metadata(report: MorningReport): string[] {
  return [`Run: ${report.runId} (${report.mode})`, `Started: ${report.startedAtUtc}`, `Ended: ${report.endedAtUtc ?? unknown}`,
    `Elapsed: ${report.durationMs === null ? unknown : `${String(report.durationMs)} ms`}`, `Generated: ${report.generatedAtUtc}`,
    `Incidents: ${String(report.counts.totalIncidents)} total, ${String(report.counts.fixedIncidents)} with verified repairs, ` +
      `${String(report.counts.unresolvedIncidents)} unresolved, ${String(report.counts.inProgressIncidents)} without passports. ` +
      `Ready PRs: ${String(report.counts.readyPullRequests)}. Recoveries: ${String(report.counts.recoveryEvents)}.`];
}

type Section = { title: string; rows: string[] };
const duration = (ms: number | null) => ms === null ? unknown : `${String(ms)} ms`;

function healthSections(report: MorningReport): Section[] {
  const { executiveSummary, monitoringSummary: polls, regressionSummary: regression, measuredDurationsMs: measured } = report;
  const sections: Section[] = [];
  if (executiveSummary) sections.push({ title: 'Executive Summary', rows: [executiveSummary] });
  const rows: string[] = [];
  if (polls) rows.push(`Repositories (configured or recorded): ${polls.repositories.join(', ') || unknown}.`,
    `Polls: ${String(polls.pollsCompleted)} completed, ${String(polls.idlePolls)} idle, ${String(polls.activePolls)} active, ${String(polls.pollErrors)} errors.`,
    `Recorded inspections: ${String(polls.workflowsInspected)} workflows, ${String(polls.jobsInspected)} jobs, ${String(polls.sonarIssuesExamined)} SonarQube issues.`,
    ...Object.entries(polls.ignoredReasons).map(([reason, count]) => `Ignored — ${reason}: ${String(count)}`));
  if (regression) rows.push(`Regression checks: ${String(regression.total)} total, ${String(regression.passed)} passed, ` +
    `${String(regression.failed)} failed (${String(regression.timedOut)} timed out); ${String(regression.consecutiveFailures)} consecutive failures at close.`,
    `Last passed: ${regression.lastPassedAtUtc ?? unknown}. Passed after failure: ${regression.recoveredAfterFailure ? 'Yes' : 'No'}.`,
    ...regression.checks.map(({ timestamp, durationMs, exitCode, timedOut, diagnosticTail }) =>
      `${timestamp}: ${timedOut ? 'TIMEOUT' : exitCode === 0 ? 'PASSED' : 'TEST_FAILURE'} (${duration(durationMs)}, exit ${String(exitCode)}).` +
      (diagnosticTail ? ` Diagnostic: ${diagnosticTail}` : '')));
  if (rows.length) sections.push({ title: 'Shift & Regression Health', rows });
  if (measured) sections.push({ title: 'Measured Execution Durations', rows: [
    `Average detect to investigate: ${duration(measured.avgDetectToInvestigateMs)}`, `Average repair: ${duration(measured.avgRepairMs)}`,
    `Average verification: ${duration(measured.avgVerifyMs)}`, `Average recovery: ${duration(measured.avgRecoveryMs)}`,
  ] });
  if (report.shiftRecommendedActions) sections.push({ title: 'Shift Recommended Actions', rows: report.shiftRecommendedActions });
  return sections;
}

function sections(report: MorningReport): Section[] {
  const incidentLine = ({ incidentId, repository, failure, outcomeStage, rootCause }: MorningReport['unresolvedIncidents'][number]) =>
    `${incidentId} (${repository}) — ${outcomeStage}: ${failure}. Probable cause: ${rootCause.summary} (confidence: ${rootCause.confidence ?? unknown}).`;
  return [
    ...healthSections(report),
    { title: 'Verified repairs', rows: report.fixedIncidents.map((entry) => `${incidentLine(entry)} ` +
      `Files: ${entry.changedFiles.map(({ path }) => path).join(', ') || unknown}. ` +
      `Tests before: ${String(entry.testsBefore.passed ?? unknown)} passed, ${String(entry.testsBefore.failed ?? unknown)} failed. ` +
      `Tests after: ${String(entry.testsAfter.passed ?? unknown)} passed, ${String(entry.testsAfter.failed ?? unknown)} failed.`) },
    { title: 'Unresolved incidents', rows: report.unresolvedIncidents.map((entry) => `${incidentLine(entry)} ` +
      (entry.action.prUrl === null ? '' : `PR (${entry.action.prState}): ${entry.action.prUrl}`)) },
    { title: 'Incidents without passports', rows: report.inProgressIncidents.map(({ incidentId, repository, currentStage }) =>
      `${incidentId} (${repository}) — ${currentStage}`) },
    { title: 'Ready for human review (not merged by NightOps)', rows: report.readyPullRequests.map(({ repository, incidentId, number, url }) =>
      `${repository} PR #${String(number)} (${incidentId}): ${url}`) },
    { title: 'SonarQube quality gates', rows: report.qualityGates.map(({ incidentId, status, gateUrl, analysisId, ceTaskId, notes, conditions }) =>
      `${incidentId}: ${status ?? unknown}. ${notes} Analysis: ${analysisId ?? unknown}; CE task: ${ceTaskId ?? unknown}.` +
      (gateUrl === null ? '' : ` Gate: ${gateUrl}.`) + (conditions ?? []).map(({ metricKey, status, actualValue, errorThreshold }) =>
        ` ${metricKey}: ${status} (${actualValue ?? unknown}; threshold ${errorThreshold ?? unknown}).`).join('')) },
    { title: 'Recovery events', rows: report.recoveryEvents.map(({ incidentId, interruptedStage, resumedStage, detectedAtUtc,
      resumedFromCheckpointId, recoveryDurationMs, duplicatesPrevented }) => `${incidentId} at ${detectedAtUtc}: ${interruptedStage} → ${resumedStage} ` +
      `(${String(recoveryDurationMs)} ms, checkpoint: ${resumedFromCheckpointId ?? unknown}). ` +
      `Duplicates prevented: ${duplicatesPrevented.join(', ') || 'None recorded'}.`) },
    { title: 'Next recommended actions', rows: report.nextRecommendedActions.flatMap(({ incidentId, checklist }) =>
      checklist.map((action) => `${incidentId}: ${action}`)) },
  ];
}

export function renderMorningReportMarkdown(report: MorningReport): string {
  const list = (rows: string[]) => rows.length ? rows.map((text) => `- ${markdownText(redactSecrets(text))}`).join('\n') : '_None recorded._';
  return [`# ${markdownText(report.headline)}`, ...(report.mode === 'DEMO' ? [`> **${demoWarning}**`] : []), list(metadata(report)),
    ...sections(report).map(({ title, rows }) => `## ${title}\n\n${list(rows)}`), ''].join('\n\n');
}

export function renderMorningReportHtml(report: MorningReport): string {
  const escaped = (text: string) => escapeHtml(redactSecrets(text));
  const list = (rows: string[]) => rows.length ? `<ul>${rows.map((text) => `<li>${escaped(text)}</li>`).join('')}</ul>` : '<p>None recorded.</p>';
  const diffs = report.fixedIncidents.flatMap(({ incidentId, unifiedDiff }) => unifiedDiff === null ? [] : [
    `<details><summary>${escaped(incidentId)} — proposed diff</summary><pre>${escaped(unifiedDiff)}</pre></details>`,
  ]).join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>NightOps Morning Report</title><style>
:root{color-scheme:dark;background:#080C10;color:#eaf2fa;font:1rem/1.55 system-ui,sans-serif}
main{max-width:72rem;margin:auto;padding:2rem} section,header{background:#10161D;border:1px solid #263340;border-radius:.75rem;margin:1rem 0;padding:1rem 1.5rem}
h1{color:#40E59A}h2{color:#38BDF8}.demo{border:1px solid #F87171;color:#F5B942;background:#151E27;padding:.75rem;font-weight:bold}
pre{background:#151E27;border:1px solid #263340;overflow:auto;padding:1rem} li{overflow-wrap:anywhere;margin-block:.35rem}
@media print{ :root{color-scheme:light;background:#fff;color:#111} main{max-width:none;padding:0}
header,section,pre,.demo{background:#fff;color:#111;border-color:#aaa} h1,h2{color:#111;break-after:avoid}
li{break-inside:avoid} pre{white-space:pre-wrap;overflow-wrap:anywhere} }
</style></head><body><main><header><h1>${escaped(report.headline)}</h1>
${report.mode === 'DEMO' ? `<p class="demo">${demoWarning}</p>` : ''}${list(metadata(report))}</header>
${sections(report).map(({ title, rows }) => `<section><h2>${title}</h2>${list(rows)}</section>`).join('\n')}
${diffs ? `<section><h2>Proposed diffs</h2>${diffs}</section>` : ''}</main></body></html>\n`;
}
