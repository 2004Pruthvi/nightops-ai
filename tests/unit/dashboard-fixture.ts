import type { AgentsView, DemoState, EvidencePassport, IncidentDetails, MorningReportView, Overview, RecoveryView, ReplayRun, ReplayRunBundle, RunEventRecord } from '../../apps/dashboard/src/api/types.js';

interface DashboardFixture {
  empty: Overview;
  overview: Overview;
  agents: AgentsView;
  incidents: { incidents: IncidentDetails[] };
  recovery: RecoveryView;
  report: MorningReportView;
}

// Browser-only test data. Keep the shape checked against the API DTOs without loading the server.
const runId = 'demo-00000000-0000-4000-8000-000000000001';
const startedAtUtc = '2026-01-01T00:00:00.000Z';
const endedAtUtc = '2026-01-01T00:00:02.000Z';
const repository = 'demo/local';
const verifiedId = 'INC-20260101-a1';
const escalatedId = 'INC-20260101-b2';
const workflowRunId = 'demo:readiness';
const checkpointId = `${workflowRunId}:SONAR_PASSED`;
const prUrl = 'https://example.invalid/demo/pull/42';
const diff = '--- a/src/readiness.ts\n+++ b/src/readiness.ts\n@@ -1 +1 @@\n-return "starting";\n+return "ready";';
const checks = [{ name: 'test', exitCode: 0, timedOut: false }];
const testCounts = { passed: 1, failed: 0, skipped: 0 };
const changedFiles = [{ path: 'src/readiness.ts', insertions: 1, deletions: 1 }];
const agentDefinitions = [
  ['sentinel', 'Sentinel', 'Detect failures and collect evidence.'],
  ['investigator', 'Investigator', 'Trace root causes and decide repair eligibility.'],
  ['repair-engineer', 'Repair Engineer', 'Prepare a scoped patch in an isolated worktree.'],
  ['quality-guardian', 'Quality Guardian', 'Verify test and quality gates before PR publication.'],
  ['morning-briefing', 'Morning Briefing', 'Publish the shift report and evidence.'],
] as const;

function makePassport(incidentId: string, outcomeStage: 'PR_READY' | 'ESCALATED', summary: string): EvidencePassport {
  const verified = outcomeStage === 'PR_READY';
  return {
    incidentId, runId, mode: 'DEMO', outcomeStage, repository, severity: verified ? 'HIGH' : 'LOW',
    whatFailed: { category: 'CI_TEST_FAILURE', workflowName: 'Deployment checks', workflowRunId: null, failedJobName: null, sonarIssueKeys: [], summary },
    failedAtUtc: startedAtUtc, detectedAtUtc: startedAtUtc,
    evidenceCollected: { logExcerpts: [`DEMO: ${summary}`], referencedFiles: verified ? ['src/readiness.ts'] : [], sonarSnapshotBefore: null },
    rootCause: { summary: verified ? 'Readiness did not match the contract' : 'Unconfirmed', confidence: verified ? 'high' : 'low', score: verified ? 0.9 : 0.2, citations: [] },
    repairSelectionRationale: verified ? 'Fix the readiness response' : 'Not enough evidence for repair',
    changedFiles: verified ? changedFiles : [],
    tirionOutput: { sessionId: null, beforeCommitSha: null, afterCommitSha: null, branchName: null, unifiedDiff: verified ? diff : null, summary },
    testsBefore: { passed: null, failed: null, skipped: null, failedNames: null },
    testsAfter: { ...(verified ? testCounts : { passed: null, failed: null, skipped: null }), newlyPassingNames: null,
      buildPassed: null, typecheckPassed: null, lintPassed: null, checks: verified ? checks : [] },
    sonarReport: { status: verified ? 'OK' : null, analysisId: null, ceTaskId: null,
      gateUrl: verified ? 'https://example.invalid/demo/quality' : null, newIssuesCount: null, resolvedIssuesCount: null, notes: summary, conditions: null },
    interruptionHistory: { wasInterrupted: false, recoveryCount: 0, events: [] },
    nextDeveloperAction: { humanApprovalStatus: verified ? 'PENDING_REVIEW' : 'ESCALATED', prNumber: verified ? 42 : null, prUrl: verified ? prUrl : null,
      prState: verified ? 'READY' : 'NONE', checklist: [verified ? 'Review the proposed patch' : 'Collect a corroborating trace'] },
    agentHandoffTimeline: [],
  };
}

