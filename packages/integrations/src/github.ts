import { z } from 'zod';
import { CommitShaSchema, GitHubFailedRunSchema, PullRequestResultSchema, RepairBranchSchema, redactLogValue,
  type GitHubFailedRun, type PullRequestResult } from '@nightops/shared';
import { boundedBody, boundedTailBody, deadlineMs, discardBody, httpUrl, jsonBody, safeText, withDeadline } from './http.js';

const repositoryName = /^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i;
const id = z.int().positive();
const logRedirect = new Set([301, 302, 303, 307, 308]);
const pageSize = 100;
const rawPull = z.object({ number: id, node_id: z.string().min(1), html_url: z.url(), draft: z.boolean(),
  state: z.enum(['open', 'closed']), body: z.string().nullish(), merge_commit_sha: CommitShaSchema.nullish().optional(),
  head: z.object({ ref: z.string(), sha: CommitShaSchema }), base: z.object({ ref: z.string() }) });
const job = z.object({ id, name: z.string(), status: z.string(), conclusion: z.string().nullable(),
  completed_at: z.string().nullish(),
  steps: z.array(z.object({ name: z.string(), conclusion: z.string().nullable() })).optional() });
const quota = z.object({ limit: z.int().nonnegative(), remaining: z.int().nonnegative(), reset: z.int().nonnegative() });
const rateLimit = z.object({ resources: z.object({ core: quota }) });
const check = z.object({ id, name: z.string(), status: z.string(), conclusion: z.string().nullable(), details_url: z.url().nullish(),
  output: z.object({ summary: z.string().nullish(), text: z.string().nullish() }).optional() });

interface GitHubOptions {
  allowedRepos?: readonly string[];
  fetch?: typeof fetch;
  baseUrl?: string;
  graphqlUrl?: string;
  token?: string;
  timeoutMs?: number;
}
interface DraftInput { branchName: string; base: string; title: string; body: string; idempotencyKey: string; headSha: string }

function retryDelay(headers: Headers): string {
  const retry = headers.get('retry-after');
  if (retry && /^\d+$/.test(retry)) return `; retry after ${retry} seconds`;
  const reset = headers.get('x-ratelimit-reset');
  const date = retry ? Date.parse(retry) : reset && /^\d+$/.test(reset) ? Number(reset) * 1000 : Number.NaN;
  return Number.isFinite(date) ? `; retry after ${String(Math.max(0, Math.ceil((date - Date.now()) / 1000)))} seconds` : '';
}

function result(pr: z.infer<typeof rawPull>): PullRequestResult {
  return PullRequestResultSchema.parse({ number: pr.number, nodeId: pr.node_id, url: pr.html_url,
    branchName: pr.head.ref, headSha: pr.head.sha, draft: pr.draft, state: pr.state });
}

export class GitHubClient {
  private readonly repos: Set<string>;
  private readonly fetcher: typeof fetch;
  private readonly base: URL;
  private readonly graphql: URL;
  private readonly timeout: number;
  private readonly token: string | undefined;

  constructor(options: GitHubOptions = {}) {
    this.repos = new Set((options.allowedRepos ?? process.env.NIGHTOPS_ALLOWED_REPOS?.split(',') ?? []).map((entry) => entry.trim().toLowerCase()));
    this.fetcher = options.fetch ?? fetch;
    this.base = httpUrl(options.baseUrl ?? 'https://api.github.com/');
    this.base.pathname = `${this.base.pathname.replace(/\/$/, '')}/`;
    this.graphql = httpUrl(options.graphqlUrl ?? new URL('graphql', this.base));
    this.timeout = deadlineMs(options.timeoutMs ?? 15_000);
    this.token = options.token ?? process.env.GITHUB_TOKEN;
  }

  assertAllowedRepo(repo: string): void {
    if (!repositoryName.test(repo) || /\/(?:\.|\.\.)$/.test(repo) || !this.repos.has(repo.toLowerCase())) {
      throw new Error('GitHub repository is not allowlisted (NIGHTOPS_ALLOWED_REPOS)');
    }
  }

  private url(repo: string, endpoint: string): URL {
    this.assertAllowedRepo(repo);
    return new URL(`repos/${repo}/${endpoint}`, this.base);
  }

