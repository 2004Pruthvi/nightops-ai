import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { CommitShaSchema, SonarMetricsSnapshotSchema, SonarReportSchema, type SonarMetricsSnapshot, type SonarReport } from '@nightops/shared';
import { deadlineMs, discardBody, httpUrl, jsonBody, safeText, withDeadline } from './http.js';

export interface SonarSelector { pullRequest?: number | string; branch?: string; analysisId?: string }
interface Scope { pullRequest?: number | string; branch?: string }
interface SonarOptions { hostUrl?: string; organization: string; projectKey: string; token?: string; fetch?: typeof fetch; timeoutMs?: number }
interface PollOptions {
  timeoutMs?: number;
  intervalMs?: number;
  acceptableRevisions?: readonly string[] | (() => Promise<readonly string[]>);
}
const nonEmpty = z.string().trim().min(1);
const ceTaskSchema = z.object({
  id: z.string().min(1), status: z.string(), analysisId: z.string().min(1).optional(), revision: CommitShaSchema.optional(),
  pullRequest: nonEmpty.optional(), submittedAt: nonEmpty.optional(), executedAt: nonEmpty.optional(),
});
type CeTask = z.infer<typeof ceTaskSchema>;
type SonarResult<T> = { ok: true; data: T } | { ok: false; report: SonarReport };
const issueList = z.object({ issues: SonarReportSchema.shape.issues.unwrap() });
const gateCondition = z.object({
  metricKey: z.string(), status: z.string(), actualValue: z.string().optional(), errorThreshold: z.string().optional(),
});
const gate = z.object({ projectStatus: z.object({ status: z.string(), conditions: z.array(gateCondition).optional() }) });
const projectAnalyses = z.object({ analyses: z.array(z.object({ key: nonEmpty, revision: CommitShaSchema.optional() })) });
const projectPullRequests = z.object({ pullRequests: z.array(z.object({ key: nonEmpty, analysisDate: nonEmpty.optional(),
  commit: z.object({ sha: CommitShaSchema.optional() }).nullish() })) });
const statuses = SonarReportSchema.shape.status;
const metrics = { bugs: 'bugs', vulnerabilities: 'vulnerabilities', code_smells: 'codeSmells', coverage: 'coverage',
  duplicated_lines_density: 'duplicatedLinesDensity' } as const;
const measureList = z.object({ component: z.object({ measures: z.array(z.object({ metric: z.string(), value: z.string().optional() })) }) });

function scopeParams(scope: Scope): Record<string, string> {
  if (scope.pullRequest !== undefined && scope.branch !== undefined) throw new Error('Select one SonarQube scope');
  if (scope.pullRequest !== undefined) return { pullRequest: z.string().regex(/^[1-9][0-9]*$/).parse(String(scope.pullRequest)) };
  return scope.branch === undefined ? {} : { branch: nonEmpty.parse(scope.branch) };
}

function gateParams(selector?: SonarSelector): Record<string, string> {
  const scoped = scopeParams(selector ?? {});
  if (selector?.analysisId !== undefined && Object.keys(scoped).length === 0) return { analysisId: nonEmpty.parse(selector.analysisId) };
  if (selector?.analysisId === undefined && Object.keys(scoped).length === 1) return scoped;
  throw new Error('A SonarQube Quality Gate requires exactly one pullRequest, branch, or analysisId selector');
}

class SonarHttpError extends Error {
  constructor(readonly status: number) { super(`SonarQube HTTP ${String(status)}`); }
}

export class SonarQubeClient {
  private readonly host: URL;
  private readonly fetcher: typeof fetch;
  private readonly timeout: number;
  private readonly token: string | undefined;
  private readonly organization: string;
  private readonly projectKey: string;

  constructor(options: SonarOptions) {
    this.host = httpUrl(options.hostUrl ?? 'https://sonarcloud.io');
    this.host.pathname = `${this.host.pathname.replace(/\/$/, '')}/`;
    this.organization = nonEmpty.parse(options.organization);
    this.projectKey = nonEmpty.parse(options.projectKey);
    this.fetcher = options.fetch ?? fetch;
    this.timeout = deadlineMs(options.timeoutMs ?? 15_000);
    this.token = options.token ?? process.env.SONAR_TOKEN;
  }

  private async request<T>(endpoint: string, params: Record<string, string>, schema: z.ZodType<T>, budget = this.timeout): Promise<SonarResult<T>> {
    const url = new URL(`api/${endpoint}`, this.host);
    url.search = new URLSearchParams({ organization: this.organization, ...params }).toString();
    try {
      return await withDeadline(Math.min(this.timeout, budget), async (signal) => {
        const response = await this.fetcher(url, { signal, redirect: 'error', headers: this.token ? { authorization: `Bearer ${this.token}` } : {} });
        if (!response.ok) { discardBody(response); throw new SonarHttpError(response.status); }
        const parsed = schema.safeParse(await jsonBody(response));
        if (!parsed.success) return { ok: false, report: { status: 'UNAVAILABLE', notes: 'Unexpected SonarQube response' } };
        return { ok: true, data: parsed.data };
      });
    } catch (error) {
      return { ok: false, report: { status: 'UNAVAILABLE', notes: safeText(error, this.token) } };
    }
  }

