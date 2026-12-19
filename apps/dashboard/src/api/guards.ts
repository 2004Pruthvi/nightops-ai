import type { AgentsView, DemoScenario, DemoState, EvidencePassport, IncidentDetails, IntegrationsStatus,
  MorningReportView, Overview, RecoveryView, ReplayRun, ReplayRunBundle, RunEventRecord, ShiftControl } from './types.js';

export type RecordValue = Record<string, unknown>;
export const record = (value: unknown): value is RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string';
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const timestamp = (value: unknown): value is string => string(value) && Number.isFinite(Date.parse(value));
const nullable = (value: unknown, guard: (item: unknown) => boolean) => value === null || guard(value);
const array = (value: unknown, guard: (item: unknown) => boolean) => Array.isArray(value) && value.every(guard);
const keys = (value: RecordValue, fields: string[], guard: (item: unknown) => boolean) => fields.every((field) => guard(value[field]));
const listed = (value: unknown, choices: readonly string[]) => string(value) && choices.includes(value);
const shiftMode = (value: unknown) => listed(value, ['SHIFT', 'DEMO']);
const stages = ['DETECTED', 'INVESTIGATING', 'INVESTIGATED', 'REPAIR_PLANNED', 'REPAIR_STARTED', 'PATCH_CREATED', 'TESTING',
  'TESTS_PASSED', 'SONAR_PENDING', 'SONAR_PASSED', 'PR_READY', 'RETRY_PENDING', 'ESCALATED', 'BLOCKED', 'FAILED', 'REPORTED', 'COMPLETED'] as const;
export const incidentStage = (value: unknown): value is IncidentDetails['currentStage'] => listed(value, stages);
const outcome = (value: unknown) => listed(value, ['PR_READY', 'ESCALATED', 'BLOCKED', 'FAILED']);
export const approvalStatus = (value: unknown): value is EvidencePassport['nextDeveloperAction']['humanApprovalStatus'] =>
  listed(value, ['PENDING_REVIEW', 'APPROVED', 'CHANGES_REQUESTED', 'ESCALATED']);

export const isControl = (value: unknown): value is ShiftControl => record(value) && listed(value.state, ['RUNNING', 'PAUSED', 'STOPPED']) &&
  nullable(value.updatedAtUtc, timestamp) && nullable(value.reason, string);
const shift = (value: unknown) => record(value) && string(value.runId) && shiftMode(value.mode) &&
  listed(value.status, ['RUNNING', 'COMPLETED', 'INTERRUPTED']) && timestamp(value.startedAtUtc) && nullable(value.endedAtUtc, timestamp);
const validation = (value: unknown) => record(value) && typeof value.valid === 'boolean' && array(value.errors, string) &&
  keys(value, ['elapsedMs', 'elapsedHours', 'actualElapsedMs'], number) && typeof value.meetsMinimumSixHours === 'boolean' &&
  shiftMode(value.mode) && listed(value.validationPhase, ['IN_PROGRESS_BELOW_MIN', 'MIN_HOURS_REACHED', 'VALIDATED', 'INVALID']);
const regression = (value: unknown) => record(value) && timestamp(value.timestamp) && keys(value, ['exitCode', 'durationMs'], number) &&
  typeof value.timedOut === 'boolean' && (value.diagnosticTail === undefined || string(value.diagnosticTail));
const regressionCounts = (value: unknown) => record(value) && keys(value, ['total', 'passed', 'failed', 'timedOut', 'consecutiveFailures'], number) &&
  typeof value.recoveredAfterFailure === 'boolean' && nullable(value.lastPassedAtUtc, timestamp);
const countsByName = (value: unknown) => record(value) && Object.values(value).every(number);
const eventOptional = ['incidentId', 'workflowRunId', 'checkpointId', 'agent', 'stage', 'action', 'result', 'error'];
const event = (value: unknown): value is RunEventRecord => record(value) && string(value.runId) && timestamp(value.timestamp) && string(value.kind) &&
  keys(value, eventOptional, (item) => item === undefined || string(item)) && (value.durationMs === undefined || number(value.durationMs)) &&
  (value.details === undefined || record(value.details)) && (value.evidenceRefs === undefined || array(value.evidenceRefs, string));
const agent = (value: unknown) => record(value) && keys(value, ['agentId', 'displayName', 'responsibility', 'status', 'operationalState'], string) &&
  keys(value, ['completedTasksCount', 'retryCount', 'memoryHitsCount'], number) && array(value.allowedTools, string) && array(value.evidenceRefs, string);
const handoff = (value: unknown) => record(value) && keys(value, ['incidentId', 'checkpointId', 'runtimeRunId', 'agent', 'status'], string) &&
  timestamp(value.startedAtUtc) && timestamp(value.endedAtUtc);
export const isAgents = (value: unknown): value is AgentsView => record(value) && array(value.agents, agent) && array(value.handoffs, handoff) &&
  array(value.recentHandoffActions, event);
