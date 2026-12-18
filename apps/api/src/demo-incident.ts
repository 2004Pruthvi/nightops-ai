import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { buildEvidencePassport, evaluateVerificationGate, normalizeIncidentEvidence } from '@nightops/agents';
import type { AgentRun, NightOpsDatabase, RunLogWriter } from '@nightops/persistence';
import { RunEventRecordSchema, type IncidentState, type InvestigationPlan, type RecoveryEvent, type RepairPatch, type RunEventRecord,
  type ShiftRun, type SonarReport, type TestCounts, type TriageInput, type VerificationVerdict } from '@nightops/shared';
import { fixtureCitations, fixtureDiff, type EscalationFixture, type RepairFixture } from './demo-scenarios.js';

interface SeedContext {
  database: NightOpsDatabase;
  log: RunLogWriter;
  shift: ShiftRun;
  workspaceRoot: string;
  tick: (advanceMs?: number) => string;
}

type Fixture = RepairFixture | EscalationFixture;
type Details = NonNullable<RunEventRecord['details']>;
const actions: Partial<Record<IncidentState, [AgentRun['agent'], string]>> = {
  INVESTIGATING: ['sentinel', 'collect-fixture-evidence'], INVESTIGATED: ['investigator', 'corroborate-root-cause'],
  ESCALATED: ['investigator', 'request-human-investigation'], PATCH_CREATED: ['repair-engineer', 'capture-scoped-patch'],
  RETRY_PENDING: ['quality-guardian', 'return-sonar-feedback'], BLOCKED: ['quality-guardian', 'retain-draft-pr'],
  PR_READY: ['quality-guardian', 'mark-simulated-pr-ready'],
};

const commit = (identity: string) => createHash('sha256').update(identity).digest('hex').slice(0, 40);

function qualityReport(fixture: RepairFixture, attempt: number, prNumber: number, issues: SonarReport['issues']): SonarReport {
  const retry = !!issues?.length;
  const blocked = fixture.blocked === true;
  return {
    status: retry ? 'ERROR' : blocked ? 'WARN' : 'OK',
    notes: retry ? 'DEMO: Sonar still finds an implicit comparator in the release day ordering.'
      : blocked ? 'DEMO: Local verification passed, but new-code coverage did not meet the gate threshold. The PR remains a draft.'
      : 'DEMO: The simulated PR analysis met every gate condition.',
    analysisId: `DEMO-ANALYSIS-${String(fixture.number)}-A${String(attempt)}`,
    ceTaskId: `DEMO-CE-${String(fixture.number)}-A${String(attempt)}`,
    gateUrl: `https://example.invalid/sonar/dashboard?id=demo_local&pullRequest=${String(prNumber)}`,
    conditions: [
      { metricKey: 'new_coverage', status: blocked ? 'WARN' : 'OK', actualValue: blocked ? '72.4' : '93.5', errorThreshold: '80' },
      { metricKey: 'new_maintainability_rating', status: retry ? 'ERROR' : 'OK', actualValue: retry ? '2' : '1', errorThreshold: '1' },
    ],
    issues: issues ?? [],
  };
}

