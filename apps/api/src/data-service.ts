import { existsSync } from 'node:fs';
import { buildEvidencePassport } from '@nightops/agents';
import { NightOpsDatabase, readShiftControl, type IncidentRecord, type StoredCheckpoint } from '@nightops/persistence';
import { IncidentOutcomeSchema, RecoveryEventSchema, RunEventRecordSchema, ShiftSummarySchema, type ShiftRun, type SonarReport } from '@nightops/shared';
import { agentView } from './agents.js';
import { readArtifact, readRecords } from './read-artifacts.js';

export interface DataPaths { dbPath: string; runsDir: string; reportsDir: string; controlPath: string }
export function withDatabase<T>(path: string, readOnly: boolean, use: (database: NightOpsDatabase | undefined) => T): T {
  const database = existsSync(path) ? new NightOpsDatabase(path, { readOnly, existingOnly: true, busyTimeoutMs: 100 }) : undefined;
  try { return use(database); }
  finally { database?.close(); }
}

const checkpointOrder = (a: StoredCheckpoint, b: StoredCheckpoint) => Date.parse(a.createdAtUtc) - Date.parse(b.createdAtUtc);
function runData(paths: DataPaths, database: NightOpsDatabase | undefined) {
  const shift = database?.getLatestShiftRun();
  const incidents = shift && database ? database.listIncidents(shift.runId) : [];
  const checkpoints = incidents.flatMap(({ incidentId }) => database?.listIncidentCheckpoints(incidentId) ?? []).sort(checkpointOrder);
  const runs = incidents.flatMap(({ incidentId }) => database?.listAgentRuns(incidentId) ?? []);
  const fileEvents = shift && readRecords(paths.runsDir, `${shift.runId}/events.jsonl`, RunEventRecordSchema);
  const events = fileEvents ? fileEvents.filter((event) => event.runId === shift.runId) : incidents
    .flatMap(({ incidentId }) => database?.listIncidentEvents(incidentId) ?? []).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const control = readShiftControl(paths.controlPath);
  const agents = agentView(runs, checkpoints, events, control, shift?.status === 'RUNNING');
  return { shift, incidents, checkpoints, events, control, agents };
}

const gatePriority = ['ERROR', 'WARN', 'PENDING', 'UNAVAILABLE', 'OK'] as const;
const pollKinds = new Set(['ACTIVE_POLL', 'IDLE_POLL', 'POLL_ERROR']);
export function overview(paths: DataPaths, database: NightOpsDatabase | undefined) {
  const { shift, incidents, checkpoints, events, control, agents } = runData(paths, database);
  const summary = shift && readArtifact(paths.runsDir, `${shift.runId}/summary.json`, ShiftSummarySchema);
  const recorded = summary?.runId === shift?.runId ? summary : undefined;
  const polls = events.filter((item) => pollKinds.has(item.kind));
  const lastCheckpoint = checkpoints.at(-1) ?? null;
  const stageCounts = new Map<IncidentRecord['currentStage'], number>();
  const gates = new Set<SonarReport['status']>();
  let repairsVerified = 0, prsReady = 0, escalations = 0, blockedOrFailed = 0;
  for (const incident of incidents) {
    const { currentStage, verificationVerdict } = incident;
    const passport = database?.getEvidencePassport(incident.incidentId);
    const outcome = passport?.outcomeStage ?? currentStage;
    const gate = passport?.sonarReport.status ?? verificationVerdict?.sonarReport?.status;
    if (gate) gates.add(gate);
    if (verificationVerdict?.verdict === 'VERIFIED_PR_READY' || outcome === 'PR_READY') repairsVerified++;
    if ((passport?.nextDeveloperAction.prState ?? verificationVerdict?.prState) === 'READY') prsReady++;
    if (outcome === 'ESCALATED') escalations++;
    if (outcome === 'BLOCKED' || outcome === 'FAILED') blockedOrFailed++;
    stageCounts.set(currentStage, (stageCounts.get(currentStage) ?? 0) + 1);
  }
  return { hasData: shift !== undefined, control, shift: shift ? { ...shift,
    elapsedMs: elapsed(shift), plannedDurationMs: recorded ? recorded.targetDurationMinutes * 60_000 : null,
    lastCheckpointId: lastCheckpoint?.checkpointId ?? null, lastCycleAtUtc: polls.at(-1)?.timestamp ?? recorded?.lastPollAtUtc ?? null,
    pollsCompleted: Math.max(polls.length, recorded?.pollCount ?? 0),
    idleCycles: Math.max(polls.filter((item) => item.kind === 'IDLE_POLL').length, recorded?.idlePollCount ?? 0),
  } : null, kpis: { incidentsDetected: incidents.length, repairsVerified, prsReady, escalations, blockedOrFailed,
    recoveriesCount: shift ? database?.listAllRecoveryEvents(shift.runId).length ?? 0 : 0,
    activeAgents: agents.agents.filter((agent) => agent.status === 'ACTIVE').length, totalAgents: agents.agents.length,
    qualityGateStatus: gatePriority.find((gate) => gates.has(gate)) ?? 'NO_DATA',
    lastCheckpoint: lastCheckpoint?.checkpointId ?? null }, stageDistribution: Array.from(stageCounts, ([stage, count]) => ({ stage, count })),
  recentEvents: events.slice(-50), agentTopology: agents.agents };
}

function elapsed(shift: ShiftRun): number {
  return Math.max(0, (shift.endedAtUtc === null ? Date.now() : Date.parse(shift.endedAtUtc)) - Date.parse(shift.startedAtUtc));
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
    recoveryEvents, events: database.listIncidentEvents(incidentId) };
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