const repositories = (value: unknown) => record(value) && keys(value, ['repository', 'status'], string) &&
  keys(value, ['incidentsDetected', 'activeIncidents', 'fixedIncidents', 'escalations'], number) && nullable(value.lastScanAtUtc, timestamp);
const integration = (value: unknown, id?: string) => record(value) && (id === undefined || value.id === id) &&
  keys(value, ['id', 'name', 'details'], string) && listed(value.status, ['CONFIGURED', 'DEGRADED', 'MISSING_TOKEN', 'LOCAL', 'DISABLED']) &&
  nullable(value.lastError, string);
const baseline = (value: unknown) => record(value) && value.branch === 'main' && value.baselineOnly === true &&
  value.neverSubstitutesPrGate === true && sonar(value.qualityGate) && nullable(value.measures, record);
export const isIntegrations = (value: unknown): value is IntegrationsStatus => record(value) && integration(value.github, 'github') &&
  integration(value.omega, 'omega') && integration(value.tirion, 'tirion') && record(value.sonarqube) && integration(value.sonarqube, 'sonarqube') &&
  (value.sonarqube.mainBaseline === undefined || baseline(value.sonarqube.mainBaseline));
const kpis = (value: unknown) => record(value) && keys(value, ['incidentsDetected', 'repairsVerified', 'prsReady', 'escalations', 'blockedOrFailed',
  'recoveriesCount', 'activeAgents', 'totalAgents', 'repositoriesMonitored', 'scansCompleted', 'successfulScans', 'failedScans'], number) &&
  keys(value, ['verifiedSuccessRate', 'averageRepairDurationMs'], (item) => nullable(item, number)) && string(value.qualityGateStatus);
const shiftTelemetry = (value: unknown) => record(value) && shift(value) && number(value.elapsedMs) && string(value.healthySummary) &&
  string(value.schedulerStatus) && array(value.regressionChecks, regression) && regressionCounts(value.regressionSummary) &&
  keys(value, ['workflowsInspected', 'jobsInspected', 'sonarIssuesExamined'], (item) => nullable(item, number)) &&
  nullable(value.ignoredReasons, countsByName) && nullable(value.nextCycleAtUtc, timestamp) && validation(value.evidenceValidation);
export const isOverview = (value: unknown): value is Overview => record(value) && typeof value.hasData === 'boolean' && isControl(value.control) &&
  nullable(value.shift, shiftTelemetry) && kpis(value.kpis) && array(value.recentEvents, event) && array(value.agentTopology, agent) &&
  array(value.stageDistribution, (item) => record(item) && incidentStage(item.stage) && number(item.count)) &&
  array(value.repositories, repositories) && array(value.integrationsSummary, (item) => integration(item));

const incident = (value: unknown) => record(value) && keys(value, ['incidentId', 'runId', 'repository', 'commitSha', 'workflowRunId',
  'failureCategory', 'severity'], string) && timestamp(value.detectedAtUtc) && incidentStage(value.currentStage) && array(value.sanitizedEvidence, string) &&
  array(value.sonarIssueKeys, string) && record(value.input) && string(value.input.target) &&
  nullable(value.plan, (item) => record(item) && string(item.probableRootCause) && array(item.evidenceCitations, record) && array(item.similarMemoryIds, string));
const recoveryEvent = (value: unknown) => record(value) && keys(value, ['runId', 'incidentId'], string) && timestamp(value.detectedAtUtc) &&
  incidentStage(value.interruptedStage) && incidentStage(value.resumedStage) && array(value.duplicatesPrevented, string) && number(value.recoveryDurationMs) &&
  (value.reconciledEffects === undefined || array(value.reconciledEffects, string));
const developerAction = (value: unknown) => record(value) && approvalStatus(value.humanApprovalStatus) && array(value.checklist, string);
function sonar(value: unknown): boolean {
  return record(value) && nullable(value.status, string) && string(value.notes) &&
    (value.conditions === undefined || nullable(value.conditions, (items) => array(items, record)));
}
const rootCause = (value: unknown) => record(value) && string(value.summary) && array(value.citations, record);
export const isPassport = (value: unknown): value is EvidencePassport => record(value) && keys(value, ['runId', 'incidentId', 'repository', 'severity',
  'repairSelectionRationale'], string) && outcome(value.outcomeStage) && shiftMode(value.mode) && timestamp(value.detectedAtUtc) &&
  record(value.whatFailed) && string(value.whatFailed.summary) && array(value.whatFailed.sonarIssueKeys, string) &&
  record(value.evidenceCollected) && array(value.evidenceCollected.logExcerpts, string) && array(value.evidenceCollected.referencedFiles, string) &&
  rootCause(value.rootCause) && array(value.changedFiles, record) && record(value.tirionOutput) && nullable(value.tirionOutput.unifiedDiff, string) &&
  record(value.testsBefore) && record(value.testsAfter) && array(value.testsAfter.checks, record) && sonar(value.sonarReport) &&
  record(value.interruptionHistory) && array(value.interruptionHistory.events, record) && developerAction(value.nextDeveloperAction) &&
  array(value.agentHandoffTimeline, record);
