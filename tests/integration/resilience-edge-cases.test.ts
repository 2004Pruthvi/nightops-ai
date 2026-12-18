import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunId } from '@nightops/shared';
import { normalizeIncidentEvidence } from '@nightops/agents';
import { TirionRepairResultSchema, inspectRepairBranchState, prepareRepairWorktree, removeWorktree,
  repairBranchName, resetWorktreeToBase } from '@nightops/integrations';
import { NightOpsDatabase } from '@nightops/persistence';
import { NightOpsRemediationCoordinator } from '@nightops/workflows';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { file, git, githubToken, inputAndPlan, makeRepository, makeScripts, openMockApis, optionsFor, repo, sonarToken } from '../recovery/remediation-fixture.js';

beforeAll(() => { vi.stubEnv('GITHUB_TOKEN', githubToken); vi.stubEnv('SONAR_TOKEN', sonarToken); });
afterAll(() => { vi.unstubAllEnvs(); });

async function withRepair(mock: Parameters<typeof openMockApis>[1], check: (data: {
  api: Awaited<ReturnType<typeof openMockApis>>; database: NightOpsDatabase; root: string; incidentId: string; runId: string;
}) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'nightops-resilience-'));
  try {
    const { input, plan } = inputAndPlan(makeRepository(root));
    makeScripts(root);
    const api = await openMockApis(root, mock);
    try {
      const database = new NightOpsDatabase(join(root, 'test.sqlite'));
      try {
        const { incidentId } = plan;
        const runId = createRunId();
        database.createShiftRun({ runId, mode: 'SHIFT', status: 'RUNNING', startedAtUtc: input.detectedAtUtc, endedAtUtc: null });
        database.upsertIncident(normalizeIncidentEvidence(input), { runId, input, workflowRunId: 'resilience-triage', workspaceRoot: join(root, 'repo') });
        database.updateIncidentStage(incidentId, 'INVESTIGATING');
        database.updateIncidentStage(incidentId, 'INVESTIGATED', plan);
        await check({ api, database, root, incidentId, runId });
        expect(database.listPendingSideEffects(incidentId)).toEqual([]);
      } finally { database.close(); }
    } finally { await api.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

it('reuses a same-base branch and rejects an advanced or unrelated branch without resetting it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-branch-'));
  try {
    const baseCommitSha = makeRepository(root);
    const repositoryPath = join(root, 'repo');
    const { incidentId } = inputAndPlan(baseCommitSha).plan;
    const input = { incidentId, attempt: 1, repositoryPath, baseCommitSha };
    const tree = await prepareRepairWorktree(input);
    expect(await prepareRepairWorktree(input)).toEqual(tree);
    await removeWorktree(repositoryPath, tree);
    expect(await prepareRepairWorktree(input)).toEqual(tree);
    writeFileSync(join(tree.worktreePath, file), 'fixed\n');
    git(tree.worktreePath, 'add', file);
    const modified = git(tree.worktreePath, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit-tree',
      git(tree.worktreePath, 'write-tree'), '-p', baseCommitSha, '-m', 'Modified externally');
    git(tree.worktreePath, 'update-ref', `refs/heads/${tree.branchName}`, modified);
    await expect(prepareRepairWorktree(input)).rejects.toThrow('different commit');
    await expect(resetWorktreeToBase(tree)).rejects.toThrow('changed before reset');
    expect(git(tree.worktreePath, 'rev-parse', 'HEAD')).toBe(modified);
    await removeWorktree(repositoryPath, tree);
    await expect(prepareRepairWorktree(input)).rejects.toThrow('different commit');
    expect(await inspectRepairBranchState(input)).toMatchObject({ hasCommittedPatch: true, headSha: modified, worktree: tree,
      diff: { afterCommitSha: modified, changedFiles: [{ path: file, insertions: 1, deletions: 1 }] }, dirty: false });
    await removeWorktree(repositoryPath, tree);
    const unrelated = git(repositoryPath, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit-tree',
      git(repositoryPath, 'write-tree'), '-m', 'Unrelated root');
    git(repositoryPath, 'update-ref', `refs/heads/${tree.branchName}`, unrelated);
    await expect(inspectRepairBranchState(input)).rejects.toThrow(/merge-base/);
    expect(git(repositoryPath, 'rev-parse', tree.branchName)).toBe(unrelated);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

it.each([true, false])('reuses a single PR (lost POST response: %s)', async (loseDraftResponse) => {
  await withRepair({ loseDraftResponse }, async ({ api, root, database, incidentId }) => {
    const client = optionsFor(database, root, api.url).github;
    const headSha = git(join(root, 'origin'), 'rev-parse', 'HEAD');
    const branchName = repairBranchName(incidentId, 1);
    git(join(root, 'origin'), 'update-ref', `refs/heads/${branchName}`, headSha);
    const input = { branchName, base: 'main', headSha, title: 'Repair', body: 'Evidence', idempotencyKey: `pr:${incidentId}:a1` };
    const expected = { number: 1, branchName, headSha, draft: true, state: 'open' };
    await expect(client.createOrReuseDraftPullRequest(repo, input)).resolves.toMatchObject(expected);
    await expect(client.createOrReuseDraftPullRequest(repo, input)).resolves.toMatchObject(expected);
    expect(api.calls.filter((call) => call === 'POST /repos/org/repo/pulls')).toHaveLength(1);
    expect(api.prs.map(({ body }) => body)).toEqual([`Evidence\n\n<!-- nightops-idempotency-key: ${input.idempotencyKey} -->`]);
    const afterPost = api.calls.slice(api.calls.indexOf('POST /repos/org/repo/pulls') + 1);
    expect(afterPost.some((call) => call.includes('base=main'))).toBe(loseDraftResponse);
  });
}, 30_000);

it.each([[401, {}, /HTTP 401 \(unauthorized\)/], [429, { 'Retry-After': '13' }, /rate limit \(HTTP 429\); retry after 13 seconds/],
  [403, { 'X-RateLimit-Remaining': '0' }, /rate limit \(HTTP 403\); retry after (?:[1-9]\d*) seconds/]] as const)(
  'blocks promotion on GitHub HTTP %s with redacted feedback', async (status, headers, message) => {
    const reset = status === 403 ? { 'X-RateLimit-Reset': String(Math.floor(Date.now() / 1_000) + 120) } : {};
    await withRepair({ promotionFailure: { status, headers: { ...headers, ...reset } } }, async ({ api, database, root, incidentId, runId }) => {
      const options = optionsFor(database, root, api.url);
      const result = await new NightOpsRemediationCoordinator(options).run(incidentId);
      expect(result).toMatchObject({ currentStage: 'BLOCKED', attempt: 1, verificationVerdict: { prState: 'DRAFT',
        feedback: { kind: 'publication' } } });
      expect(result.verificationVerdict?.feedback?.messages.join(' ')).toMatch(message);
      const log = readFileSync(join(options.runsDir, runId, 'events.jsonl'), 'utf8');
      expect(JSON.stringify(result) + log + JSON.stringify(database.getSideEffect(`github_pr_ready:${incidentId}:a1`))).not.toContain(githubToken);
      expect(api.prs.map(({ draft }) => draft)).toEqual([true]);
      expect(api.calls.filter((call) => call === 'POST /graphql')).toHaveLength(0);
    });
  }, 45_000);

it.each([
  [{ sonarHttp: 401 }, 'UNAVAILABLE', /HTTP 401/], [{ sonarHttp: 403 }, 'UNAVAILABLE', /HTTP 403/],
  [{ gate: 'UNKNOWN' }, 'UNAVAILABLE', /UNKNOWN/], [{ gate: 'WARN' }, 'UNAVAILABLE', /WARN/],
  [{ gate: 'NONE' }, 'PENDING', /deadline reached/], [{ gate: 'MALFORMED' }, 'UNAVAILABLE', /Unexpected SonarQube response/],
  [{ gate: 'ABORT' }, 'UNAVAILABLE', /fetch failed/],
] as const)('never promotes on nonpassing Sonar evidence %j', async (mock, status, notes) => {
  await withRepair(mock, async ({ api, database, root, incidentId }) => {
    const result = await new NightOpsRemediationCoordinator(optionsFor(database, root, api.url)).run(incidentId);
    expect(result).toMatchObject({ currentStage: 'BLOCKED', attempt: 1, verificationVerdict: { prState: 'DRAFT',
      sonarReport: { status } } });
    expect(result.verificationVerdict?.sonarReport?.notes).toMatch(notes);
    expect(JSON.stringify(result)).not.toContain(sonarToken);
    expect(api.prs.map(({ draft }) => draft)).toEqual([true]);
    expect(api.calls.filter((call) => call === 'POST /graphql')).toHaveLength(0);
  });
}, 90_000);

it('bounds Tirion timeouts to three attempts and redacts captured credentials', async () => {
  await withRepair({}, async ({ api, database, root, incidentId, runId }) => {
    makeScripts(root, 'timeout');
    const options = optionsFor(database, root, api.url, 1_800);
    const result = await new NightOpsRemediationCoordinator(options).run(incidentId);
    expect(result).toMatchObject({ currentStage: 'ESCALATED', attempt: 3, verificationVerdict: {
      prState: 'NONE', feedback: { kind: 'repair' } } });
    expect(result.verificationVerdict?.feedback?.messages.join(' ')).toContain('Tirion timed out');
    for (const attempt of [1, 2, 3]) {
      const receipt = database.getSideEffect(`tirion_repair:${incidentId}:a${String(attempt)}`);
      const tirion = TirionRepairResultSchema.parse(receipt?.outcome);
      expect(tirion).toMatchObject({ timedOut: true, succeeded: false });
      expect(tirion.stdout).toContain('[REDACTED]');
      expect(tirion.stderr).toContain('[REDACTED]');
      expect(JSON.stringify(tirion)).not.toContain(githubToken);
      expect(JSON.stringify(tirion)).not.toContain(sonarToken);
    }
    const evidence = JSON.stringify(result) + readFileSync(join(options.runsDir, runId, 'events.jsonl'), 'utf8');
    expect(evidence).not.toContain(githubToken);
    expect(evidence).not.toContain(sonarToken);
    expect(readFileSync(join(root, 'tirion.calls'), 'utf8')).toBe('call\ncall\ncall\n');
    expect(api.calls).toEqual([]);
  });
}, 90_000);
