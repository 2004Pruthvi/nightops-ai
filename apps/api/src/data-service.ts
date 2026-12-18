import { existsSync } from 'node:fs';
import { buildEvidencePassport } from '@nightops/agents';
import { NightOpsDatabase, readShiftControl, type IncidentRecord, type StoredCheckpoint } from '@nightops/persistence';
import { IncidentOutcomeSchema, RecoveryEventSchema, RunEventRecordSchema, ShiftSummarySchema, type ShiftRun } from '@nightops/shared';
import { agentView } from './agents.js';
import { averageRepairDuration, incidentFacts, repositories } from './incident-telemetry.js';
import { integrationStatus } from './integrations.js';
import { pollTelemetry, schedulerStatus, shiftTelemetry } from './poll-telemetry.js';
import { readArtifact, readRecords } from './read-artifacts.js';
import { apiRuntimeConfig } from './runtime-config.js';

export interface DataPaths { dbPath: string; runsDir: string; reportsDir: string; controlPath: string }
export function withDatabase<T>(path: string, readOnly: boolean, use: (database: NightOpsDatabase | undefined) => T): T {
  const database = existsSync(path) ? new NightOpsDatabase(path, { readOnly, existingOnly: true, busyTimeoutMs: 100 }) : undefined;
  try { return use(database); }
  finally { database?.close(); }
}

