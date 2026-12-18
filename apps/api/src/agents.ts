import type { AgentRun, IncidentRecord, ShiftControl, StoredCheckpoint } from '@nightops/persistence';
import { redactSecrets, type IncidentState, type RunEventRecord } from '@nightops/shared';
import type { SchedulerStatus } from './poll-telemetry.js';

const definitions = [
  ['sentinel', 'Sentinel', 'Detect failures and collect evidence.'],
  ['investigator', 'Investigator', 'Trace root causes and decide repair eligibility.'],
  ['repair-engineer', 'Repair Engineer', 'Prepare a scoped patch in an isolated worktree.'],
  ['quality-guardian', 'Quality Guardian', 'Verify test and quality gates before PR publication.'],
  ['morning-briefing', 'Morning Briefing', 'Publish the shift report and evidence.'],
] as const;

type AgentId = typeof definitions[number][0];
type AgentStatus = 'ACTIVE' | 'IDLE' | 'COMPLETED' | 'ERROR' | 'PAUSED';
export type OperationalState = 'IDLE' | 'WAITING' | 'SCANNING' | 'INVESTIGATING' | 'REPAIRING' | 'VERIFYING' |
  'RETRYING' | 'BLOCKED' | 'ESCALATED' | 'COMPLETED' | 'OFFLINE' | 'PAUSED';

const allowedTools: Readonly<Record<AgentId, readonly string[]>> = {
  sentinel: ['github_list_failed_runs', 'github_get_run_jobs', 'github_download_job_log', 'sonar_search_issues', 'incident_dedupe_lookup'],
  investigator: ['workspace_read_file', 'git_log_diff_read', 'memory_recall_similar_incidents', 'sonar_get_rule_details'],
  'repair-engineer': ['git_prepare_worktree', 'tirion_run_repair', 'git_capture_diff_stats'],
  'quality-guardian': ['sandbox_run_verification', 'github_create_or_get_draft_pr', 'sonar_verify_pr_gate', 'github_mark_pr_ready'],
  'morning-briefing': ['db_list_shift_records', 'memory_store_lesson', 'report_write_artifacts'],
};
const activeStages: Readonly<Record<AgentId, Partial<Record<IncidentState, OperationalState>>>> = {
  sentinel: { DETECTED: 'SCANNING' },
  investigator: { INVESTIGATING: 'INVESTIGATING' },
  'repair-engineer': { REPAIR_STARTED: 'REPAIRING', RETRY_PENDING: 'RETRYING' },
  'quality-guardian': { TESTING: 'VERIFYING', SONAR_PENDING: 'VERIFYING', SONAR_PASSED: 'VERIFYING' },
  'morning-briefing': {},
};
const activeStates: Readonly<Record<AgentId, OperationalState>> = {
  sentinel: 'SCANNING', investigator: 'INVESTIGATING', 'repair-engineer': 'REPAIRING',
  'quality-guardian': 'VERIFYING', 'morning-briefing': 'WAITING',
};

function operationalState(agent: AgentId, status: AgentStatus, scheduler: SchedulerStatus, stage?: IncidentState): OperationalState {
  if (scheduler === 'PAUSED') return 'PAUSED';
  if (['OFFLINE', 'STOPPED', 'INTERRUPTED'].includes(scheduler)) return 'OFFLINE';
  if (scheduler !== 'COMPLETED') {
    const active = stage === undefined ? undefined : activeStages[agent][stage];
    if (active) return active;
    if (status === 'ACTIVE') return activeStates[agent];
    if (agent === 'sentinel') return scheduler === 'SCANNING' ? 'SCANNING' : 'WAITING';
  }
  if (stage === 'BLOCKED' || stage === 'ESCALATED') return stage;
  if (status === 'ERROR') return 'BLOCKED';
  if (status === 'COMPLETED') return 'COMPLETED';
  return 'IDLE';
}

function publicOutput(agent: AgentId, incident: IncidentRecord | undefined, last: RunEventRecord | undefined): string | null {
  if (agent === 'investigator' && incident?.plan) {
    const { repairEligibility, evidenceCitations, confidence } = incident.plan;
    return `${repairEligibility}: ${String(evidenceCitations.length)} citations, confidence ${String(confidence)}`;
  }
  if (agent === 'repair-engineer' && incident?.repairPatch) return `${String(incident.repairPatch.changedFiles.length)} changed files`;
  if (agent === 'quality-guardian' && incident?.verificationVerdict) {
    const { verdict, prState, sonarReport } = incident.verificationVerdict;
    return `${verdict}; PR ${prState}; Sonar ${sonarReport?.status ?? 'not recorded'}`;
  }
  return last?.result ? redactSecrets(last.result) : null;
}

