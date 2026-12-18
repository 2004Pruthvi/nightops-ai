import { chronological } from './events.js';
import { approvalStatus, incidentStage } from './guards.js';
import type { EvidencePassport, IncidentDetails, ReplayRunBundle, RunEventRecord } from './types.js';

type Stage = IncidentDetails['currentStage'];
type Checkpoint = IncidentDetails['checkpoints'][number];
type Incident = ReplayRunBundle['incidents'][number];

function observedStage(event: RunEventRecord): Stage | undefined {
  const stage = event.details?.to ?? event.stage;
  return incidentStage(stage) && (/transition|checkpoint|incident.detected/.test(event.kind) || event.action === 'save-checkpoint') ? stage : undefined;
}

function projectCheckpoints(incident: Incident, events: RunEventRecord[]): Checkpoint[] {
  let attempt = 0;
  const stages: Stage[] = [];
  const checkpoints = new Map<string, Checkpoint>();
  for (const event of events) {
    const stage = observedStage(event);
    if (stage === undefined) continue;
    const recordedAttempt = event.details?.attempt;
    if (typeof recordedAttempt === 'number' && Number.isInteger(recordedAttempt) && recordedAttempt >= 0) attempt = recordedAttempt;
    if (event.checkpointId && !checkpoints.has(event.checkpointId)) checkpoints.set(event.checkpointId, {
      currentStage: stage, workflowRunId: incident.workflowRunId, incidentId: incident.incidentId, checkpointId: event.checkpointId,
      checkpoint: event.details ?? {}, createdAtUtc: event.timestamp, completedStages: [...stages], attempt,
    });
    if (!stages.includes(stage)) stages.push(stage);
  }
  return [...checkpoints.values()];
}

function projectApproval(passport: EvidencePassport, events: RunEventRecord[]): EvidencePassport {
  const latest = events.findLast((event) => event.kind === 'human.approval_updated');
  const note = events.findLast((event) => event.kind === 'human.approval_updated' && typeof event.details?.note === 'string')?.details?.note;
  const humanApprovalStatus = approvalStatus(latest?.result) ? latest.result : passport.outcomeStage === 'ESCALATED' ? 'ESCALATED' : 'PENDING_REVIEW';
  const checklist = passport.nextDeveloperAction.checklist.filter((item) => !item.startsWith('Human review note: '));
  if (typeof note === 'string' && note) checklist.push(`Human review note: ${note}`);
  return { ...passport, nextDeveloperAction: { ...passport.nextDeveloperAction, humanApprovalStatus, checklist } };
}

const afterPatch = new Set<Stage>(['PATCH_CREATED', 'TESTING', 'TESTS_PASSED', 'SONAR_PENDING', 'SONAR_PASSED', 'PR_READY', 'REPORTED', 'COMPLETED']);
const afterInvestigation = new Set<Stage>(['INVESTIGATED', 'ESCALATED', ...afterPatch, 'REPAIR_PLANNED', 'REPAIR_STARTED', 'RETRY_PENDING', 'BLOCKED', 'FAILED']);

export function projectIncidents(bundle: ReplayRunBundle, events: RunEventRecord[], clock: string, finalFrame: boolean,
  recoveries: ReplayRunBundle['recoveries']): IncidentDetails[] {
  const byIncident = new Map<string, RunEventRecord[]>();
  for (const event of events) {
    if (!event.incidentId) continue;
    const list = byIncident.get(event.incidentId) ?? [];
    list.push(event);
    byIncident.set(event.incidentId, list);
  }
  const passports = new Map(bundle.passports.map((passport) => [passport.incidentId, passport]));
  return bundle.incidents.flatMap((snapshot) => {
    if (chronological(snapshot.detectedAtUtc, clock) > 0) return [];
    const { incidentId, runId, repository, commitSha, workflowRunId, jobId, failureCategory, severity, sanitizedEvidence, sonarIssueKeys,
      detectedAtUtc, input, plan, repairPatch, verificationVerdict } = snapshot;
    const actions = byIncident.get(incidentId) ?? [];
    if (!finalFrame && !actions.length && chronological(detectedAtUtc, clock) === 0) return [];
    const checkpoints = projectCheckpoints(snapshot, actions);
    const currentStage = finalFrame ? snapshot.currentStage : observedStage(actions.findLast((action) => observedStage(action) !== undefined) ??
      { runId, kind: 'none', timestamp: clock }) ?? 'DETECTED';
    const recorded = passports.get(incidentId);
    const recordedFinalStage = recorded && actions.some((action) => observedStage(action) === recorded.outcomeStage);
    const passport = recorded && (finalFrame || recordedFinalStage) ? projectApproval(recorded, actions) : null;
    const attempt = finalFrame ? snapshot.attempt ?? checkpoints.at(-1)?.attempt ?? 0 : checkpoints.at(-1)?.attempt ?? 0;
    return [{ incidentId, runId, repository, commitSha, workflowRunId, jobId, failureCategory, severity, sanitizedEvidence,
      sonarIssueKeys, detectedAtUtc, input, plan: finalFrame || afterInvestigation.has(currentStage) ? plan : null, currentStage,
      mode: bundle.summary?.mode ?? bundle.evidenceValidation.mode, attempt, outcome: passport?.outcomeStage ?? null,
      passport, passportPersisted: passport !== null, checkpoints, agentRuns: [], recoveryEvents: recoveries.filter((item) => item.incidentId === incidentId), events: actions,
      ...(repairPatch && (finalFrame || afterPatch.has(currentStage) && repairPatch.attempt === attempt) ? { repairPatch } : {}),
      ...(verificationVerdict && (finalFrame || passport) ? { verificationVerdict } : {}),
    }];
  });
}