/** Persist an offline, fixture-backed incident through the same database boundaries as a real incident. */
export function seedSandboxIncident({ database, log, shift, workspaceRoot, tick }: SeedContext, fixture: Fixture): void {
  const { runId, mode } = shift;
  const failedAtUtc = tick();
  const detectedAtUtc = tick();
  const escalation = 'escalationReason' in fixture ? fixture.escalationReason : null;
  const repair = 'edits' in fixture ? fixture : undefined;
  const sonarIssueKeys = repair?.issue ? [1, 2].map((number) => `DEMO-${runId.slice(5)}-${String(fixture.number)}-${String(number)}`) : [];
  const input: TriageInput = { repository: 'demo/local', commitSha: commit(`${runId}:${String(fixture.number)}:base`),
    workflowRunId: repair?.issue ? null : 8_100 + fixture.number, jobId: repair?.issue ? null : 9_100 + fixture.number,
    failureCategory: fixture.category, severity: fixture.severity, sonarIssueKeys, detectedAtUtc, failedAtUtc,
    target: fixture.title, evidence: fixture.evidence.map((evidence) => `DEMO: ${evidence}`),
    ...(repair?.issue ? {} : { workflowName: 'Deployment Service CI', failedJobName: fixture.category === 'CI_BUILD_TYPE_FAILURE' ? 'typecheck' : 'test' }) };
  const envelope = normalizeIncidentEvidence(input);
  const { incidentId } = envelope;
  const workflowRunId = `demo:${incidentId}`;
  database.upsertIncident(envelope, { runId, workflowRunId, input, workspaceRoot });
  const identity = { runId, incidentId, workflowRunId };
  const plan: InvestigationPlan = { incidentId, probableRootCause: fixture.cause, confidence: fixture.confidence,
    evidenceCitations: repair ? fixtureCitations(repair.edits) : [], similarMemoryIds: [],
    repairEligibility: repair ? 'ELIGIBLE' : 'ESCALATE', escalationReason: escalation,
    remediationPlan: { targetFiles: repair?.edits.map(({ file }) => file) ?? [],
      constraints: ['Limit the repair to cited source files; do not suppress rules or weaken checks.'],
      expectedChecks: repair ? ['typecheck', 'test', 'lint', 'build', 'SonarQube PR Quality Gate'] : [],
      doNotTouch: ['.github/workflows', 'sonar-project.properties'] } };
  let currentStage: IncidentState | undefined;
  let attempt = 0;
  const completedStages = new Set<IncidentState>();

  const record = (event: RunEventRecord & { incidentId: string }) => {
    database.recordIncidentEvent(event);
    log.writeEvent(event);
  };

  function advance(stage: IncidentState, evidence: Record<string, unknown> = {}, investigation?: InvestigationPlan): string {
    const checkpointId = `${workflowRunId}:a${String(attempt)}:${stage}`;
    const startedAtUtc = tick();
    const [agent, action] = actions[stage] ?? [undefined, 'save-checkpoint'];
    const timestamp = agent === undefined ? startedAtUtc : tick();
    const details = RunEventRecordSchema.shape.details.unwrap().parse({ ...evidence, mode, attempt, from: currentStage ?? null, to: stage,
      ...(agent === undefined ? {} : { runtimeRunId: checkpointId }) });
    if (currentStage) completedStages.add(currentStage);
    database.updateIncidentStage(incidentId, stage, investigation);
    database.saveIncidentCheckpoint({ incidentId, workflowRunId, checkpointId, createdAtUtc: timestamp, checkpoint: details,
      currentStage: stage, completedStages: [...completedStages], attempt });
    if (agent) database.recordAgentRun({ incidentId, checkpointId, runtimeRunId: checkpointId, agent, status: 'succeeded',
      startedAtUtc, endedAtUtc: timestamp });
    record({ ...identity, timestamp, kind: currentStage === undefined ? 'incident.detected'
      : attempt > 0 ? 'remediation.transition' : 'incident.transition', checkpointId, stage, action, details,
      ...(agent === undefined ? {} : { agent, result: 'succeeded', durationMs: Date.parse(timestamp) - Date.parse(startedAtUtc) }) });
    currentStage = stage;
    return checkpointId;
  }

  const receipts = new Map<string, string>();
  function receipt(operation: string, outcome: Details): void {
    const idempotencyKey = `demo:${operation}:${incidentId}:a${String(attempt)}`;
    database.recordSideEffectStart({ idempotencyKey, incidentId, operation, startedAtUtc: tick() });
    database.recordSideEffectOutcome(idempotencyKey, { status: 'SUCCEEDED', endedAtUtc: tick(), outcome: { mode, ...outcome } });
    receipts.set(operation, idempotencyKey);
  }

  function recover(checkpointId: string, ceTaskId: string | undefined): void {
    record({ ...identity, checkpointId, timestamp: tick(), kind: 'recovery.interrupted', stage: 'SONAR_PENDING',
      action: 'simulate-restart', details: { mode, attempt, ceTaskId: ceTaskId ?? null } });
    for (const [operation, idempotencyKey] of receipts) {
      const replay = database.recordSideEffectStart({ idempotencyKey, incidentId, operation, startedAtUtc: tick() });
      if (replay.status !== 'SUCCEEDED') throw new Error('DEMO recovery unexpectedly reopened a side effect');
    }
    const recovery: RecoveryEvent = { runId, mode, incidentId, detectedAtUtc: tick(500), interruptedStage: 'SONAR_PENDING',
      resumedStage: 'SONAR_PENDING', resumedFromCheckpointId: checkpointId, recoveryDurationMs: 500 + receipts.size * 100,
      duplicatesPrevented: ['Duplicate repair branch prevented', 'Duplicate patch commit prevented', 'Duplicate draft PR prevented'],
      reconciledEffects: [...receipts.values()] };
    database.recordRecoveryEvent(recovery);
    log.writeRecovery(recovery);
    record({ ...identity, checkpointId, timestamp: recovery.detectedAtUtc, kind: 'recovery.resumed', stage: recovery.resumedStage,
      action: 'resume-from-checkpoint', durationMs: recovery.recoveryDurationMs, details: { mode, attempt, ceTaskId: ceTaskId ?? null } });
  }

  function repairAttempt(sample: RepairFixture, retry: boolean): void {
    const edits = retry && sample.retryEdits ? sample.retryEdits : sample.edits;
    const branchName = `nightops/fix-${incidentId.toLowerCase()}-a${String(attempt)}`;
    const patch: RepairPatch = { ...fixtureDiff(edits), incidentId, attempt, branchName,
      worktreePath: join(workspaceRoot, 'worktrees', branchName.slice('nightops/'.length)),
      tirionSessionId: `${workflowRunId}:tirion:a${String(attempt)}`, tirionExitCode: 0,
      tirionSummary: retry ? 'DEMO: Add an explicit comparator for service names; day ordering is still implicit.' : `DEMO: ${sample.repair}`,
      beforeCommitSha: input.commitSha, afterCommitSha: commit(`${incidentId}:attempt:${String(attempt)}`) };
    database.updateRemediationFields(incidentId, { attempt, branchName });
    advance('REPAIR_STARTED', { branchName });
    if (sample.recover) receipt('git_worktree_branch', { branchName, worktreePath: patch.worktreePath });
    database.updateRemediationFields(incidentId, { attempt, branchName, repairPatch: patch });
    advance('PATCH_CREATED', { changedFiles: patch.changedFiles, afterCommitSha: patch.afterCommitSha });
    if (sample.recover) receipt('git_commit_patch', { branchName, afterCommitSha: patch.afterCommitSha });

    const testsAfter: TestCounts = { passed: 32, failed: 0, skipped: 0 };
    const testsBefore: TestCounts = { passed: testsAfter.passed - sample.failedTests.length, failed: sample.failedTests.length, skipped: 0 };
    advance('TESTING', { testsBefore });
    const local: VerificationVerdict = { incidentId, attempt, testsBefore, testsAfter, prState: 'NONE', verdict: 'LOCAL_PASSED',
      checks: ['test', 'build', 'typecheck', 'lint'].map((name) => ({ name, exitCode: 0, timedOut: false, stderr: '',
        ...(name === 'test' ? { stdout: `DEMO Vitest: Tests ${String(testsAfter.passed)} passed`, testCounts: testsAfter }
          : { stdout: `DEMO: ${name} completed successfully` }) })) };
    const fields = { attempt, branchName, repairPatch: patch };
    database.updateRemediationFields(incidentId, { ...fields, verificationVerdict: local });
    advance('TESTS_PASSED', { testsAfter });

    const prNumber = sample.number + (retry ? 20 : 0);
    const prUrl = `https://example.invalid/demo/local/pull/${String(prNumber)}`;
    const draft = { ...local, prNumber, prUrl, prState: 'DRAFT' } as const;
    const firstIssue = sonarIssueKeys[0];
    const sonarReport = qualityReport(sample, attempt, prNumber, retry && sample.issue && firstIssue ? [{ ...sample.issue, key: firstIssue }] : []);
    const pending: SonarReport = { status: 'PENDING', notes: 'DEMO: Waiting for the simulated Sonar compute task.',
      ...(sonarReport.ceTaskId ? { ceTaskId: sonarReport.ceTaskId } : {}) };
    const draftFields = { ...fields, prNumber, prUrl };
    if (sample.recover) receipt('github_draft_pr', { branchName, prNumber, prUrl });
    database.updateRemediationFields(incidentId, { ...draftFields, verificationVerdict: { ...draft, sonarReport: pending } });
    const sonarCheckpoint = advance('SONAR_PENDING', { sonarReport: pending, prNumber, prState: draft.prState });
    if (sample.recover) recover(sonarCheckpoint, sonarReport.ceTaskId);

    const decision = evaluateVerificationGate({ ...local, sonar: sonarReport });
    if ('feedback' in decision) {
      const verdict = { ...draft, sonarReport, feedback: decision.feedback, verdict: decision.status === 'RETRY' ? 'RETRY_NEEDED' : 'BLOCKED' } as const;
      database.updateRemediationFields(incidentId, { ...draftFields, verificationVerdict: verdict });
      advance(decision.status === 'RETRY' ? 'RETRY_PENDING' : 'BLOCKED', { verificationVerdict: verdict });
      return;
    }
    if (decision.status !== 'SONAR_PASSED') throw new Error('DEMO PR promotion requires passing Sonar evidence');
    database.updateRemediationFields(incidentId, { ...draftFields, verificationVerdict: { ...draft, sonarReport } });
    advance('SONAR_PASSED', { sonarReport });
    if (sample.recover) receipt('github_pr_ready', { prNumber, prUrl });
    database.updateRemediationFields(incidentId, { ...draftFields,
      verificationVerdict: { ...draft, sonarReport, prState: 'READY', verdict: 'VERIFIED_PR_READY' } });
    advance('PR_READY', { prNumber, prState: 'READY' });
  }

  advance('DETECTED');
  advance('INVESTIGATING');
  if (!repair) advance('ESCALATED', {}, plan);
  else {
    advance('INVESTIGATED', {}, plan);
    attempt = 1;
    advance('REPAIR_PLANNED');
    repairAttempt(repair, repair.retryEdits !== undefined);
    if (repair.retryEdits) {
      attempt = 2;
      repairAttempt(repair, false);
    }
  }
  const incident = database.getIncident(incidentId);
  if (!incident) throw new Error('DEMO incident was not persisted');
  const checkpoints = database.listIncidentCheckpoints(incidentId);
  const agentRuns = database.listAgentRuns(incidentId);
  const passport = buildEvidencePassport({ shift, incident, checkpoints, agentRuns, recoveryEvents: database.listRecoveryEvents(runId) });
  if (repair) {
    passport.testsBefore.failedNames = [...repair.failedTests];
    passport.testsAfter.newlyPassingNames = [...repair.failedTests];
    if (repair.issue) {
      passport.evidenceCollected.sonarSnapshotBefore = { codeSmells: sonarIssueKeys.length, qualityGate: 'ERROR' };
      passport.sonarReport.newIssuesCount = 0;
      passport.sonarReport.resolvedIssuesCount = sonarIssueKeys.length;
    }
  }
  const saved = database.upsertEvidencePassport(passport);
  log.writeIncidentSnapshot(incidentId, { incident, passport: saved, checkpoints, agentRuns });
}
