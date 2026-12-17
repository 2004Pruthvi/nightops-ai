import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { normalizeIncidentEvidence } from '@nightops/agents';
import { GitHubClient, SandboxVerificationRunner, SonarQubeClient, TirionRepairRunner } from '@nightops/integrations';
import { NightOpsDatabase } from '@nightops/persistence';
import { createRunId } from '@nightops/shared';
import { NightOpsRemediationCoordinator } from '@nightops/workflows';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { failure } from '../recovery/triage-fixture.js';

const file = 'value.txt';
const creds = ['GITHUB_TOKEN', 'SONAR_TOKEN', 'GEMINI_API_KEY'];
const isolation = `if (${JSON.stringify(creds)}.some((key) => process.env[key])) throw new Error('Credential leaked');`;
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

interface Pr { number: number; node_id: string; html_url: string; state: string; draft: boolean; body: string;
  head: { ref: string; sha: string }; base: { ref: string } }
const draftInput = z.object({ head: z.string(), base: z.string(), body: z.string(), draft: z.literal(true) });
const mutation = z.object({ query: z.string(), variables: z.object({ id: z.string() }) });
async function body(req: IncomingMessage): Promise<unknown> {
  let buffer = '';
  for await (const item of req as AsyncIterable<unknown>) { if (Buffer.isBuffer(item)) buffer += item.toString(); }
  return JSON.parse(buffer) as unknown;
}

function mockApis(origin: string, gate: string) {
  const prs: Pr[] = [];
  const calls: string[] = [];
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    calls.push(`${req.method ?? ''} ${url.pathname}${url.search}`);
    const send = (payload: unknown): ServerResponse => res.setHeader('content-type', 'application/json').end(JSON.stringify(payload));
    if (req.method === 'POST' && url.pathname.endsWith('/pulls')) {
      const input = draftInput.parse(await body(req));
      const number = prs.length + 1;
      const pr = { number, node_id: `pr-${String(number)}`, html_url: `https://example.com/pr/${String(number)}`, state: 'open', draft: input.draft,
        head: { ref: input.head, sha: git(origin, 'rev-parse', `refs/heads/${input.head}`) }, base: { ref: input.base }, body: input.body };
      prs.push(pr);
      return send(pr);
    }
    if (url.pathname.endsWith('/pulls')) {
      const head = url.searchParams.get('head');
      return send(head ? prs.filter((pr) => head === `org:${pr.head.ref}`) : prs);
    }
    if (url.pathname.includes('/pulls/')) return send(prs.find((pr) => url.pathname.endsWith(`/pulls/${String(pr.number)}`)));
    if (url.pathname === '/graphql') {
      const input = mutation.parse(await body(req));
      const pr = prs.find((pr) => pr.node_id === input.variables.id);
      if (!pr || !input.query.includes('markPullRequestReadyForReview')) throw new Error('Unexpected mutation');
      pr.draft = false;
      return send({ data: { markPullRequestReadyForReview: { pullRequest: { id: pr.node_id, isDraft: pr.draft, headRefOid: pr.head.sha } } } });
    }
    if (url.pathname === '/api/ce/component') {
      const pr = prs.find(({ number }) => String(number) === url.searchParams.get('pullRequest'));
      if (!pr) throw new Error('Missing PR selector');
      if (gate === 'UNAVAILABLE') { res.statusCode = 403; return send({}); }
      return send({ current: gate === 'PENDING' ? null : { id: `ce-${String(pr.number)}`, status: 'SUCCESS', analysisId: `analysis-${String(pr.number)}`, revision: pr.head.sha }, queue: [] });
    }
    if (url.pathname === '/api/qualitygates/project_status' && url.searchParams.get('analysisId')?.startsWith('analysis-')) return send({ projectStatus: { status: gate } });
    if (url.pathname === '/api/issues/search') return send({ issues: [] });
    res.statusCode = 404;
    send({});
  }
  const server = createServer((req, res) => { void handle(req, res).catch(() => { res.statusCode = 500; res.end(); }); });
  return { server, prs, calls };
}

// All cases use the same environment. A timed-out case's cleanup must not unstub it for the next case.
beforeAll(() => {
  for (const key of creds) vi.stubEnv(key, `fixture-${key}`);
  vi.stubEnv('TIRION_HOME', 'fixture-tirion-home');
});
afterAll(() => { vi.unstubAllEnvs(); });