function makeIncident(passport: EvidencePassport, workflowId: string): IncidentDetails {
  const { incidentId, severity, whatFailed, detectedAtUtc, outcomeStage, evidenceCollected } = passport;
  const { category: failureCategory, workflowRunId: sourceRunId, sonarIssueKeys, summary: target } = whatFailed;
  const commitSha = 'd'.repeat(40);
  return {
    incidentId, runId, repository, commitSha, workflowRunId: workflowId, jobId: null, failureCategory,
    severity, sanitizedEvidence: evidenceCollected.logExcerpts, sonarIssueKeys, detectedAtUtc, currentStage: outcomeStage,
    input: { repository, commitSha, workflowRunId: sourceRunId, jobId: null, failureCategory, severity, sonarIssueKeys,
      detectedAtUtc, target, evidence: evidenceCollected.logExcerpts },
    plan: null, mode: passport.mode, attempt: outcomeStage === 'PR_READY' ? 1 : 0, outcome: outcomeStage, passport, passportPersisted: true,
    checkpoints: [], agentRuns: [], recoveryEvents: [], events: [],
  };
}

function makeAgents(): AgentsView {
  const actions: RunEventRecord[] = [
    { runId, incidentId: verifiedId, kind: 'agent.completed', agent: 'sentinel', action: 'detect', result: 'succeeded', timestamp: startedAtUtc, checkpointId, durationMs: 0 },
    { runId, incidentId: verifiedId, kind: 'agent.completed', agent: 'investigator', action: 'investigate', result: 'succeeded', timestamp: endedAtUtc },
  ];
  return {
    agents: agentDefinitions.map(([agentId, displayName, responsibility]) => ({ agentId, displayName, responsibility, status: 'COMPLETED',
      currentIncidentId: null, lastAction: 'read-evidence', completedTasksCount: 1, latestCheckpointId: checkpointId, lastDurationMs: 100, lastUpdatedAtUtc: endedAtUtc,
      operationalState: 'COMPLETED', retryCount: 0, allowedTools: [], evidenceRefs: [checkpointId], lastInputSummary: null, lastOutputSummary: null, memoryHitsCount: 0 })),
    handoffs: [{ runtimeRunId: 'demo-sentinel', incidentId: verifiedId, checkpointId, agent: 'sentinel', status: 'succeeded',
      startedAtUtc, endedAtUtc, stage: 'SONAR_PASSED', target: 'investigator', durationMs: 2000 }],
    recentHandoffActions: actions,
  };
}

function makeRecovery(): RecoveryView {
  return {
    recoveries: [{ runId, incidentId: verifiedId, detectedAtUtc: endedAtUtc, interruptedStage: 'SONAR_PASSED', resumedStage: 'SONAR_PASSED',
      resumedFromCheckpointId: checkpointId, duplicatesPrevented: ['Duplicate PR creation prevented (DEMO)'], recoveryDurationMs: 300, mode: 'DEMO' }],
    checkpoints: [{ incidentId: verifiedId, stage: 'SONAR_PASSED', checkpointId, createdAtUtc: startedAtUtc, attempt: 1 }],
    sideEffects: [], journal: [{ idempotencyKey: `demo:create_pr:${verifiedId}`, incidentId: verifiedId, operation: 'create_pr',
      status: 'SUCCEEDED', startedAtUtc, endedAtUtc, outcome: { externalId: 'DEMO-42' } }],
    summary: { totalRecoveries: 1, duplicatesPrevented: 1, interruptedStages: 1, lastRecoveryDurationMs: 300, runRecoveryLogCount: 1 },
  };
}

