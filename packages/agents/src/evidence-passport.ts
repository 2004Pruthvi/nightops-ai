import type { AgentRun, IncidentRecord, StoredCheckpoint } from '@nightops/persistence';
import { EvidencePassportSchema, IncidentOutcomeSchema, redactJsonRecord,
  type EvidencePassport, type RecoveryEvent, type ShiftRun, type VerificationVerdict } from '@nightops/shared';

interface PassportInput {
  shift: ShiftRun;
  incident: IncidentRecord;
  checkpoints: readonly StoredCheckpoint[];
  agentRuns: readonly AgentRun[];
  recoveryEvents: readonly RecoveryEvent[];
}

function testCounts(counts: VerificationVerdict['testsAfter']) {
  return { passed: counts?.passed ?? null, failed: counts?.failed ?? null, skipped: counts?.skipped ?? null };
}

/** Uses the terminal incident snapshot; no current clock, external lookups or model-generated report. */
export function buildEvidencePassport({ shift, incident, checkpoints, agentRuns, recoveryEvents }: PassportInput): EvidencePassport {
  const { incidentId, repository, severity, plan, input, detectedAtUtc, workflowRunId, failureCategory, sonarIssueKeys } = incident;
  if (incident.runId !== shift.runId) throw new Error('Cannot build a passport from a different shift');
  const outcomeStage = IncidentOutcomeSchema.parse(incident.currentStage);
  const patch = incident.repairPatch?.attempt === incident.attempt ? incident.repairPatch : undefined;
  const verdict = incident.verificationVerdict?.attempt === incident.attempt ? incident.verificationVerdict : undefined;
  const sonar = verdict?.sonarReport;
  const checks = verdict?.checks ?? [];
  const checkPassed = (name: string) => {
    const check = checks.find((entry) => entry.name === name);
    return check ? check.exitCode === 0 && !check.timedOut : null;
  };
  const citations = plan?.evidenceCitations ?? [];
  const confidence = plan?.confidence;
  const recovery = recoveryEvents.filter((event) => event.runId === shift.runId && event.incidentId === incidentId);
  const snapshots = new Map(checkpoints.filter((checkpoint) => checkpoint.incidentId === incidentId && checkpoint.workflowRunId === workflowRunId)
    .map((checkpoint) => [checkpoint.checkpointId, checkpoint.currentStage]));
  const timeline = agentRuns.flatMap(({ incidentId: owner, checkpointId, agent, status, startedAtUtc, endedAtUtc }) => {
    const stage = snapshots.get(checkpointId);
    return owner === incidentId && stage ? [{ agent, status, stage, startedAtUtc, endedAtUtc, checkpointId }] : [];
  });
  const verified = outcomeStage === 'PR_READY';
  const checklist = verified ? ['Review the proposed patch and its verification evidence before considering a merge.']
    : [plan?.escalationReason, ...(verdict?.feedback?.messages ?? []), 'Review the recorded evidence and determine the next manual step.']
      .filter((value): value is string => value != null);
  const value = {
    incidentId, repository, severity, mode: shift.mode, runId: shift.runId, outcomeStage,
    whatFailed: { category: failureCategory, workflowName: input.workflowName ?? null, workflowRunId: input.workflowRunId, failedJobName: input.failedJobName ?? null, sonarIssueKeys, summary: input.target },
    failedAtUtc: input.failedAtUtc ?? null, detectedAtUtc,
    evidenceCollected: { logExcerpts: input.evidence, referencedFiles: [...new Set(citations.map(({ file }) => file))], sonarSnapshotBefore: null },
    rootCause: { summary: plan?.probableRootCause ?? 'No root cause was recorded.', score: confidence ?? null,
      confidence: confidence === undefined ? null : confidence < 0.7 ? 'low' : confidence < 0.85 ? 'medium' : 'high', citations },
    repairSelectionRationale: plan?.repairEligibility === 'ELIGIBLE'
      ? `Investigation marked this incident eligible for scoped repair: ${plan.remediationPlan.targetFiles.join(', ')}.`
      : plan?.escalationReason ?? 'No eligible repair was recorded.',
    changedFiles: patch?.changedFiles ?? [],
    tirionOutput: { sessionId: patch?.tirionSessionId ?? null, beforeCommitSha: patch?.beforeCommitSha ?? null,
      afterCommitSha: patch?.afterCommitSha ?? null, branchName: patch?.branchName ?? null, unifiedDiff: patch?.unifiedDiff ?? null,
      summary: patch?.tirionSummary ?? 'No Tirion patch was recorded for the final attempt.' },
    testsBefore: { ...testCounts(verdict?.testsBefore ?? null), failedNames: null },
    testsAfter: { ...testCounts(verdict?.testsAfter ?? null), newlyPassingNames: null, buildPassed: checkPassed('build'),
      typecheckPassed: checkPassed('typecheck'), lintPassed: checkPassed('lint'),
      checks: checks.map(({ name, exitCode, timedOut }) => ({ name, exitCode, timedOut })) },
    sonarReport: { status: sonar?.status ?? null, analysisId: sonar?.analysisId ?? null, ceTaskId: sonar?.ceTaskId ?? null,
      gateUrl: sonar?.gateUrl ?? null, newIssuesCount: null, resolvedIssuesCount: null,
      notes: sonar?.notes ?? 'No SonarQube result was recorded for the final attempt.', conditions: sonar?.conditions ?? null },
    interruptionHistory: { wasInterrupted: recovery.length > 0, recoveryCount: recovery.length,
      events: recovery.map(({ detectedAtUtc, interruptedStage, resumedFromCheckpointId, duplicatesPrevented, recoveryDurationMs }) => ({
        detectedAtUtc, interruptedStage, resumedFromCheckpointId, duplicatesPrevented, recoveryDurationMs })) },
    nextDeveloperAction: { humanApprovalStatus: verified ? 'PENDING_REVIEW' : 'ESCALATED',
      prNumber: verdict?.prNumber ?? null, prUrl: verdict?.prUrl ?? null, prState: verdict?.prState ?? 'NONE', checklist },
    agentHandoffTimeline: timeline,
  } satisfies EvidencePassport;
  return EvidencePassportSchema.parse(redactJsonRecord(value));
}