const checkpoint = (value: unknown) => record(value) && string(value.incidentId) && string(value.checkpointId) && timestamp(value.createdAtUtc) && number(value.attempt);
const detail = (value: unknown) => record(value) && incident(value) && nullable(value.passport, isPassport) && nullable(value.outcome, outcome) &&
  typeof value.passportPersisted === 'boolean' && number(value.attempt) && array(value.events, event) && array(value.agentRuns, handoff) &&
  array(value.checkpoints, checkpoint) && array(value.recoveryEvents, recoveryEvent);
export const isIncidents = (value: unknown): value is { incidents: IncidentDetails[] } => record(value) && array(value.incidents, detail);
const effect = (value: unknown) => record(value) && keys(value, ['idempotencyKey', 'operation', 'status'], string) && timestamp(value.startedAtUtc);
export const isRecovery = (value: unknown): value is RecoveryView => record(value) && record(value.summary) &&
  array(value.recoveries, recoveryEvent) && array(value.checkpoints, checkpoint) && array(value.journal, effect) && array(value.sideEffects, effect);
const reportEntry = (value: unknown) => record(value) && string(value.incidentId) && string(value.failure) && rootCause(value.rootCause) && developerAction(value.action);
const monitoring = (value: unknown) => record(value) && array(value.repositories, string) && countsByName(value.ignoredReasons) &&
  keys(value, ['pollsCompleted', 'idlePolls', 'activePolls', 'pollErrors', 'workflowsInspected', 'jobsInspected', 'sonarIssuesExamined'], number);
const measured = (value: unknown) => record(value) && keys(value, ['avgDetectToInvestigateMs', 'avgRepairMs', 'avgVerifyMs', 'avgRecoveryMs'],
  (item) => nullable(item, number));
const regressionReport = (value: unknown) => record(value) && regressionCounts(value) && array(value.checks, regression);
const report = (value: unknown) => record(value) && string(value.runId) && shiftMode(value.mode) && string(value.headline) && timestamp(value.generatedAtUtc) &&
  record(value.counts) && keys(value.counts, ['totalIncidents', 'fixedIncidents', 'unresolvedIncidents', 'inProgressIncidents', 'readyPullRequests', 'recoveryEvents'], number) &&
  array(value.fixedIncidents, reportEntry) && array(value.unresolvedIncidents, reportEntry) && array(value.inProgressIncidents, record) &&
  array(value.qualityGates, sonar) && array(value.recoveryEvents, recoveryEvent) && array(value.readyPullRequests, record) &&
  array(value.nextRecommendedActions, (item) => record(item) && string(item.incidentId) && array(item.checklist, string)) &&
  (value.executiveSummary === undefined || string(value.executiveSummary)) && (value.monitoringSummary === undefined || monitoring(value.monitoringSummary)) &&
  (value.regressionSummary === undefined || regressionReport(value.regressionSummary)) && (value.measuredDurationsMs === undefined || measured(value.measuredDurationsMs)) &&
  (value.shiftRecommendedActions === undefined || array(value.shiftRecommendedActions, string));
export const isReport = (value: unknown): value is MorningReportView => record(value) && typeof value.hasReport === 'boolean' &&
  nullable(value.report, report) && nullable(value.evidenceValidation, validation);

export const demoScenarios = ['full-suite', 'end-to-end-repair', 'ts-compile', 'unit-test', 'sonar-smell', 'retry-success',
  'low-confidence-escalation', 'crash-recovery', 'verification-blocked'] as const satisfies readonly DemoScenario[];
export const isDemo = (value: unknown): value is DemoState => record(value) && listed(value.scenario, demoScenarios) &&
  array(value.scenarios, (item) => listed(item, demoScenarios)) && isOverview(value.overview) && isAgents(value.agents) &&
  array(value.incidents, detail) && isRecovery(value.recovery) && isReport(value.report);
export const isReplayRuns = (value: unknown): value is { runs: ReplayRun[] } => record(value) && array(value.runs, (item) =>
  record(item) && shift(item) && keys(item, ['elapsedMs', 'pollCount', 'incidentsTotal', 'repairsVerified', 'recoveryEvents'], number));
const summary = (value: unknown) => record(value) && shift(value) && keys(value, ['targetDurationMinutes', 'pollIntervalSeconds', 'pollCount',
  'idlePollCount', 'activePollCount'], number) && array(value.regressionChecks, regression);
export const isReplayBundle = (value: unknown): value is ReplayRunBundle => record(value) && nullable(value.summary, summary) &&
  array(value.events, event) && array(value.recoveries, recoveryEvent) && array(value.incidents, incident) && array(value.passports, isPassport) &&
  nullable(value.report, report) && validation(value.evidenceValidation);
export const isApproval = (value: unknown): value is { incidentId: string; humanApprovalStatus: EvidencePassport['nextDeveloperAction']['humanApprovalStatus']; passport: EvidencePassport } =>
  record(value) && string(value.incidentId) && approvalStatus(value.humanApprovalStatus) && isPassport(value.passport);
