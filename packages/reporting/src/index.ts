import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { IncidentRecord, NightOpsDatabase } from '@nightops/persistence';
import { buildShiftHealthReportData, summarizeShift } from './shift-health.js';
import { MORNING_HEADLINE, MorningReportSchema, redactJsonRecord, type MorningReport } from '@nightops/shared';
import { renderMorningReportHtml, renderMorningReportMarkdown } from './render.js';

export { renderMorningReportHtml, renderMorningReportMarkdown };
export { validateRunEvidence, RunEvidenceValidationSchema, type RunEvidenceOptions, type RunEvidenceValidation } from './evidence-validator.js';

export { buildShiftHealthReportData, summarizeShift };

function average(samples: readonly number[]): number | null {
  const valid = samples.filter((value) => Number.isFinite(value) && value >= 0);
  return valid.length ? Math.round(valid.reduce((total, value) => total + value, 0) / valid.length) : null;
}

function measuredDurations(database: NightOpsDatabase, incidents: readonly IncidentRecord[], recovery: MorningReport['recoveryEvents']) {
  const detection: number[] = [];
  const repair: number[] = [];
  const verification: number[] = [];
  for (const { incidentId, detectedAtUtc } of incidents) {
    const records = database.listAgentRuns(incidentId).filter(({ status }) => status !== 'skipped');
    const investigations = records.filter(({ agent }) => agent === 'investigator').map(({ startedAtUtc }) => Date.parse(startedAtUtc));
    if (investigations.length) detection.push(Math.min(...investigations) - Date.parse(detectedAtUtc));
    for (const { agent, startedAtUtc, endedAtUtc } of records) {
      const elapsed = Date.parse(endedAtUtc) - Date.parse(startedAtUtc);
      if (agent === 'repair-engineer') repair.push(elapsed);
      if (agent === 'quality-guardian') verification.push(elapsed);
    }
  }
  return { avgDetectToInvestigateMs: average(detection), avgRepairMs: average(repair), avgVerifyMs: average(verification),
    avgRecoveryMs: average(recovery.map(({ recoveryDurationMs }) => recoveryDurationMs)) };
}

export function composeMorningReport(database: NightOpsDatabase, runId: string, generatedAt = new Date(), endingAt?: string,
  context?: { runsDir?: string | undefined; repositories?: readonly string[] | undefined }): MorningReport {
  const shift = database.getShiftRun(runId);
  if (!shift) throw new Error('Cannot report on an unknown shift');
  const { mode, startedAtUtc } = shift;
  const endedAtUtc = endingAt ?? shift.endedAtUtc;
  const incidents = database.listIncidents(runId);
  const passports = database.listEvidencePassports(runId);
  const reported = new Set(passports.map(({ incidentId }) => incidentId));
  const inProgressIncidents = incidents.filter(({ incidentId }) => !reported.has(incidentId))
    .map(({ incidentId, repository, currentStage }) => ({ incidentId, repository, currentStage }));
  const fixedIncidents: MorningReport['fixedIncidents'] = [];
  const unresolvedIncidents: MorningReport['unresolvedIncidents'] = [];
  const readyPullRequests: MorningReport['readyPullRequests'] = [];
  for (const passport of passports) {
    const { incidentId, repository, outcomeStage, rootCause, whatFailed, nextDeveloperAction: action } = passport;
    const summary = { incidentId, repository, outcomeStage, rootCause, failure: whatFailed.summary, action };
    if (outcomeStage === 'PR_READY') {
      fixedIncidents.push({ ...summary, changedFiles: passport.changedFiles, unifiedDiff: passport.tirionOutput.unifiedDiff,
        testsBefore: passport.testsBefore, testsAfter: passport.testsAfter });
      if (action.prState === 'READY' && action.prNumber !== null && action.prUrl !== null) {
        readyPullRequests.push({ incidentId, repository, number: action.prNumber, url: action.prUrl });
      }
    } else unresolvedIncidents.push(summary);
  }
  const recoveryEvents = database.listAllRecoveryEvents(runId);
  const counts = { totalIncidents: incidents.length, fixedIncidents: fixedIncidents.length, unresolvedIncidents: unresolvedIncidents.length,
    inProgressIncidents: inProgressIncidents.length, readyPullRequests: readyPullRequests.length, recoveryEvents: recoveryEvents.length };
  const health = buildShiftHealthReportData({ runId, mode, ...context });
  return MorningReportSchema.parse({ runId, mode, startedAtUtc, endedAtUtc, headline: MORNING_HEADLINE,
    durationMs: endedAtUtc === null ? null : Date.parse(endedAtUtc) - Date.parse(startedAtUtc), counts,
    ...(context ? { ...health, executiveSummary: summarizeShift(counts, health),
      measuredDurationsMs: measuredDurations(database, incidents, recoveryEvents) } : {}),
    fixedIncidents, unresolvedIncidents, inProgressIncidents, readyPullRequests, recoveryEvents,
    qualityGates: passports.map(({ incidentId, sonarReport }) => ({ incidentId, ...sonarReport })),
    nextRecommendedActions: passports.map(({ incidentId, nextDeveloperAction }) => ({ incidentId, checklist: nextDeveloperAction.checklist })),
    generatedAtUtc: generatedAt.toISOString(),
  });
}

function atomicWrite(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o600, flush: true });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

export function writeMorningReportArtifacts({ report, reportsDir, runDirectory }: {
  report: MorningReport; reportsDir: string; runDirectory: string;
}): void {
  // Validate after redaction so the written JSON still meets the public schema.
  const safe = MorningReportSchema.parse(redactJsonRecord(report));
  const markdown = renderMorningReportMarkdown(safe);
  const json = `${JSON.stringify(safe, null, 2)}\n`;
  atomicWrite(join(reportsDir, 'morning-report.json'), json);
  atomicWrite(join(runDirectory, 'morning-report.json'), json);
  atomicWrite(join(reportsDir, 'morning-report.md'), markdown);
  atomicWrite(join(reportsDir, 'morning-report.html'), renderMorningReportHtml(safe));
  atomicWrite(join(runDirectory, 'morning-report.md'), markdown);
}