const checkpointOrder = (a: StoredCheckpoint, b: StoredCheckpoint) => Date.parse(a.createdAtUtc) - Date.parse(b.createdAtUtc);
export function shiftEvents(paths: DataPaths, database: NightOpsDatabase | undefined, shift: ShiftRun,
  incidents = database?.listIncidents(shift.runId) ?? []) {
  const matches = (event: { runId: string; details?: Record<string, unknown> | undefined }) =>
    event.runId === shift.runId && (shift.mode === 'DEMO' || event.details?.mode !== 'DEMO');
  const fileEvents = readRecords(paths.runsDir, `${shift.runId}/events.jsonl`, RunEventRecordSchema)?.filter(matches);
  return fileEvents?.length ? fileEvents : incidents.flatMap(({ incidentId }) => database?.listIncidentEvents(incidentId) ?? [])
    .filter(matches).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

function runData(paths: DataPaths, database: NightOpsDatabase | undefined) {
  const shift = database?.getLatestShiftRun();
  const incidents = shift && database ? database.listIncidents(shift.runId) : [];
  const checkpoints = incidents.flatMap(({ incidentId }) => database?.listIncidentCheckpoints(incidentId) ?? []).sort(checkpointOrder);
  const runs = incidents.flatMap(({ incidentId }) => database?.listAgentRuns(incidentId) ?? []);
  const events = shift ? shiftEvents(paths, database, shift, incidents) : [];
  const control = readShiftControl(paths.controlPath);
  const scheduler = schedulerStatus(shift, control, events);
  const agents = agentView(runs, checkpoints, events, control, shift?.status === 'RUNNING', scheduler, incidents);
  return { shift, incidents, checkpoints, runs, events, control, scheduler, agents };
}

const gatePriority = ['ERROR', 'WARN', 'PENDING', 'UNAVAILABLE', 'OK'] as const;
export function overview(paths: DataPaths, database: NightOpsDatabase | undefined, config = apiRuntimeConfig(), sandbox = false) {
  const { shift, incidents, checkpoints, runs, events, control, scheduler, agents } = runData(paths, database);
  const summary = shift && readArtifact(paths.runsDir, `${shift.runId}/summary.json`, ShiftSummarySchema);
  const recorded = summary?.runId === shift?.runId && summary?.mode === shift?.mode ? summary : undefined;
  const polls = pollTelemetry(events, recorded);
  const lastCheckpoint = checkpoints.at(-1)?.checkpointId ?? null;
  const stageCounts = new Map<IncidentRecord['currentStage'], number>();
  const facts = incidents.map((incident) => incidentFacts(database, incident));
  for (const { currentStage } of incidents) stageCounts.set(currentStage, (stageCounts.get(currentStage) ?? 0) + 1);
  const verified = facts.filter(({ verified }) => verified);
  const { github, sonarqube, omega, tirion } = integrationStatus(config, shift?.mode === 'SHIFT' ? events : [], sandbox);
  return { hasData: shift !== undefined, control, shift: shift ? { ...shift, lastCheckpointId: lastCheckpoint,
    ...shiftTelemetry(shift, control, scheduler, polls, recorded, config, paths.runsDir),
  } : null, kpis: { incidentsDetected: incidents.length, repairsVerified: verified.length, prsReady: facts.filter(({ ready }) => ready).length,
    escalations: facts.filter(({ outcome }) => outcome === 'ESCALATED').length,
    blockedOrFailed: facts.filter(({ outcome }) => outcome === 'BLOCKED' || outcome === 'FAILED').length,
    recoveriesCount: shift ? database?.listAllRecoveryEvents(shift.runId).length ?? 0 : 0,
    activeAgents: agents.agents.filter((agent) => agent.status === 'ACTIVE').length, totalAgents: agents.agents.length,
    qualityGateStatus: gatePriority.find((gate) => facts.some((entry) => entry.gate === gate)) ?? 'NO_DATA',
    lastCheckpoint, repositoriesMonitored: config.NIGHTOPS_ALLOWED_REPOS.length, scansCompleted: polls.pollsCompleted,
    successfulScans: polls.idleCycles + polls.activeCycles, failedScans: polls.pollErrorsCount,
    verifiedSuccessRate: incidents.length > 0 ? verified.length / incidents.length : null,
    averageRepairDurationMs: averageRepairDuration(verified, runs, checkpoints), lastSchedulerCheckpointId: polls.lastSchedulerCheckpointId,
  }, stageDistribution: Array.from(stageCounts, ([stage, count]) => ({ stage, count })),
  repositories: repositories(config, facts, events), integrationsSummary: [github, sonarqube, omega, tirion],
  recentEvents: events.slice(-50), agentTopology: agents.agents };
}

export const agents = (paths: DataPaths, database: NightOpsDatabase | undefined) => runData(paths, database).agents;

export function incidentDetails(database: NightOpsDatabase, incident: IncidentRecord) {
  const { incidentId, runId } = incident;
  const checkpoints = database.listIncidentCheckpoints(incidentId);
  const agentRuns = database.listAgentRuns(incidentId);
  const recoveryEvents = database.listAllRecoveryEvents(runId).filter((event) => event.incidentId === incidentId);
  const shift = database.getShiftRun(runId);
  const persisted = database.getEvidencePassport(incidentId);
  const passport = persisted ?? (shift && IncidentOutcomeSchema.safeParse(incident.currentStage).success
    ? buildEvidencePassport({ shift, incident, checkpoints, agentRuns, recoveryEvents }) : null);
  const { repository, commitSha, workflowRunId, jobId, failureCategory, severity, sanitizedEvidence,
    sonarIssueKeys, detectedAtUtc, currentStage, input, plan } = incident;
  return { incidentId, runId, repository, commitSha, workflowRunId, jobId, failureCategory, severity, sanitizedEvidence,
    sonarIssueKeys, detectedAtUtc, currentStage, input, plan, mode: shift?.mode ?? null,
    attempt: incident.attempt ?? checkpoints.at(-1)?.attempt ?? 0,
    outcome: passport?.outcomeStage ?? null, passport, passportPersisted: persisted !== undefined, checkpoints, agentRuns,
    recoveryEvents, events: database.listIncidentEvents(incidentId),
    ...(incident.repairPatch === undefined ? {} : { repairPatch: incident.repairPatch }),
    ...(incident.verificationVerdict === undefined ? {} : { verificationVerdict: incident.verificationVerdict }) };
}

export function recovery(paths: DataPaths, database: NightOpsDatabase | undefined) {
  const recoveries = (database?.listAllRecoveryEvents() ?? []).sort((a, b) => a.detectedAtUtc.localeCompare(b.detectedAtUtc));
  const checkpoints = (database?.listIncidents() ?? []).flatMap(({ incidentId }) => database?.listIncidentCheckpoints(incidentId) ?? [])
    .sort(checkpointOrder).map(({ incidentId, currentStage: stage, checkpointId, createdAtUtc, attempt }) =>
      ({ incidentId, stage, checkpointId, createdAtUtc, attempt }));
  const sideEffects = database?.listPendingSideEffects() ?? [];
  const journal = database?.listSideEffects() ?? [];
  const runRecoveryLogCount = (database?.listShiftRuns() ?? []).reduce((count, { runId }) => count +
    (readRecords(paths.runsDir, `${runId}/recovery.jsonl`, RecoveryEventSchema)?.filter((event) => event.runId === runId).length ?? 0), 0);
  return { recoveries, checkpoints, sideEffects, journal, summary: { totalRecoveries: recoveries.length,
    duplicatesPrevented: recoveries.reduce((count, event) => count + event.duplicatesPrevented.length, 0), interruptedStages: recoveries.length,
    lastRecoveryDurationMs: recoveries.at(-1)?.recoveryDurationMs ?? null, runRecoveryLogCount } };
}