function metadata(agent: AgentId, incident: IncidentRecord | undefined, last: RunEventRecord | undefined, checkpoint: StoredCheckpoint | undefined) {
  const publication = agent === 'repair-engineer' || agent === 'quality-guardian';
  const refs = [checkpoint?.checkpointId, incident?.commitSha, publication ? incident?.repairPatch?.afterCommitSha : undefined,
    publication ? incident?.prUrl : undefined];
  return { allowedTools: allowedTools[agent], retryCount: Math.max(0, (incident?.attempt ?? checkpoint?.attempt ?? 0) - 1),
    evidenceRefs: [...new Set(refs.flatMap((ref) => ref === undefined ? [] : [redactSecrets(ref)]))],
    lastInputSummary: incident ? redactSecrets(`${incident.failureCategory} · ${incident.repository} · ${incident.incidentId}`) : null,
    lastOutputSummary: publicOutput(agent, incident, last), memoryHitsCount: incident?.plan?.similarMemoryIds.length ?? 0 };
}
const chronological = (left: RunEventRecord, right: RunEventRecord) => Date.parse(left.timestamp) - Date.parse(right.timestamp);
const classify = (event: RunEventRecord | undefined, control: ShiftControl, running: boolean): AgentStatus => {
  if (!event) return running && control.state === 'PAUSED' ? 'PAUSED' : 'IDLE';
  const result = event.result?.toLowerCase();
  if (result === 'failed' || result === 'error' || event.error) return 'ERROR';
  if (result === 'succeeded') return 'COMPLETED';
  if (!running || control.state === 'STOPPED') return 'IDLE';
  if (control.state === 'PAUSED') return 'PAUSED';
  return event.kind === 'agent.started' ? 'ACTIVE' : 'IDLE';
};

export function agentView(runs: AgentRun[], checkpoints: StoredCheckpoint[], events: RunEventRecord[], control: ShiftControl,
  running: boolean, scheduler: SchedulerStatus, incidents: IncidentRecord[]) {
  const stages = new Map(checkpoints.map((item) => [item.checkpointId, item.currentStage]));
  const audits = [...runs].sort((a, b) => Date.parse(a.startedAtUtc) - Date.parse(b.startedAtUtc));
  const actions = events.filter((event) => event.agent !== undefined).sort(chronological);
  const logged = new Set(actions.map((item) => item.details?.runtimeRunId));
  const agents = definitions.map(([agentId, displayName, responsibility]) => {
    const agentRuns = audits.filter((run) => run.agent === agentId);
    const agentEvents = actions.filter((item) => item.agent === agentId);
    const records: RunEventRecord[] = [...agentEvents, ...agentRuns.filter((run) => !logged.has(run.runtimeRunId)).map((run) => ({
      runId: '', timestamp: run.endedAtUtc, kind: 'agent.completed', incidentId: run.incidentId, checkpointId: run.checkpointId,
      action: 'run-agent', result: run.status, durationMs: Date.parse(run.endedAtUtc) - Date.parse(run.startedAtUtc),
    }))].sort(chronological);
    const last = records.at(-1);
    const status = classify(last, control, running);
    const recent = incidents.find((incident) => incident.incidentId === last?.incidentId);
    const assigned = recent && activeStages[agentId][recent.currentStage] ? recent :
      incidents.findLast(({ currentStage }) => activeStages[agentId][currentStage] !== undefined) ?? recent;
    const checkpoint = checkpoints.findLast((item) => item.incidentId === assigned?.incidentId);
    return { agentId, displayName, responsibility, status, currentIncidentId: status === 'ACTIVE' ? last?.incidentId ?? null : null,
      lastAction: last?.action ?? last?.kind ?? null, completedTasksCount: records.filter((item) => item.result?.toLowerCase() === 'succeeded').length,
      latestCheckpointId: records.findLast((item) => item.checkpointId !== undefined)?.checkpointId ?? null,
      lastDurationMs: last?.durationMs ?? null, lastUpdatedAtUtc: last?.timestamp ?? null,
      operationalState: operationalState(agentId, status, scheduler, assigned?.currentStage), ...metadata(agentId, assigned, last, checkpoint) };
  });
  const handoffs = audits.map((run, index) => {
    const next = audits.slice(index + 1).find((item) => item.incidentId === run.incidentId && item.agent !== run.agent);
    return { ...run, stage: stages.get(run.checkpointId) ?? null, target: next?.agent ?? null,
      durationMs: Date.parse(run.endedAtUtc) - Date.parse(run.startedAtUtc) };
  });
  return { agents, handoffs, recentHandoffActions: actions.slice(-50) };
}