  async getCeTask(id: string, budget?: number): Promise<SonarResult<CeTask>> {
    const result = await this.request('ce/task', { id: nonEmpty.parse(id) }, z.object({ task: ceTaskSchema }), budget);
    return result.ok ? { ok: true, data: result.data.task } : result;
  }

  async pollCeTaskUntilComplete(id: string, options: PollOptions = {}): Promise<SonarReport> {
    return poll(options, async (remaining) => {
      const response = await this.getCeTask(id, remaining);
      return response.ok ? taskReport(response.data) : response.report;
    });
  }

  async getComponentCeActivity(scope: Scope = {}, budget?: number) {
    return this.request('ce/component', { component: this.projectKey, ...scopeParams(scope) }, z.object({
      current: ceTaskSchema.nullish(), queue: z.array(ceTaskSchema).default([]),
    }), budget);
  }

  async getQualityGateStatus(selector?: SonarSelector, budget?: number): Promise<SonarReport> {
    const params = gateParams(selector);
    const response = await this.request('qualitygates/project_status',
      selector?.analysisId === undefined ? { projectKey: this.projectKey, ...params } : params, gate, budget);
    if (!response.ok) return response.report;
    const { status, conditions } = response.data.projectStatus;
    const known = statuses.safeParse(status);
    const mapped = known.success && known.data !== 'WARN' ? known.data : ['NONE', 'IN_PROGRESS'].includes(status) ? 'PENDING' : 'UNAVAILABLE';
    return { status: mapped, notes: `SonarQube Quality Gate: ${safeText(status, this.token)}`,
      ...(selector?.analysisId ? { analysisId: selector.analysisId } : {}),
      ...(conditions ? { conditions: conditions.map((entry) => ({
        metricKey: safeText(entry.metricKey, this.token), status: safeText(entry.status, this.token),
        ...(entry.actualValue === undefined ? {} : { actualValue: safeText(entry.actualValue, this.token) }),
        ...(entry.errorThreshold === undefined ? {} : { errorThreshold: safeText(entry.errorThreshold, this.token) }),
      })) } : {}) };
  }

  async searchOpenIssues(scope: Scope = {}) {
    const result = await this.request('issues/search', { componentKeys: this.projectKey, resolved: 'false', ...scopeParams(scope) }, issueList);
    if (!result.ok) return result;
    return { ok: true as const, data: result.data.issues.map((issue) => ({ ...issue, key: safeText(issue.key, this.token),
      rule: safeText(issue.rule, this.token), component: safeText(issue.component, this.token), message: safeText(issue.message, this.token),
      type: issue.type === undefined ? undefined : safeText(issue.type, this.token),
      impacts: issue.impacts?.map(({ softwareQuality }) => ({ softwareQuality: safeText(softwareQuality, this.token) })) })) };
  }

