import type { NightOpsDatabase } from '@nightops/persistence';
import { composeMorningReport, validateRunEvidence } from '@nightops/reporting';
import { MorningReportSchema, type MorningReport } from '@nightops/shared';
import type { DataPaths } from './data-service.js';
import { existingArtifact, readArtifact } from './read-artifacts.js';

function updateReviewMetadata(report: MorningReport, database: NightOpsDatabase): MorningReport {
  const actions = new Map(database.listEvidencePassports(report.runId).map((passport) =>
    [passport.incidentId, passport.nextDeveloperAction]));
  const update = <T extends MorningReport['unresolvedIncidents'][number]>(entry: T): T =>
    ({ ...entry, action: actions.get(entry.incidentId) ?? entry.action });
  return { ...report, fixedIncidents: report.fixedIncidents.map(update), unresolvedIncidents: report.unresolvedIncidents.map(update),
    nextRecommendedActions: report.nextRecommendedActions.map((entry) =>
      ({ ...entry, checklist: actions.get(entry.incidentId)?.checklist ?? entry.checklist })) };
}

export function morningReport(paths: DataPaths, database: NightOpsDatabase | undefined) {
  const latest = database?.getLatestShiftRun();
  const artifact = readArtifact(paths.reportsDir, 'morning-report.json', MorningReportSchema);
  const matches = artifact && (!latest || artifact.runId === latest.runId && artifact.mode === latest.mode);
  const report = matches ? database ? updateReviewMetadata(artifact, database) : artifact
    : latest && database ? composeMorningReport(database, latest.runId) : null;
  const run = report && existingArtifact(paths.runsDir, report.runId, true);
  const validation = run && validateRunEvidence(run, report.mode === 'DEMO' ? { allowDemo: true, minHours: 0 } : {});
  return { hasReport: report !== null, report, evidenceValidation: validation ? { ...validation,
    actualElapsedMs: validation.elapsedMs, meetsMinimumSixHours: validation.elapsedMs >= 6 * 3_600_000, mode: report.mode } : null };
}
