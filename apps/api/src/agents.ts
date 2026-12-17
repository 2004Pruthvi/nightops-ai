import type { AgentRun, ShiftControl, StoredCheckpoint } from '@nightops/persistence';
import type { RunEventRecord } from '@nightops/shared';

const definitions = [
  ['sentinel', 'Sentinel', 'Detect failures and collect evidence.'],
  ['investigator', 'Investigator', 'Trace root causes and decide repair eligibility.'],
  ['repair-engineer', 'Repair Engineer', 'Prepare a scoped patch in an isolated worktree.'],
  ['quality-guardian', 'Quality Guardian', 'Verify test and quality gates before PR publication.'],
  ['morning-briefing', 'Morning Briefing', 'Publish the shift report and evidence.'],
] as const;

type AgentStatus = 'ACTIVE' | 'IDLE' | 'COMPLETED' | 'ERROR' | 'PAUSED';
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

export function agentView(runs: AgentRun[], checkpoints: StoredCheckpoint[], events: RunEventRecord[], control: ShiftControl, running: boolean) {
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
    return { agentId, displayName, responsibility, status, currentIncidentId: status === 'ACTIVE' ? last?.incidentId ?? null : null,
      lastAction: last?.action ?? last?.kind ?? null, completedTasksCount: records.filter((item) => item.result?.toLowerCase() === 'succeeded').length,
      latestCheckpointId: records.findLast((item) => item.checkpointId !== undefined)?.checkpointId ?? null,
      lastDurationMs: last?.durationMs ?? null, lastUpdatedAtUtc: last?.timestamp ?? null };
  });
  const handoffs = audits.map((run, index) => {
    const next = audits.slice(index + 1).find((item) => item.incidentId === run.incidentId && item.agent !== run.agent);
    return { ...run, stage: stages.get(run.checkpointId) ?? null, target: next?.agent ?? null,
      durationMs: Date.parse(run.endedAtUtc) - Date.parse(run.startedAtUtc) };
  });
  return { agents, handoffs, recentHandoffActions: actions.slice(-50) };
}
