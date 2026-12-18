import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';
import { normalizeIncidentEvidence } from '@nightops/agents';
import { GitHubClient, SandboxVerificationRunner, SonarQubeClient, TirionRepairRunner } from '@nightops/integrations';
import type { NightOpsDatabase } from '@nightops/persistence';
import type { InvestigationPlan, TriageInput } from '@nightops/shared';
import type { RemediationOptions } from '@nightops/workflows';
import { failure } from './triage-fixture.js';

export const repo = 'org/repo';
export const file = 'value.txt';
export const githubToken = 'fixture-github-secret-not-live';
export const sonarToken = 'fixture-sonar-secret-not-live';
export const crashPoints = ['commit', 'tirion', 'draft', 'ready', 'verification', 'sonar'] as const;
export type CrashPoint = typeof crashPoints[number];

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function makeRepository(root: string): string {
  git(root, 'init', '--bare', '--initial-branch=main', 'origin');
  git(root, 'clone', 'origin', 'repo');
  const checkout = join(root, 'repo');
  writeFileSync(join(checkout, file), 'broken\n');
  git(checkout, 'add', '--', file);
  const sha = git(checkout, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit-tree', git(checkout, 'write-tree'), '-m', 'Fixture');
  git(checkout, 'update-ref', 'refs/heads/main', sha);
  git(checkout, 'push', 'origin', 'main');
  return sha;
}

export function inputAndPlan(sha: string): { input: TriageInput; plan: InvestigationPlan } {
  const input = { ...failure, repository: repo, commitSha: sha, target: file };
  return { input, plan: { incidentId: normalizeIncidentEvidence(input).incidentId, probableRootCause: 'Wrong value', confidence: 0.95,
    evidenceCitations: [{ file, line: 1, excerpt: 'broken' }], similarMemoryIds: [], repairEligibility: 'ELIGIBLE', escalationReason: null,
    remediationPlan: { targetFiles: [file], constraints: [], expectedChecks: ['test'], doNotTouch: [] } } };
}

export function makeScripts(root: string, mode?: CrashPoint | 'timeout'): void {
  const path = (name: string) => JSON.stringify(join(root, name));
  const pause = `fs.writeFileSync(${path('kill-ready')}, 'ready'); setInterval(() => {}, 1000);`;
  writeFileSync(join(root, 'tirion.cjs'), `const fs = require('node:fs');
    fs.readFileSync(0, 'utf8');
    const calls = ${path('tirion.calls')}; const first = !fs.existsSync(calls);
    fs.appendFileSync(calls, 'call\\n');
    if (fs.existsSync('partial.tmp') || fs.readFileSync('${file}', 'utf8') !== 'broken\\n') process.exit(7);
    if (${String(mode === 'tirion')} && first) {
      fs.writeFileSync('${file}', 'partial\\n'); fs.writeFileSync('partial.tmp', 'crash debris'); ${pause}
    } else if (${String(mode === 'timeout')}) {
      console.log(${JSON.stringify(githubToken)}); console.error(${JSON.stringify(sonarToken)}); setInterval(() => {}, 1000);
    } else fs.writeFileSync('${file}', 'fixed\\n');`);
  writeFileSync(join(root, 'verify.cjs'), `const fs = require('node:fs');
    const ok = fs.readFileSync('${file}', 'utf8') === 'fixed\\n' && !fs.existsSync('partial.tmp');
    const calls = ${path('verification.calls')};
    if (ok && ${String(mode === 'verification')} && !fs.existsSync(calls)) {
      fs.appendFileSync(calls, 'call\\n'); fs.writeFileSync('partial.tmp', 'verification debris'); ${pause}
    } else {
      if (ok) fs.appendFileSync(calls, 'call\\n');
      console.log('NIGHTOPS_TEST_COUNTS ' + JSON.stringify({ passed: Number(ok), failed: Number(!ok), skipped: 0 }));
      process.exitCode = Number(!ok);
    }`);
}

export function optionsFor(database: NightOpsDatabase, root: string, url: string, tirionTimeout = 60_000): RemediationOptions {
  return { database, runsDir: join(root, 'runs'), pushDestination: join(root, 'origin'),
    github: new GitHubClient({ allowedRepos: [repo], baseUrl: url, token: githubToken, timeoutMs: 10_000 }),
    sonar: new SonarQubeClient({ hostUrl: url, token: sonarToken, organization: 'org', projectKey: 'repo', timeoutMs: 1_000 }),
    tirion: new TirionRepairRunner({ sessionStorePath: join(root, 'sessions.json'), executable: process.execPath,
      args: [join(root, 'tirion.cjs')], timeoutMs: tirionTimeout }),
    verifier: new SandboxVerificationRunner({ commands: [{ name: 'test', command: process.execPath, args: [join(root, 'verify.cjs')] }] }),
    sonarTimeoutMs: 1_500, sonarPollIntervalMs: 10 };
}

interface MockOptions {
  hold?: 'draft' | 'ready';
  pendingSonar?: boolean;
  loseDraftResponse?: boolean;
  promotionFailure?: { status: number; headers?: Record<string, string> };
  sonarHttp?: number;
  gate?: string;
}
const draftInput = z.object({ head: z.string(), base: z.string(), body: z.string(), draft: z.literal(true) });
const mutation = z.object({ query: z.string(), variables: z.object({ id: z.string() }) });
interface Pr { number: number; node_id: string; html_url: string; state: 'open'; draft: boolean; body: string;
  head: { ref: string; sha: string }; base: { ref: string } }

async function readBody(req: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const chunk of req as AsyncIterable<unknown>) if (Buffer.isBuffer(chunk)) text += chunk.toString();
  return JSON.parse(text) as unknown;
}

