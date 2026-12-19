import { realpath, stat } from 'node:fs/promises';
import { z } from 'zod';
import { normalizeIncidentEvidence } from '@nightops/agents';
import { readCheckoutIdentity, type GitHubClient, type SonarQubeClient } from '@nightops/integrations';
import type { NightOpsDatabase } from '@nightops/persistence';
import { TriageInputSchema, UtcTimestampSchema, redactSecrets, sonarRepository,
  type DiscoveryTelemetry, type NightOpsConfig, type TriageInput } from '@nightops/shared';
import type { PipelineFailure } from './full-pipeline.js';

interface PollSource { repository: string; source: 'GitHub' | 'SonarQube' }
export interface DiscoveryResult {
  failures: PipelineFailure[];
  pollErrors: PollError[];
  successfulSources?: PollSource[];
  telemetry?: DiscoveryTelemetry;
}
export interface PollError extends PollSource { error: string }
export interface DiscoveryOptions {
  config: NightOpsConfig;
  database: Pick<NightOpsDatabase, 'findIncidentByDedupeKey' | 'listIncidents'>;
  github: Pick<GitHubClient, 'listFailedWorkflowRuns' | 'getWorkflowRunJobs' | 'getJobLogs'>;
  sonar?: Pick<SonarQubeClient, 'searchOpenIssues'>;
  workspaceRoot: string;
  maxRunsPerRepo?: number;
  signal?: AbortSignal;
  /** The worker uses this guard to bind execution to the operator's trusted checkout. */
  admit?: (failure: PipelineFailure) => boolean;
}

