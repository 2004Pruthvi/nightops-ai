import { buildEvidencePassport, normalizeIncidentEvidence } from '@nightops/agents';
import { RunLogWriter, type AgentRun, type NightOpsDatabase } from '@nightops/persistence';
import { composeMorningReport, writeMorningReportArtifacts } from '@nightops/reporting';
import { createRunId, redactJsonRecord, ShiftSummarySchema, type IncidentState, type RecoveryEvent, type ShiftRun, type TriageInput } from '@nightops/shared';

const verifiedStages = ['INVESTIGATING', 'INVESTIGATED', 'REPAIR_PLANNED', 'REPAIR_STARTED', 'PATCH_CREATED', 'TESTING',
  'TESTS_PASSED', 'SONAR_PENDING', 'SONAR_PASSED', 'PR_READY'] as const;
const agentAt: Partial<Record<IncidentState, AgentRun['agent']>> = {
  INVESTIGATING: 'sentinel', INVESTIGATED: 'investigator', ESCALATED: 'investigator', PATCH_CREATED: 'repair-engineer', PR_READY: 'quality-guardian',
};

interface Scenario { database: NightOpsDatabase; log: RunLogWriter; shift: ShiftRun; root: string; now: () => string }

function sampleIncident({ database, log, shift, root, now }: Scenario, verified: boolean) {
  const { runId } = shift;
  const summary = verified ? 'Deployment health check regressed' : 'Deployment fault has no corroborating trace';
  const input: TriageInput = { repository: 'demo/local', commitSha: 'd'.repeat(40), workflowRunId: null, jobId: null,
    failureCategory: 'CI_TEST_FAILURE', severity: verified ? 'HIGH' : 'LOW', sonarIssueKeys: [], detectedAtUtc: now(),
    target: `${summary} (${runId})`, evidence: [`DEMO: ${summary}. Simulated log entry; no external system was contacted.`] };
  const envelope = normalizeIncidentEvidence(input);
  const { incidentId } = envelope;
  const workflowRunId = `demo:${incidentId}`;
  database.upsertIncident(envelope, { runId, workflowRunId, input, workspaceRoot: root });
  const completedStages: IncidentState[] = [];
  const attempt = verified ? 1 : 0;
  for (const stage of verified ? verifiedStages : ['INVESTIGATING', 'ESCALATED'] as const) {
    const from = completedStages.at(-1) ?? 'DETECTED';
    const checkpointId = `${workflowRunId}:${stage}`;
    const timestamp = now();
    const agent = agentAt[stage];
    const event = { runId, incidentId, workflowRunId, checkpointId, timestamp, kind: 'demo.transition', stage, action: 'save-checkpoint',
      details: { mode: 'DEMO', from, to: stage }, ...(agent === undefined ? {} : { agent, result: 'succeeded', durationMs: 100 }) };
    database.updateIncidentStage(incidentId, stage, stage === 'INVESTIGATED' || stage === 'ESCALATED' ? {
      incidentId, probableRootCause: verified ? 'Simulated readiness response did not match the contract' : 'Unconfirmed',
      confidence: verified ? 0.9 : 0.2, evidenceCitations: [], similarMemoryIds: [], repairEligibility: verified ? 'ELIGIBLE' : 'ESCALATE',
      escalationReason: verified ? null : 'DEMO: source evidence required before repair',
      remediationPlan: { targetFiles: verified ? ['src/readiness.ts'] : [], constraints: [], expectedChecks: [], doNotTouch: [] },
    } : undefined);
    database.saveIncidentCheckpoint({ incidentId, workflowRunId, checkpointId, createdAtUtc: timestamp,
      checkpoint: event.details, currentStage: stage, completedStages: [...completedStages], attempt });
    if (agent) database.recordAgentRun({ incidentId, checkpointId, runtimeRunId: checkpointId, agent, status: 'succeeded',
      startedAtUtc: new Date(Date.parse(timestamp) - 100).toISOString(), endedAtUtc: timestamp });
    database.recordIncidentEvent(event);
    log.writeEvent(agent ? { ...event, details: { ...event.details, runtimeRunId: checkpointId } } : event);
    completedStages.push(stage);
    if (stage === 'SONAR_PASSED') sampleRecovery({ database, log, shift, root, now }, incidentId, checkpointId);
  }
  if (verified) sampleVerification(database, incidentId);
  const incident = database.getIncident(incidentId);
  if (!incident) throw new Error('DEMO incident was not persisted');
  const passport = database.upsertEvidencePassport(buildEvidencePassport({ shift, incident, recoveryEvents: database.listRecoveryEvents(runId),
    checkpoints: database.listIncidentCheckpoints(incidentId), agentRuns: database.listAgentRuns(incidentId) }));
  log.writeIncidentSnapshot(incidentId, { incident, passport });
  return incident;
}