export async function openMockApis(root: string, options: MockOptions = {}) {
  const prs: Pr[] = [];
  const calls: string[] = [];
  let pendingSonar = options.pendingSonar ?? false;
  let pendingPolls = 0;
  const hold = (effect: MockOptions['hold']) => {
    if (!effect || options.hold !== effect) return false;
    writeFileSync(join(root, 'kill-ready'), 'ready');
    return true;
  };
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    calls.push(`${req.method ?? ''} ${url.pathname}${url.search}`);
    const send = (data: unknown) => { res.setHeader('content-type', 'application/json').end(JSON.stringify(data)); };
    if (url.pathname.endsWith('/pulls')) {
      if (req.method === 'POST') {
        const { head, base, body } = draftInput.parse(await readBody(req));
        const number = prs.length + 1;
        const pr: Pr = { number, node_id: `pr-${String(number)}`, html_url: `https://example.com/pr/${String(number)}`, state: 'open', draft: true,
          head: { ref: head, sha: git(join(root, 'origin'), 'rev-parse', `refs/heads/${head}`) }, base: { ref: base }, body };
        prs.push(pr);
        if (hold('draft')) return;
        if (options.loseDraftResponse && number === 1) { res.destroy(); return; }
        send(pr);
      } else {
        const head = url.searchParams.get('head');
        send(head ? (options.loseDraftResponse ? [] : prs.filter((pr) => head === `org:${pr.head.ref}`)) : prs);
      }
    } else if (url.pathname.includes('/pulls/')) {
      if (options.promotionFailure) {
        res.writeHead(options.promotionFailure.status, options.promotionFailure.headers);
        res.end(githubToken);
      } else send(prs.find((pr) => url.pathname.endsWith(`/pulls/${String(pr.number)}`)) ?? null);
    } else if (url.pathname === '/graphql') {
      const input = mutation.parse(await readBody(req));
      const pr = prs.find((value) => value.node_id === input.variables.id);
      if (!pr?.draft || !input.query.includes('markPullRequestReadyForReview')) throw new Error('Unexpected Ready mutation');
      pr.draft = false;
      if (!hold('ready')) send({ data: { markPullRequestReadyForReview: { pullRequest: { id: pr.node_id, isDraft: false, headRefOid: pr.head.sha } } } });
    } else if (url.pathname === '/api/ce/component') {
      const pr = prs.find(({ number }) => String(number) === url.searchParams.get('pullRequest'));
      if (!pr) throw new Error('Missing PR selector');
      if (options.sonarHttp) { res.writeHead(options.sonarHttp).end(sonarToken); return; }
      if (options.gate === 'ABORT') { res.destroy(); return; }
      if (pendingSonar) {
        send({ current: { id: `ce-${String(pr.number)}`, status: 'IN_PROGRESS', revision: pr.head.sha }, queue: [] });
        // The second poll proves that the child received and acted on a real pending response.
        if (++pendingPolls === 2) writeFileSync(join(root, 'kill-ready'), 'ready');
        return;
      }
      send({ current: { id: `ce-${String(pr.number)}`, status: 'SUCCESS', analysisId: `analysis-${String(pr.number)}`, revision: pr.head.sha }, queue: [] });
    } else if (url.pathname === '/api/qualitygates/project_status' && url.searchParams.get('analysisId')?.startsWith('analysis-')) {
      send({ projectStatus: { status: options.gate === 'MALFORMED' ? 100 : options.gate ?? 'OK' } });
    } else if (url.pathname === '/api/issues/search') send({ issues: [] });
    else res.writeHead(404).end();
  }
  const server = createServer((req, res) => { void handle(req, res).catch(() => { res.writeHead(500).end(); }); });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Mock server unavailable');
  return { url: `http://127.0.0.1:${String(addr.port)}`, prs, calls,
    finishSonarAnalysis: () => { pendingSonar = false; }, close: async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
  } };
}