  private async request<T>(repo: string | undefined, url: URL, decode: (response: Response, signal: AbortSignal) => Promise<T>, body?: object): Promise<T> {
    if (repo !== undefined) this.assertAllowedRepo(repo);
    try {
      return await withDeadline(this.timeout, async (signal) => {
        const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
        const response = await this.fetcher(url, { headers, signal, redirect: 'manual',
          ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
        if (response.ok || logRedirect.has(response.status)) return decode(response, signal);
        discardBody(response);
        const limited = response.status === 429 || (response.status === 403 &&
          (response.headers.has('retry-after') || response.headers.get('x-ratelimit-remaining') === '0'));
        if (limited) throw new Error(`GitHub rate limit (HTTP ${String(response.status)})${retryDelay(response.headers)}`);
        throw new Error(`GitHub HTTP ${String(response.status)}${response.status === 401 ? ' (unauthorized)' : ''}`);
      });
    } catch (error) { throw new Error(safeText(error, this.token)); }
  }

  private async json<T>(repo: string | undefined, url: URL, schema: z.ZodType<T>, body?: object): Promise<T> {
    return this.request(repo, url, async (response) => {
      if (!response.ok) { discardBody(response); throw new Error('Unexpected GitHub API redirect'); }
      const parsed = schema.safeParse(await jsonBody(response));
      if (!parsed.success) throw new Error('Unexpected GitHub API response');
      return parsed.data;
    }, body);
  }

  private redact<T>(schema: z.ZodType<T>, input: unknown): T {
    return schema.parse(redactLogValue(z.json().parse(input), [this.token]));
  }

  async getRateLimit() {
    return (await this.json(undefined, new URL('rate_limit', this.base), rateLimit)).resources.core;
  }

  async listFailedWorkflowRuns(repo: string): Promise<GitHubFailedRun[]> {
    const url = this.url(repo, 'actions/runs');
    url.search = new URLSearchParams({ status: 'failure', per_page: String(pageSize) }).toString();
    const schema = z.object({ workflow_runs: z.array(GitHubFailedRunSchema) });
    return this.redact(schema, await this.json(repo, url, schema)).workflow_runs;
  }

  async getWorkflowRunJobs(repo: string, runId: number) {
    const url = this.url(repo, `actions/runs/${String(id.parse(runId))}/jobs?per_page=${String(pageSize)}`);
    const schema = z.object({ jobs: z.array(job) });
    return this.redact(schema, await this.json(repo, url, schema)).jobs;
  }

  async listCommitCheckRuns(repo: string, sha: string) {
    const url = this.url(repo, `commits/${CommitShaSchema.parse(sha)}/check-runs?per_page=${String(pageSize)}`);
    const schema = z.object({ check_runs: z.array(check) });
    return this.redact(schema, await this.json(repo, url, schema)).check_runs;
  }

  getJobLogs(repo: string, jobId: number, maxBytes = 32_768,
    options?: { tail?: boolean; maxDownloadBytes?: number }): Promise<{ text: string; truncated: boolean }> {
    const url = this.url(repo, `actions/jobs/${String(id.parse(jobId))}/logs`);
    z.int().min(1).max(1_000_000).parse(maxBytes);
    const { tail = false, maxDownloadBytes } = options ?? {};
    if (tail && maxDownloadBytes !== undefined) z.int().positive().parse(maxDownloadBytes);
    return this.request(repo, url, async (response, signal) => {
      let target = url;
      for (let hops = 0; logRedirect.has(response.status); hops++) {
        const location = response.headers.get('location');
        discardBody(response);
        if (!location || hops === 3) throw new Error('Invalid GitHub job-log redirect');
        target = httpUrl(new URL(location, target));
        if (url.protocol === 'https:' && target.protocol !== 'https:') throw new Error('Insecure GitHub job-log redirect');
        response = await this.fetcher(target, { signal, redirect: 'manual' });
      }
      if (!response.ok) { discardBody(response); throw new Error(`GitHub job-log download HTTP ${String(response.status)}`); }
      const log = await (tail ? boundedTailBody(response, maxBytes, maxDownloadBytes) : boundedBody(response, maxBytes));
      // Head mode drops its incomplete final line; tail mode already handles both cut boundaries.
      const text = !tail && log.truncated ? log.text.slice(0, log.text.lastIndexOf('\n') + 1) : log.text;
      return { text: safeText(text, this.token), truncated: log.truncated };
    });
  }

  private async find(repo: string, query: Record<string, string>, match: (pr: z.infer<typeof rawPull>) => boolean) {
    const url = this.url(repo, 'pulls');
    for (let page = 1; page <= 10; page++) {
      url.search = new URLSearchParams({ state: 'all', per_page: String(pageSize), page: String(page), ...query }).toString();
      const list = await this.json(repo, url, z.array(rawPull));
      const found = list.find(match);
      if (found || list.length < pageSize) return found;
    }
    throw new Error('GitHub pull request lookup exceeded its page limit');
  }

  async getPullRequestMergeSha(repo: string, number: number): Promise<string | undefined> {
    try {
      const pr = await this.json(repo, this.url(repo, `pulls/${String(id.parse(number))}`), rawPull);
      return pr.number === number ? pr.merge_commit_sha ?? undefined : undefined;
    } catch { return undefined; }
  }

  async findPullRequestByBranch(repo: string, branchName: string, expectedBase?: string): Promise<PullRequestResult | undefined> {
    this.assertAllowedRepo(repo);
    RepairBranchSchema.parse(branchName);
    const found = await this.find(repo, { head: `${repo.split('/')[0] ?? ''}:${branchName}` }, (pr) => pr.head.ref === branchName);
    if (found && expectedBase !== undefined && found.base.ref !== expectedBase) throw new Error('Existing pull request has a different base branch');
    return found && this.redact(PullRequestResultSchema, result(found));
  }

  async createOrReuseDraftPullRequest(repo: string, input: DraftInput): Promise<PullRequestResult> {
    this.assertAllowedRepo(repo);
    const { branchName, base, headSha, idempotencyKey } = input;
    RepairBranchSchema.parse(branchName);
    CommitShaSchema.parse(headSha);
    z.string().regex(/^[\w:-]{1,200}$/).parse(idempotencyKey);
    if (base === branchName) throw new Error('Repair branch cannot be the PR base');
    const marker = `<!-- nightops-idempotency-key: ${idempotencyKey} -->`;
    const lookup = async () => await this.find(repo, { head: `${repo.split('/')[0] ?? ''}:${branchName}` }, (pr) => pr.head.ref === branchName)
      ?? await this.find(repo, { base }, (pr) => pr.body?.split(/\r?\n/).includes(marker) === true);
    let pr = await lookup();
    if (!pr) {
      try {
        pr = await this.json(repo, this.url(repo, 'pulls'), rawPull, { head: branchName, base,
          title: safeText(input.title, this.token), body: `${safeText(input.body, this.token)}\n\n${marker}`, draft: true });
      } catch (error) {
        // A competing writer or a lost response may already have created the PR.
        pr = await lookup();
        if (!pr) throw error;
      }
    }
    if (pr.head.ref !== branchName || pr.head.sha !== headSha || pr.base.ref !== base || pr.state !== 'open') {
      throw new Error('Existing pull request does not match the proposed repair');
    }
    return this.redact(PullRequestResultSchema, result(pr));
  }

  async markPullRequestReadyForReview(repo: string, expected: PullRequestResult): Promise<PullRequestResult> {
    this.assertAllowedRepo(repo);
    PullRequestResultSchema.parse(expected);
    const pr = result(await this.json(repo, this.url(repo, `pulls/${String(expected.number)}`), rawPull));
    if (pr.number !== expected.number || pr.state !== 'open' || pr.nodeId !== expected.nodeId ||
        pr.branchName !== expected.branchName || pr.headSha !== expected.headSha) throw new Error('Pull request changed before promotion');
    if (!pr.draft) return this.redact(PullRequestResultSchema, pr);
    const schema = z.object({ errors: z.array(z.unknown()).optional(), data: z.object({ markPullRequestReadyForReview: z.object({
      pullRequest: z.object({ id: z.string(), isDraft: z.literal(false), headRefOid: CommitShaSchema }),
    }) }).nullish() });
    const response = await this.json(repo, this.graphql, schema, {
      query: 'mutation Ready($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { id isDraft headRefOid } } }',
      variables: { id: pr.nodeId },
    });
    const ready = response.data?.markPullRequestReadyForReview.pullRequest;
    if (response.errors?.length || ready?.id !== pr.nodeId || ready.headRefOid !== pr.headSha) throw new Error('GitHub did not confirm PR readiness');
    return this.redact(PullRequestResultSchema, { ...pr, draft: false });
  }
}
