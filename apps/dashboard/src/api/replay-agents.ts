import { chronological } from './events.js';
import type { AgentsView, IncidentDetails, RunEventRecord } from './types.js';

const definitions = [
  ['sentinel', 'Sentinel', 'Detect failures and collect evidence.', 'SCANNING'],
  ['investigator', 'Investigator', 'Trace root causes and decide repair eligibility.', 'INVESTIGATING'],
  ['repair-engineer', 'Repair Engineer', 'Prepare a scoped patch in an isolated worktree.', 'REPAIRING'],
  ['quality-guardian', 'Quality Guardian', 'Verify test and quality gates before PR publication.', 'VERIFYING'],
  ['morning-briefing', 'Morning Briefing', 'Publish the shift report and evidence.', 'WAITING'],
] as const;

type Audit = AgentsView['handoffs'][number];
type AuditStatus = Audit['status'];
type Agent = AgentsView['agents'][number];
const auditStatus = (value: string | undefined): AuditStatus | undefined => {
  switch (value?.toLowerCase()) {
    case 'succeeded': return 'succeeded';
    case 'failed': return 'failed';
    case 'waiting': return 'waiting';
    case 'skipped': return 'skipped';
    default: return undefined;
  }
};

function auditsFor(actions: RunEventRecord[], incidents: IncidentDetails[]): Audit[] {
  const checkpoints = new Map(incidents.flatMap((incident) => incident.checkpoints).map((item) => [item.checkpointId, item.currentStage]));
  const audits = actions.flatMap((item): Audit[] => {
    const { incidentId, checkpointId, agent, timestamp, durationMs, details } = item;
    const runtimeRunId = details?.runtimeRunId;
    const status = auditStatus(item.result);
    if (!incidentId || !checkpointId || !status || durationMs === undefined || typeof runtimeRunId !== 'string' ||
      (agent !== 'sentinel' && agent !== 'investigator' && agent !== 'repair-engineer' && agent !== 'quality-guardian')) return [];
    return [{ incidentId, checkpointId, agent, status, startedAtUtc: new Date(Date.parse(timestamp) - durationMs).toISOString(),
      endedAtUtc: timestamp, runtimeRunId, durationMs, stage: checkpoints.get(checkpointId) ?? null, target: null }];
  }).sort((a, b) => chronological(a.startedAtUtc, b.startedAtUtc));
  return audits.map((audit, index) => ({ ...audit, target: audits.slice(index + 1)
    .find(({ incidentId, agent }) => incidentId === audit.incidentId && agent !== audit.agent)?.agent ?? null }));
}

export function projectAgents(events: RunEventRecord[], incidents: IncidentDetails[], running: boolean): AgentsView {
  const actions = events.filter((item) => item.agent !== undefined);
  const agents = definitions.map(([agentId, displayName, responsibility, activeState]): Agent => {
    const history = actions.filter((event) => event.agent === agentId);
    const last = history.at(-1);
    const incident = incidents.find((item) => item.incidentId === last?.incidentId);
    const result = auditStatus(last?.result);
    const status = last?.error || result === 'failed' ? 'ERROR' : result === 'succeeded' ? 'COMPLETED'
      : running && last?.kind === 'agent.started' ? 'ACTIVE' : 'IDLE';
    const latestCheckpointId = history.findLast((item) => item.checkpointId !== undefined)?.checkpointId ?? null;
    const operationalState = status === 'ACTIVE' ? activeState : status === 'ERROR' ? 'BLOCKED'
      : status === 'COMPLETED' ? status : running && agentId === 'sentinel' ? 'WAITING' : 'IDLE';
    return { agentId, displayName, responsibility, operationalState, status, currentIncidentId: status === 'ACTIVE' ? last?.incidentId ?? null : null,
      lastAction: last?.action ?? last?.kind ?? null, completedTasksCount: history.filter(({ result: entry }) => auditStatus(entry) === 'succeeded').length,
      latestCheckpointId, lastDurationMs: last?.durationMs ?? null, lastUpdatedAtUtc: last?.timestamp ?? null,
      allowedTools: [...new Set(history.flatMap(({ action }) => action ? [action] : []))], retryCount: Math.max(0, (incident?.attempt ?? 0) - 1),
      evidenceRefs: [...new Set([...(latestCheckpointId ? [latestCheckpointId] : []), ...last?.evidenceRefs ?? []])],
      lastInputSummary: incident ? `${incident.failureCategory} · ${incident.repository}` : null,
      lastOutputSummary: last?.result ?? null, memoryHitsCount: incident?.plan?.similarMemoryIds.length ?? 0 };
  });
  return { agents, handoffs: auditsFor(actions, incidents), recentHandoffActions: actions.slice(-50) };
}