function makeReport(shift: NonNullable<Overview['shift']>, verified: EvidencePassport, escalated: EvidencePassport,
  recoveryEvents: RecoveryView['recoveries']): MorningReportView {
  const summarize = ({ incidentId, outcomeStage, whatFailed, rootCause, nextDeveloperAction: action }: EvidencePassport) =>
    ({ incidentId, repository, failure: whatFailed.summary, outcomeStage, rootCause, action });
  return {
    hasReport: true,
    report: {
      runId, mode: 'DEMO', startedAtUtc, endedAtUtc, durationMs: shift.elapsedMs, generatedAtUtc: endedAtUtc,
      headline: 'Good morning, Pruthvi. Here is what happened while you were asleep.',
      counts: { totalIncidents: 2, fixedIncidents: 1, unresolvedIncidents: 1, inProgressIncidents: 0, readyPullRequests: 1, recoveryEvents: recoveryEvents.length },
      fixedIncidents: [{ ...summarize(verified), changedFiles, unifiedDiff: diff, testsBefore: verified.testsBefore, testsAfter: verified.testsAfter }],
      unresolvedIncidents: [summarize(escalated)], inProgressIncidents: [],
      qualityGates: [verified, escalated].map(({ incidentId, sonarReport }) => ({ incidentId, ...sonarReport })),
      recoveryEvents, readyPullRequests: [{ incidentId: verifiedId, repository, number: 42, url: prUrl }],
      nextRecommendedActions: [verified, escalated].map(({ incidentId, nextDeveloperAction }) => ({ incidentId, checklist: nextDeveloperAction.checklist })),
    },
    evidenceValidation: { valid: true, errors: [], elapsedMs: shift.elapsedMs, elapsedHours: shift.elapsedMs / 3_600_000,
      actualElapsedMs: shift.elapsedMs, meetsMinimumSixHours: false, validationPhase: 'VALIDATED', mode: 'DEMO', counts: { pollCount: 0, idlePollCount: 0, activePollCount: 0,
        incidentsTotal: 2, repairsVerified: 1, recoveryEvents: recoveryEvents.length, agentActions: 2 } },
  };
}

export function recordedFixture(fixture: DashboardFixture) {
  const { overview, agents, incidents, recovery, report } = fixture;
  const { shift } = overview;
  if (!shift || !report.evidenceValidation) throw new Error('Missing recorded fixture evidence');
  const run: ReplayRun = { runId, mode: 'DEMO', status: 'COMPLETED', startedAtUtc, endedAtUtc,
    elapsedMs: shift.elapsedMs, pollCount: 0, incidentsTotal: 2, repairsVerified: 1, recoveryEvents: 1 };
  const events: RunEventRecord[] = [
    { runId, timestamp: startedAtUtc, kind: 'shift.started' },
    { runId, timestamp: startedAtUtc, incidentId: verifiedId, kind: 'incident.detected', stage: 'DETECTED' },
    { runId, timestamp: '2026-01-01T00:00:01.000Z', incidentId: verifiedId, kind: 'remediation.transition', stage: 'REPAIR_STARTED' },
    { runId, timestamp: endedAtUtc, incidentId: verifiedId, kind: 'remediation.transition', stage: 'PR_READY' },
    { runId, timestamp: endedAtUtc, incidentId: verifiedId, kind: 'recovery.resumed' },
    { runId, timestamp: endedAtUtc, kind: 'morning-briefing.completed' },
  ];
  const replay: ReplayRunBundle = { summary: null, events, recoveries: recovery.recoveries, report: report.report,
    evidenceValidation: report.evidenceValidation, incidents: incidents.incidents.map((item) => ({ ...item, dedupeKey: 'a'.repeat(64), workspaceRoot: 'demo' })),
    passports: incidents.incidents.flatMap(({ passport }) => passport ? [passport] : []) };
  const demo: DemoState = { scenario: 'full-suite', scenarios: ['full-suite', 'end-to-end-repair', 'ts-compile', 'unit-test', 'sonar-smell', 'retry-success',
    'low-confidence-escalation', 'crash-recovery', 'verification-blocked'], overview, agents, incidents: incidents.incidents, recovery, report };
  return { run, replay, demo };
}

