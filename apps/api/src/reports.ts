import type { NightOpsDatabase } from '@nightops/persistence';
import { buildShiftHealthReportData, composeMorningReport, summarizeShift } from '@nightops/reporting';
import { MorningReportSchema, ShiftSummarySchema, type MorningReport, type ShiftRun } from '@nightops/shared';
import { shiftEvents, type DataPaths } from './data-service.js';
import { evidenceValidation } from './evidence.js';
import { existingArtifact, readArtifact } from './read-artifacts.js';
import { apiRuntimeConfig } from './runtime-config.js';

type HealthContext = Omit<Parameters<typeof buildShiftHealthReportData>[0], 'runId' | 'mode'>;

const needsHealth = ({ monitoringSummary, regressionSummary }: MorningReport) => !monitoringSummary || !regressionSummary;

export function enrichMorningReport(report: MorningReport, context: HealthContext): MorningReport {
  if (!needsHealth(report)) return report;
  const recorded = buildShiftHealthReportData({ ...context, runId: report.runId, mode: report.mode });
  const shiftRecommendedActions = [...new Set([...report.shiftRecommendedActions ?? [], ...recorded.shiftRecommendedActions ?? []])];
  const monitoringSummary = report.monitoringSummary ?? recorded.monitoringSummary;
  const regressionSummary = report.regressionSummary ?? recorded.regressionSummary;
  return { ...report, monitoringSummary, regressionSummary, shiftRecommendedActions,
    executiveSummary: report.executiveSummary ?? summarizeShift(report.counts, { monitoringSummary, regressionSummary }) };
}

function updateReviewMetadata(report: MorningReport, database: NightOpsDatabase): MorningReport {
  const actions = new Map(database.listEvidencePassports(report.runId).map((passport) =>
    [passport.incidentId, passport.nextDeveloperAction]));
  const update = <T extends MorningReport['unresolvedIncidents'][number]>(entry: T): T =>
    ({ ...entry, action: actions.get(entry.incidentId) ?? entry.action });
  return { ...report, fixedIncidents: report.fixedIncidents.map(update), unresolvedIncidents: report.unresolvedIncidents.map(update),
    nextRecommendedActions: report.nextRecommendedActions.map((entry) =>
      ({ ...entry, checklist: actions.get(entry.incidentId)?.checklist ?? entry.checklist })) };
}

function reportShift(report: MorningReport, status: ShiftRun['status']) {
  return { runId: report.runId, mode: report.mode, startedAtUtc: report.startedAtUtc, endedAtUtc: report.endedAtUtc, status };
}

export function morningReport(paths: DataPaths, database: NightOpsDatabase | undefined, config = apiRuntimeConfig(), sandbox = false) {
  const { runsDir } = paths;
  const latest = database?.getLatestShiftRun();
  const artifact = readArtifact(paths.reportsDir, 'morning-report.json', MorningReportSchema);
  const matches = artifact && (!latest || artifact.runId === latest.runId && artifact.mode === latest.mode);
  const repositories = (matches ? artifact.mode : latest?.mode) === 'SHIFT' || sandbox ? config.NIGHTOPS_ALLOWED_REPOS : [];
  let report = matches ? database ? updateReviewMetadata(artifact, database) : artifact
    : latest && database ? composeMorningReport(database, latest.runId, undefined, undefined, { runsDir, repositories }) : null;
  const shift = report && (latest?.runId === report.runId ? latest : reportShift(report, report.endedAtUtc === null ? 'RUNNING' : 'COMPLETED'));
  if (report && shift && matches && needsHealth(report)) {
    const summary = readArtifact(runsDir, `${report.runId}/summary.json`, ShiftSummarySchema);
    report = enrichMorningReport(report, { runsDir, repositories, events: shiftEvents(paths, database, shift),
      ...(summary === undefined ? {} : { summary }) });
  }
  const validation = shift && existingArtifact(runsDir, shift.runId, true) ? evidenceValidation(runsDir, shift) : null;
  return { hasReport: report !== null, report, evidenceValidation: validation };
}
