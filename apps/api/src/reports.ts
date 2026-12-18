import type { NightOpsDatabase } from '@nightops/persistence';
import { composeMorningReport } from '@nightops/reporting';
import { MorningReportSchema, type MorningReport } from '@nightops/shared';
import type { DataPaths } from './data-service.js';
import { evidenceValidation } from './evidence.js';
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
  const validation = report && existingArtifact(paths.runsDir, report.runId, true) ? evidenceValidation(paths.runsDir, {
    runId: report.runId, mode: report.mode, startedAtUtc: report.startedAtUtc, endedAtUtc: report.endedAtUtc,
    status: latest?.runId === report.runId ? latest.status : report.endedAtUtc === null ? 'RUNNING' : 'COMPLETED',
  }) : null;
  return { hasReport: report !== null, report, evidenceValidation: validation };
}