export function dashboardFixture(): DashboardFixture {
  const agents = makeAgents();
  const recovery = makeRecovery();
  const verified = makePassport(verifiedId, 'PR_READY', 'Deployment health check regressed');
  const escalated = makePassport(escalatedId, 'ESCALATED', 'Deployment fault has no corroborating trace');
  const incidents = { incidents: [
    { ...makeIncident(verified, workflowRunId), recoveryEvents: recovery.recoveries, events: agents.recentHandoffActions },
    makeIncident(escalated, 'demo:escalation'),
  ] };
  const empty: Overview = {
    hasData: false, shift: null, control: { state: 'RUNNING', updatedAtUtc: null, reason: null },
    kpis: { incidentsDetected: 0, repairsVerified: 0, prsReady: 0, escalations: 0, blockedOrFailed: 0, recoveriesCount: 0,
      activeAgents: 0, totalAgents: agents.agents.length, qualityGateStatus: 'NO_DATA', lastCheckpoint: null, repositoriesMonitored: 0,
      scansCompleted: 0, successfulScans: 0, failedScans: 0, verifiedSuccessRate: null, averageRepairDurationMs: null, lastSchedulerCheckpointId: null },
    repositories: [], integrationsSummary: [], stageDistribution: [], recentEvents: [], agentTopology: agents.agents.map((agent) => ({ ...agent, status: 'IDLE', lastAction: null,
      completedTasksCount: 0, latestCheckpointId: null, lastDurationMs: null, lastUpdatedAtUtc: null })),
  };
  const shift: NonNullable<Overview['shift']> = { runId, mode: 'DEMO', status: 'COMPLETED', startedAtUtc, endedAtUtc,
    elapsedMs: Date.parse(endedAtUtc) - Date.parse(startedAtUtc), plannedDurationMs: null, lastCheckpointId: checkpointId,
    lastCycleAtUtc: null, pollsCompleted: 0, idleCycles: 0, activeCycles: 0, pollErrorsCount: 0, pollIntervalSeconds: null,
    nextCycleAtUtc: null, workflowsInspected: null, jobsInspected: null, sonarIssuesExamined: null, ignoredReasons: null,
    regressionChecks: [], regressionSummary: { total: 0, passed: 0, failed: 0, timedOut: 0, consecutiveFailures: 0,
      recoveredAfterFailure: false, lastPassedAtUtc: null }, lastSchedulerCheckpointId: null, schedulerStatus: 'COMPLETED', healthySummary: 'Completed',
    evidenceValidation: { valid: false, errors: [], elapsedMs: 0, elapsedHours: 0, counts: null, actualElapsedMs: 0,
      meetsMinimumSixHours: false, mode: 'DEMO', validationPhase: 'INVALID' } };
  const overview: Overview = {
    ...empty, hasData: true, shift, agentTopology: agents.agents, recentEvents: agents.recentHandoffActions,
    kpis: { ...empty.kpis, incidentsDetected: 2, repairsVerified: 1, prsReady: 1, escalations: 1, recoveriesCount: 1,
      qualityGateStatus: 'OK', lastCheckpoint: checkpointId },
    stageDistribution: [{ stage: 'PR_READY', count: 1 }, { stage: 'ESCALATED', count: 1 }],
  };
  return { empty, overview, agents, incidents, recovery, report: makeReport(shift, verified, escalated, recovery.recoveries) };
}
