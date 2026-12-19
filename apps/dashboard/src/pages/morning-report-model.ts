import { validationLabel } from '../api/events.js';
import type { DashboardMode, MorningReportView } from '../api/types.js';
import { duration, unknown } from '../components/ui.js';

export type Report = NonNullable<MorningReportView['report']>;
export type ReportValidation = MorningReportView['evidenceValidation'];
export const noAutoMerge = 'NightOps never auto-merges. Approval records a human decision; merging remains a separate action in GitHub.';

export function reportSource(mode: DashboardMode, report?: Report): string {
  const simulated = mode === 'DEMO' || report?.mode === 'DEMO';
  const warning = 'DEMO MODE · Simulated report; not live overnight evidence.';
  if (mode === 'REPLAY') return `REPLAY SHIFT · Read-only recorded evidence.${simulated ? ` ${warning}` : ''}`;
  if (mode === 'LIVE') return simulated ? `LIVE SHIFT view · ${warning}` : 'LIVE SHIFT · Persisted run evidence.';
  return warning;
}

export function describeValidation(validation: ReportValidation, mode: DashboardMode, report: Report): string {
  if (!validation) return validationLabel(undefined);
  if (mode === 'DEMO' || report.mode === 'DEMO') {
    return `${validation.valid ? 'Simulated evidence validated' : 'Simulated evidence validation incomplete'} · The six-hour live requirement does not apply.`;
  }
  if (mode === 'REPLAY' && validation.validationPhase === 'IN_PROGRESS_BELOW_MIN') return 'The recorded shift had not yet reached six hours.';
  if (mode === 'REPLAY' && validation.validationPhase === 'MIN_HOURS_REACHED') return 'The recorded shift reached six hours before closeout.';
  return validationLabel(validation.validationPhase);
}

export function reportElapsed(report: Report, validation: ReportValidation): string {
  return duration(report.durationMs ?? (validation?.actualElapsedMs ? validation.actualElapsedMs : null));
}

export function reportMetrics({ counts }: Report): [string, number][] {
  return [['Incidents detected', counts.totalIncidents], ['Verified repairs', counts.fixedIncidents],
    ['Unresolved incidents', counts.unresolvedIncidents], ['Without a passport', counts.inProgressIncidents],
    ['PRs ready for review', counts.readyPullRequests], ['Recovery events', counts.recoveryEvents]];
}

interface PriorityAction { id: string; detail: string; checklist: string[] }
const priorities = [
  ['critical', 'Critical', 'Blocked, failed or escalated work. Priority reflects the workflow outcome, not incident severity.'],
  ['review', 'Requires Review', 'Changes or a recorded decision are still needed on a proposed repair.'],
  ['info', 'Informational', 'Approved repairs and recorded work without a passport that does not show a blocker.'],
] as const;
const reviewNow = new Set(['BLOCKED', 'FAILED', 'ESCALATED']);

export function prioritizedActions(report: Report) {
  const all = { critical: [] as PriorityAction[], review: [] as PriorityAction[], info: [] as PriorityAction[] };
  const checklists = new Map(report.nextRecommendedActions.map(({ incidentId, checklist }) => [incidentId, checklist]));
  for (const { incidentId, action, outcomeStage, failure } of [...report.fixedIncidents, ...report.unresolvedIncidents]) {
    const tier = reviewNow.has(outcomeStage) || action.humanApprovalStatus === 'ESCALATED' ? 'critical'
      : action.humanApprovalStatus === 'APPROVED' ? 'info' : 'review';
    all[tier].push({ id: incidentId, detail: `${outcomeStage} · ${action.humanApprovalStatus.replaceAll('_', ' ')} · ${failure}`,
      checklist: [...new Set(checklists.get(incidentId) ?? action.checklist)] });
    checklists.delete(incidentId);
  }
  for (const { incidentId, currentStage } of report.inProgressIncidents) {
    all[reviewNow.has(currentStage) ? 'critical' : 'info'].push({ id: incidentId, detail: `${currentStage} · No Evidence Passport recorded`,
      checklist: [...new Set(checklists.get(incidentId))] });
    checklists.delete(incidentId);
  }
  for (const [id, checklist] of checklists) {
    if (checklist.length) all.review.push({ id, detail: 'Recorded checklist', checklist: [...new Set(checklist)] });
  }
  for (const [index, detail] of [...new Set(report.shiftRecommendedActions)].entries()) {
    if (!detail.trim()) continue;
    const tier = report.regressionSummary?.failed ? 'critical' : 'review';
    all[tier].push({ id: `Shift action ${String(index + 1)}`, detail, checklist: [] });
  }
  return priorities.map(([key, title, description]) => ({ key, title, description, entries: all[key] }));
}

export function monitoringFacts(report: Report) {
  const m = report.monitoringSummary;
  return m ? [['Repositories', m.repositories.join(', ') || unknown], ['Polls completed', m.pollsCompleted], ['Idle polls', m.idlePolls],
    ['Active polls', m.activePolls], ['Poll errors', m.pollErrors], ['Workflows inspected', m.workflowsInspected], ['Jobs inspected', m.jobsInspected],
    ['Sonar issues examined', m.sonarIssuesExamined], ['Ignored reasons', Object.entries(m.ignoredReasons).map(([reason, count]) => `${reason}: ${String(count)}`).join(', ') || unknown]] as const : [];
}

export function regressionFacts(report: Report) {
  const r = report.regressionSummary;
  return r ? [['Regression checks', r.total], ['Passed', r.passed], ['Failed (including timeouts)', r.failed], ['Timed out', r.timedOut],
    ['Consecutive failures', r.consecutiveFailures], ['Recovered after failure', r.recoveredAfterFailure ? 'Yes' : 'No'],
    ['Last passed (UTC)', r.lastPassedAtUtc ?? unknown]] as const : [];
}

export function measuredFacts(report: Report) {
  const m = report.measuredDurationsMs;
  return [['Detect → Investigate', duration(m?.avgDetectToInvestigateMs)], ['Repair', duration(m?.avgRepairMs)],
    ['Verification', duration(m?.avgVerifyMs)], ['Recovery', duration(m?.avgRecoveryMs)]] as const;
}

export function regressionResult(check: NonNullable<Report['regressionSummary']>['checks'][number]) {
  return check.timedOut ? 'Timed out' : check.exitCode === 0 ? 'Passed' : 'Failed';
}

export interface ReportCount { stage: string; count: number }
export function outcomeCounts({ counts }: Report): ReportCount[] {
  return [{ stage: 'Verified', count: counts.fixedIncidents }, { stage: 'Unresolved', count: counts.unresolvedIncidents },
    { stage: 'No passport', count: counts.inProgressIncidents }];
}

export function qualityGateCounts(report: Report): ReportCount[] {
  const counts = new Map<string, number>();
  for (const { status } of report.qualityGates) {
    const stage = status ?? unknown;
    counts.set(stage, (counts.get(stage) ?? 0) + 1);
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([stage, count]) => ({ stage, count }));
}