  async getMeasures(scope: Scope = {}): Promise<SonarResult<SonarMetricsSnapshot>> {
    const result = await this.request('measures/component', { component: this.projectKey, metricKeys: Object.keys(metrics).join(','),
      ...scopeParams(scope) }, measureList);
    if (!result.ok) return result;
    const values = Object.fromEntries(Object.entries(metrics).flatMap(([key, field]) => {
      const value = result.data.component.measures.find(({ metric }) => metric === key)?.value;
      return value?.trim() ? [[field, Number(value)]] : [];
    }));
    const parsed = SonarMetricsSnapshotSchema.safeParse(values);
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, report: { status: 'UNAVAILABLE', notes: 'Invalid SonarQube measures' } };
  }

  pullRequestUrl(pullRequest: number): string {
    return new URL(`dashboard?id=${encodeURIComponent(this.projectKey)}&pullRequest=${String(pullRequest)}`, this.host).href;
  }

  private async getAnalysisRevision(pullRequest: number, candidate: CeTask, remaining: () => number): Promise<string | undefined> {
    const { analysisId } = candidate;
    const budget = remaining();
    if (!analysisId || budget < 1) return undefined;
    const prKey = String(pullRequest);
    const result = await this.request('project_analyses/search',
      { project: this.projectKey, pullRequest: prKey, ps: '5' }, projectAnalyses, budget);
    if (!result.ok) return undefined;
    const { analyses } = result.data;
    const analysis = analyses.find(({ key }) => key === analysisId);
    if (analysis?.revision !== undefined) return analysis.revision;

    // The PR list only describes the latest analysis. SonarCloud can omit PR analyses from search entirely.
    const canUsePrList = analyses[0]?.key === analysisId || (!analysis && candidate.pullRequest === prKey);
    const fallbackBudget = remaining();
    if (!canUsePrList || fallbackBudget < 1) return undefined;
    const prs = await this.request('project_pull_requests/list', { project: this.projectKey }, projectPullRequests, fallbackBudget);
    if (!prs.ok) return undefined;
    const pr = prs.data.pullRequests.find(({ key }) => key === prKey);
    if (!pr || !matchesAnalysisDate(pr.analysisDate, candidate.executedAt ?? candidate.submittedAt)) return undefined;
    return pr.commit?.sha;
  }

  /** Only an analysis associated with this PR and an accepted revision may authorize promotion. */
  async pollPullRequestGate(pullRequest: number, revision: string, options: PollOptions = {}): Promise<SonarReport> {
    const extras = options.acceptableRevisions;
    const accepted = new Set([CommitShaSchema.parse(revision), ...(typeof extras === 'function' ? [] : z.array(CommitShaSchema).parse(extras ?? []))]);
    const pending: SonarReport = { status: 'PENDING', notes: 'Waiting for a SonarQube PR analysis of the pushed commit' };
    const report = await poll(options, async (budget) => {
      const end = performance.now() + budget;
      const remaining = () => Math.floor(end - performance.now());
      const activity = await this.getComponentCeActivity({ pullRequest }, budget);
      if (!activity.ok) return activity.report;
      const candidate = activity.data.current;
      if (activity.data.queue.length || !candidate) return pending;
      if (candidate.revision !== undefined && !accepted.has(candidate.revision)) return pending;

      const task = taskReport(candidate);
      if (candidate.revision === undefined) {
        if (!task.analysisId) return pending;
        const recorded = await this.getAnalysisRevision(pullRequest, candidate, remaining);
        if (!recorded) return pending;
        if (!accepted.has(recorded)) {
          const lookupBudget = remaining();
          if (typeof extras !== 'function' || lookupBudget < 1) return pending;
          try {
            const additional = z.array(CommitShaSchema).parse(await withDeadline(lookupBudget, extras));
            if (!additional.includes(recorded)) return pending;
          } catch { return pending; }
        }
      }
      if (task.status !== 'OK' || !task.analysisId) return task;
      const gateBudget = remaining();
      if (gateBudget < 1) return pending;
      const gateReport = await this.getQualityGateStatus({ analysisId: task.analysisId }, gateBudget);
      return { ...gateReport, ceTaskId: candidate.id, analysisId: task.analysisId };
    });
    const withLink = ['OK', 'ERROR', 'WARN'].includes(report.status) ? { ...report, gateUrl: this.pullRequestUrl(pullRequest) } : report;
    if (!['ERROR', 'WARN'].includes(report.status)) return withLink;
    const issues = await this.searchOpenIssues({ pullRequest });
    return issues.ok ? { ...withLink, issues: issues.data } : withLink;
  }
}

function matchesAnalysisDate(analysisDate: string | undefined, ceDate: string | undefined): boolean {
  const prTime = Date.parse(analysisDate ?? '');
  const ceTime = Date.parse(ceDate ?? '');
  // SonarCloud can truncate the PR analysis date to the minute.
  return !Number.isFinite(prTime) || !Number.isFinite(ceTime) || Math.abs(prTime - ceTime) <= 180_000;
}

function taskReport(task: CeTask): SonarReport {
  const { id: ceTaskId, status, analysisId } = task;
  if (status === 'SUCCESS' && analysisId) return { status: 'OK', ceTaskId, analysisId, notes: 'Compute Engine analysis completed (not a Quality Gate result)' };
  if (['PENDING', 'IN_PROGRESS', 'NONE'].includes(status)) return { status: 'PENDING', ceTaskId, notes: 'Compute Engine analysis is pending' };
  if (['FAILED', 'CANCELED'].includes(status)) return { status: 'ERROR', ceTaskId, notes: 'Compute Engine analysis failed or was cancelled' };
  return { status: 'UNAVAILABLE', ceTaskId, notes: 'Missing or unrecognized Compute Engine analysis' };
}

async function poll(options: PollOptions, check: (remaining: number) => Promise<SonarReport>): Promise<SonarReport> {
  const end = performance.now() + deadlineMs(options.timeoutMs ?? 300_000);
  const interval = deadlineMs(options.intervalMs ?? 5_000);
  const minFollowUpMs = 25;
  let last: SonarReport = { status: 'PENDING', notes: 'No PR analysis yet' };
  let sawPending = false;
  for (;;) {
    const remaining = end - performance.now();
    if (sawPending && remaining < minFollowUpMs) break;
    const next = await check(Math.max(1, Math.ceil(remaining)));
    // Running out of poll budget is not a server failure if analysis was already pending.
    if (sawPending && next.status === 'UNAVAILABLE' && next.notes === 'Request timed out' && performance.now() >= end) break;
    if (next.status !== 'PENDING') return next;
    last = next;
    sawPending = true;
    if (end - performance.now() - interval < minFollowUpMs) break;
    await delay(interval);
  }
  return { ...last, notes: `${last.notes}; polling deadline reached` };
}
