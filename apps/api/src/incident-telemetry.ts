import type { AgentRun, IncidentRecord, NightOpsDatabase, StoredCheckpoint } from '@nightops/persistence';
import { IncidentOutcomeSchema, sonarRepository, type NightOpsConfig, type RunEventRecord } from '@nightops/shared';
import { lastSourceError, sourceTelemetry } from './source-health.js';

export function incidentFacts(database: NightOpsDatabase | undefined, incident: IncidentRecord) {
  const passport = database?.getEvidencePassport(incident.incidentId);
  const outcome = passport?.outcomeStage ?? incident.currentStage;
  const { verificationVerdict } = incident;
  return { incident, outcome, gate: passport?.sonarReport.status ?? verificationVerdict?.sonarReport?.status,
    verified: outcome === 'PR_READY' || verificationVerdict?.verdict === 'VERIFIED_PR_READY',
    ready: (passport?.nextDeveloperAction.prState ?? verificationVerdict?.prState) === 'READY' };
}

type Facts = ReturnType<typeof incidentFacts>;
export function averageRepairDuration(verified: Facts[], runs: AgentRun[], checkpoints: StoredCheckpoint[]): number | null {
  const attempts = new Map(checkpoints.map(({ checkpointId, attempt }) => [checkpointId, attempt]));
  const repairs = verified.flatMap(({ incident }) => {
    const durations = runs.filter(({ incidentId, agent, status, checkpointId }) => incidentId === incident.incidentId &&
      agent === 'repair-engineer' && status === 'succeeded' && (incident.attempt === undefined || attempts.get(checkpointId) === incident.attempt))
      .map(({ startedAtUtc, endedAtUtc }) => Date.parse(endedAtUtc) - Date.parse(startedAtUtc)).filter((duration) => duration >= 0);
    return durations.length === 0 ? [] : [durations.reduce((sum, duration) => sum + duration, 0)];
  });
  return repairs.length === 0 ? null : repairs.reduce((sum, duration) => sum + duration, 0) / repairs.length;
}

type RepositoryStatus = 'NO_DATA' | 'SCANNED' | 'DEGRADED';
export function repositories(config: NightOpsConfig, incidents: Facts[], events: RunEventRecord[]) {
  const sonarRepo = sonarRepository(config);
  const sourceEvents = sourceTelemetry(events);
  return config.NIGHTOPS_ALLOWED_REPOS.map((repository) => {
    const matching = incidents.filter(({ incident }) => incident.repository.toLowerCase() === repository);
    const records = sourceEvents.filter(({ details }) => typeof details?.repository === 'string' && details.repository.toLowerCase() === repository);
    const lastError = lastSourceError(records);
    const status: RepositoryStatus = lastError !== null ? 'DEGRADED' : records.length > 0 ? 'SCANNED' : 'NO_DATA';
    return { repository, sonarProjectKey: sonarRepo === repository ? config.SONAR_PROJECT_KEY : null, status,
      incidentsDetected: matching.length, activeIncidents: matching.filter(({ outcome, verified }) => !verified &&
        outcome !== 'REPORTED' && outcome !== 'COMPLETED' && !IncidentOutcomeSchema.safeParse(outcome).success).length,
      fixedIncidents: matching.filter(({ verified }) => verified).length, escalations: matching.filter(({ outcome }) => outcome === 'ESCALATED').length,
      lastScanAtUtc: records.at(-1)?.timestamp ?? null, lastError };
  });
}