export async function discoverRepositoryFailures(options: DiscoveryOptions): Promise<DiscoveryResult> {
  const { config, database, github, sonar, signal, admit } = options;
  const workspaceRoot = await realpath(options.workspaceRoot);
  if (!(await stat(workspaceRoot)).isDirectory()) throw new Error('Discovery workspace must be a directory');
  const limit = z.int().min(1).max(100).parse(options.maxRunsPerRepo ?? 5);
  const successfulSources: PollSource[] = [];
  const telemetry: DiscoveryTelemetry = { repositoriesInspected: 0, workflowsInspected: 0, jobsInspected: 0, sonarIssuesExamined: 0,
    candidatesDiscovered: 0, eligibleIncidents: 0, ignoredReasons: {} };
  const result: DiscoveryResult = { failures: [], pollErrors: [], successfulSources, telemetry };
  const seen = new Set<string>();
  const clean = (value: string) => redactSecrets(redactSecrets(value), [config.GITHUB_TOKEN, config.SONAR_TOKEN]);
  const ignore = (reason: string): void => {
    telemetry.ignoredReasons[reason] = (telemetry.ignoredReasons[reason] ?? 0) + 1;
  };
  const candidateKey = (input: TriageInput): string | undefined => {
    telemetry.candidatesDiscovered++;
    if (admit && !admit({ input, workspaceRoot })) {
      ignore('non_matching_head');
      return undefined;
    }
    const { dedupeKey } = normalizeIncidentEvidence(input);
    if (seen.has(dedupeKey) || database.findIncidentByDedupeKey(dedupeKey)) {
      ignore('already_processed');
      return undefined;
    }
    return dedupeKey;
  };
  const remember = (input: TriageInput, dedupeKey: string) => {
    result.failures.push({ input: TriageInputSchema.parse(input), workspaceRoot });
    seen.add(dedupeKey);
    telemetry.eligibleIncidents++;
  };
  const report = (repository: string, source: PollError['source'], error: unknown) => {
    result.pollErrors.push({ repository: clean(repository), source, error: clean(error instanceof Error ? error.message : String(error)).slice(0, 2_048) });
  };
  const sonarRepo = sonarRepository(config);
  if (sonar && !sonarRepo) ignore('unmapped_sonar');
  for (const repository of config.NIGHTOPS_ALLOWED_REPOS) {
    signal?.throwIfAborted();
    telemetry.repositoriesInspected++;
    let covered = false;
    const errorsBefore = result.pollErrors.length;
    try {
      const runs = await github.listFailedWorkflowRuns(repository);
      const newest = runs.toSorted((a, b) => (Date.parse(b.updated_at ?? '') || 0) - (Date.parse(a.updated_at ?? '') || 0) || b.id - a.id);
      for (const run of newest.slice(0, limit)) {
        signal?.throwIfAborted();
        telemetry.workflowsInspected++;
        // Never take repair work from a fork, a PR execution, or NightOps' own verification branches.
        if (run.event?.startsWith('pull_request')) { ignore('pull_request_event'); continue; }
        if ((run.head_repository && run.head_repository.full_name.toLowerCase() !== repository) ||
            run.head_branch?.startsWith('nightops/')) { ignore('fork_or_nightops_branch'); continue; }
        const inspectedJobs = await github.getWorkflowRunJobs(repository, run.id);
        telemetry.jobsInspected += inspectedJobs.length;
        const jobs = inspectedJobs.filter(({ conclusion }) => conclusion === 'failure');
        covered ||= jobs.length > 0;
        for (const job of jobs.slice(0, 5)) {
          signal?.throwIfAborted();
          const workflowName = clean(run.name).trim().slice(0, 512) || 'GitHub Actions';
          const failedJobName = clean(job.name).trim().slice(0, 512) || 'Failed job';
          const failedAtUtc = UtcTimestampSchema.safeParse(job.completed_at ?? run.updated_at);
          const input: TriageInput = { repository, commitSha: run.head_sha, workflowRunId: run.id, jobId: job.id,
            failureCategory: 'CI_TEST_FAILURE', severity: 'MEDIUM', sonarIssueKeys: [], detectedAtUtc: new Date().toISOString(),
            target: `${workflowName}: ${failedJobName}`.slice(0, 512), workflowName, failedJobName,
            ...(failedAtUtc.success ? { failedAtUtc: failedAtUtc.data } : {}), evidence: [] };
          const dedupeKey = candidateKey(input);
          if (dedupeKey === undefined) continue;
          try {
            const logs = await github.getJobLogs(repository, job.id, 8_192, { tail: true });
            remember({ ...input, evidence: [clean(logs.text).slice(0, 16_384)] }, dedupeKey);
          } catch (error) { report(repository, 'GitHub', error); }
        }
      }
    } catch (error) { report(repository, 'GitHub', error); }
    if (result.pollErrors.length === errorsBefore) successfulSources.push({ repository, source: 'GitHub' });
    signal?.throwIfAborted();
    if (!sonar || repository !== sonarRepo || covered || database.listIncidents().some((incident) =>
      incident.repository === repository && incident.input.workflowRunId !== null &&
      !['COMPLETED', 'REPORTED', 'ESCALATED', 'BLOCKED', 'FAILED'].includes(incident.currentStage))) continue;
    try {
      const issues = await sonar.searchOpenIssues();
      if (!issues.ok) { report(repository, 'SonarQube', issues.report.notes); continue; }
      telemetry.sonarIssuesExamined += issues.data.length;
      // Only explicitly classified reliability/maintainability findings enter unattended repair.
      const candidates = issues.data.filter(({ type, impacts }) => !impacts?.some(({ softwareQuality }) => softwareQuality === 'SECURITY') &&
        (type === 'BUG' || type === 'CODE_SMELL' || (type === undefined && impacts?.some(({ softwareQuality }) =>
          softwareQuality === 'RELIABILITY' || softwareQuality === 'MAINTAINABILITY'))));
      if (!candidates.length) { successfulSources.push({ repository, source: 'SonarQube' }); continue; }
      const { head } = await readCheckoutIdentity(workspaceRoot);
      for (const issue of candidates.slice(0, limit)) {
        const input = TriageInputSchema.parse({ repository, commitSha: head, workflowRunId: null, jobId: null, failureCategory: 'SONAR_ISSUE',
          severity: 'MEDIUM', sonarIssueKeys: [clean(issue.key)], detectedAtUtc: new Date().toISOString(),
          target: `SonarQube ${clean(issue.key)}`.slice(0, 512), evidence: [clean(`${issue.component}:${String(issue.line ?? '')} ${issue.rule}: ${issue.message}`).slice(0, 16_384)] });
        const dedupeKey = candidateKey(input);
        if (dedupeKey !== undefined) remember(input, dedupeKey);
      }
      successfulSources.push({ repository, source: 'SonarQube' });
    } catch (error) { report(repository, 'SonarQube', error); }
  }
  return result;
}