function sampleRecovery({ database, log, shift, now }: Scenario, incidentId: string, checkpointId: string): void {
  const startedAtUtc = now();
  const key = `demo:create_pr:${incidentId}`;
  database.recordSideEffectStart({ idempotencyKey: key, incidentId, operation: 'create_pr', startedAtUtc });
  database.recordSideEffectOutcome(key, { status: 'SUCCEEDED', endedAtUtc: now(), outcome: { mode: 'DEMO', externalId: 'DEMO-42' } });
  const recovery: RecoveryEvent = { runId: shift.runId, mode: 'DEMO', incidentId, detectedAtUtc: now(),
    interruptedStage: 'SONAR_PASSED', resumedStage: 'SONAR_PASSED', resumedFromCheckpointId: checkpointId,
    duplicatesPrevented: ['Duplicate PR creation prevented (DEMO)'], reconciledEffects: [key], recoveryDurationMs: 300 };
  database.recordRecoveryEvent(recovery);
  log.writeRecovery(recovery);
  const event = { runId: shift.runId, incidentId, checkpointId, timestamp: recovery.detectedAtUtc, kind: 'recovery.resumed',
    action: 'resume-from-checkpoint', stage: recovery.resumedStage, durationMs: recovery.recoveryDurationMs, details: { mode: 'DEMO' } };
  database.recordIncidentEvent(event);
  log.writeEvent(event);
}

function sampleVerification(database: NightOpsDatabase, incidentId: string): void {
  const prUrl = 'https://example.invalid/demo/pull/42';
  const branchName = 'nightops/fix-demo-a1';
  const attempt = 1;
  database.updateRemediationFields(incidentId, { attempt, branchName, prNumber: 42, prUrl, repairPatch: {
    incidentId, attempt, worktreePath: 'demo/worktree', branchName, tirionSessionId: 'DEMO-session', tirionExitCode: 0,
    tirionSummary: 'DEMO: simulated readiness contract correction', beforeCommitSha: 'd'.repeat(40), afterCommitSha: 'e'.repeat(40),
    changedFiles: [{ path: 'src/readiness.ts', insertions: 1, deletions: 1 }],
    unifiedDiff: '--- a/src/readiness.ts\n+++ b/src/readiness.ts\n@@ -1 +1 @@\n-return "starting";\n+return "ready";',
  }, verificationVerdict: { incidentId, attempt, testsBefore: { passed: 8, failed: 1, skipped: 0 },
    testsAfter: { passed: 9, failed: 0, skipped: 0 }, checks: ['test', 'build', 'typecheck', 'lint'].map((name) =>
      ({ name, exitCode: 0, timedOut: false, stdout: 'DEMO: simulated check passed', stderr: '' })),
    sonarReport: { status: 'OK', notes: 'DEMO: simulated gate passed', gateUrl: 'https://example.invalid/demo/quality' },
    verdict: 'VERIFIED_PR_READY', prState: 'READY', prNumber: 42, prUrl } });
}

/** Simulated offsets and outcomes are deterministic; run identity and base time are fresh each invocation. */
export function seedDemo(database: NightOpsDatabase, runsDir: string, reportsDir: string, root: string): ShiftRun {
  let tick = Date.now() - 10_000;
  const now = () => new Date(tick += 100).toISOString();
  const runId = createRunId('DEMO');
  const log = new RunLogWriter(runsDir, runId, 'DEMO');
  const startedAtUtc = now();
  const shift = database.createShiftRun({ runId, mode: 'DEMO', status: 'RUNNING', startedAtUtc, endedAtUtc: null });
  log.writeEvent({ runId, kind: 'shift.started', timestamp: startedAtUtc, details: { mode: 'DEMO' } });
  const scenario = { database, log, shift, root, now };
  const incidents = [sampleIncident(scenario, true), sampleIncident(scenario, false)];
  const reportAt = now();
  const endedAtUtc = now();
  const final = database.updateShiftRun(runId, { status: 'COMPLETED', endedAtUtc });
  const report = composeMorningReport(database, runId, new Date(reportAt));
  writeMorningReportArtifacts({ report, reportsDir, runDirectory: log.directory });
  log.writeEvent({ runId, kind: 'morning-briefing.completed', timestamp: reportAt, agent: 'morning-briefing', action: 'write-artifacts',
    result: 'SUCCEEDED', details: { mode: 'DEMO' } });
  log.writeEvent({ runId, kind: 'shift.completed', timestamp: endedAtUtc, details: { mode: 'DEMO' } });
  const summary = ShiftSummarySchema.parse({ ...final, targetDurationMinutes: 1, pollIntervalSeconds: 1, lastPollAtUtc: null,
    pollCount: 0, idlePollCount: 0, activePollCount: 0, regressionChecks: [],
    incidents: incidents.map(({ incidentId, currentStage }) => ({ incidentId, currentStage })),
    counts: { incidentsTotal: incidents.length, repairsVerified: report.counts.fixedIncidents, recoveryEvents: report.counts.recoveryEvents,
      agentActions: log.readEvents().filter(({ agent }) => agent !== undefined).length } });
  log.writeSummary(redactJsonRecord(summary));
  return final;
}