it.each([['OK', 'PR_READY', 2], ['PENDING', 'BLOCKED', 1], ['UNAVAILABLE', 'BLOCKED', 1], ['ERROR', 'ESCALATED', 3]] as const)(
  'runs a real isolated repair loop with Sonar %s', async (gate, stage, attempt) => {
    const root = mkdtempSync(join(tmpdir(), 'nightops-repair-'));
    try {
      git(root, 'init', '--bare', '--initial-branch=main', 'origin');
      git(root, 'clone', 'origin', 'repo');
      const repository = join(root, 'repo');
      const origin = join(root, 'origin');
      writeFileSync(join(repository, file), 'broken\n');
      git(repository, 'add', '--', file);
      const sha = git(repository, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit-tree', git(repository, 'write-tree'), '-m', 'Fixture');
      git(repository, 'update-ref', 'refs/heads/main', sha);
      git(repository, 'push', 'origin', 'main');
      const tirion = join(root, 'tirion.cjs');
      const verify = join(root, 'verify.cjs');
      writeFileSync(tirion, `${isolation}
        const fs = require('node:fs'); const prompt = fs.readFileSync(0, 'utf8');
        if (process.env.TIRION_HOME !== 'fixture-tirion-home' || !prompt.includes('trust="none"')) process.exit(5);
        const session = process.argv[process.argv.indexOf('--session-id') + 1];
        if (${String(gate === 'OK')} && session.endsWith('a2') && !prompt.includes('previousFailure')) process.exit(6);
        fs.writeFileSync('${file}', ${String(gate === 'OK')} && session.endsWith('a1') ? 'still broken\\n' : 'fixed\\n');`);
      writeFileSync(verify, `${isolation}
        if (process.env.TIRION_HOME) process.exit(7);
        const ok = require('node:fs').readFileSync('${file}', 'utf8').trim() === 'fixed';
        console.log('NIGHTOPS_TEST_COUNTS ' + JSON.stringify({ passed: Number(ok), failed: Number(!ok), skipped: 0 }));
        process.exitCode = Number(!ok);`);
      const { server, prs, calls } = mockApis(origin, gate);
      try {
        await once(server.listen(0, '127.0.0.1'), 'listening');
        const addr = server.address();
        if (!addr || typeof addr === 'string') throw new Error('Mock server unavailable');
        const url = `http://127.0.0.1:${String(addr.port)}`;
        const db = new NightOpsDatabase(join(root, 'nightops.sqlite'));
        try {
          const input = { ...failure, repository: 'org/repo', commitSha: sha };
          const incident = normalizeIncidentEvidence(input);
          const runId = createRunId();
          const runsDir = join(root, 'runs');
          db.createShiftRun({ runId, mode: 'SHIFT', status: 'RUNNING', startedAtUtc: input.detectedAtUtc, endedAtUtc: null });
          db.upsertIncident(incident, { runId, workflowRunId: 'fixture', input, workspaceRoot: repository });
          db.updateIncidentStage(incident.incidentId, 'INVESTIGATING');
          db.updateIncidentStage(incident.incidentId, 'INVESTIGATED', { incidentId: incident.incidentId, probableRootCause: 'Wrong value', confidence: 0.9,
            evidenceCitations: [], similarMemoryIds: [], repairEligibility: 'ELIGIBLE', escalationReason: null,
            remediationPlan: { targetFiles: [file], constraints: [], expectedChecks: ['test'], doNotTouch: [] } });
          const coordinator = new NightOpsRemediationCoordinator({ database: db, runsDir,
            github: new GitHubClient({ baseUrl: url, allowedRepos: ['org/repo'] }), sonar: new SonarQubeClient({ hostUrl: url, organization: 'org', projectKey: 'repo' }),
            tirion: new TirionRepairRunner({ sessionStorePath: join(root, 'sessions.json'), executable: process.execPath, args: [tirion] }),
            verifier: new SandboxVerificationRunner({ commands: [{ name: 'test', command: process.execPath, args: [verify] }] }),
            pushDestination: origin, sonarPollIntervalMs: 10, sonarTimeoutMs: gate === 'PENDING' ? 300 : 2_000 });
          const result = await coordinator.run(incident.incidentId);
          expect(result).toMatchObject({ currentStage: stage, attempt, verificationVerdict: { testsBefore: { failed: 1 }, testsAfter: { passed: 1 } } });
          expect(prs.map(({ draft }) => draft)).toEqual(gate === 'ERROR' ? [true, true, true] : [gate !== 'OK']);
          expect(calls.filter((call) => call.includes('/graphql'))).toHaveLength(gate === 'OK' ? 1 : 0);
          expect(calls.some((call) => call.includes('/merge'))).toBe(false);
          expect(db.getLatestIncidentCheckpoint(incident.incidentId)?.currentStage).toBe(stage);
          expect(db.listPendingSideEffects()).toEqual([]);
          const log = readFileSync(join(runsDir, runId, 'events.jsonl'), 'utf8');
          expect(log.includes('RETRY_PENDING')).toBe(attempt > 1);
          expect(db.listIncidentEvents(incident.incidentId)).toHaveLength(log.trimEnd().split('\n').length);
        } finally { db.close(); }
      } finally { server.closeAllConnections(); await new Promise<void>((resolve) => { server.close(() => { resolve(); }); }); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
