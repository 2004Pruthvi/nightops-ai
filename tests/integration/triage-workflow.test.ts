import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agent, isRetryingModelProvider } from '@future-agi/omega-core';
import { scriptedModel, type ScriptedTurn } from '@future-agi/omega-core/testing';
import { createNightOpsModelProvider, normalizeIncidentEvidence } from '@nightops/agents';
import { NightOpsDatabase, openOmegaWorkflowStores } from '@nightops/persistence';
import { createRunId, loadNightOpsConfig, RunEventRecordSchema, type InvestigationPlan, type TriageInput } from '@nightops/shared';
import { NightOpsTriageCoordinator } from '@nightops/workflows';
import { expect, it, vi } from 'vitest';
import { readWorkspaceFile } from '../../packages/agents/src/workspace.js';
import { failure } from '../recovery/triage-fixture.js';

const file = 'src/file.ts';
const excerpt = 'return 1;';
const readTurn = (path: string, id = 'read-source'): ScriptedTurn => ({ toolCalls: [{ id, name: 'workspace_read_file', arguments: { path } }] });

function eligible(input: TriageInput): InvestigationPlan {
  return {
    incidentId: normalizeIncidentEvidence(input).incidentId, probableRootCause: 'The result is hard-coded', confidence: 0.9,
    evidenceCitations: [{ file, line: 2, excerpt }], similarMemoryIds: [], repairEligibility: 'ELIGIBLE', escalationReason: null,
    remediationPlan: { targetFiles: [file], constraints: [], expectedChecks: ['Run the unit test'], doNotTouch: [] },
  };
}

async function withTriage(input: TriageInput, turns: readonly ScriptedTurn[], check: (fixture: {
  coordinator: NightOpsTriageCoordinator; database: NightOpsDatabase; stores: Awaited<ReturnType<typeof openOmegaWorkflowStores>>;
  runId: string; root: string; sentinel: ReturnType<typeof scriptedModel>; investigator: ReturnType<typeof scriptedModel>;
}) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'nightops-integration-'));
  const dbPath = join(root, 'nightops.sqlite');
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, file), `export function compute() {\n  ${excerpt}\n}\n`);
    writeFileSync(join(root, '.env'), 'TEST_VALUE=not-for-agent');
    const database = new NightOpsDatabase(dbPath);
    try {
      const stores = await openOmegaWorkflowStores(dbPath);
      try {
        const runId = createRunId();
        database.createShiftRun({ runId, mode: 'SHIFT', status: 'RUNNING', startedAtUtc: input.detectedAtUtc, endedAtUtc: null });
        const sentinel = scriptedModel({ id: 'sentinel-test', turns: [JSON.stringify(normalizeIncidentEvidence(input))] });
        const investigator = scriptedModel({ id: 'investigator-test', turns });
        const coordinator = new NightOpsTriageCoordinator({ database, stores, runsDir: join(root, 'runs'), sentinelModel: sentinel, investigatorModel: investigator });
        await check({ coordinator, database, stores, runId, root, sentinel, investigator });
      } finally { stores.close(); }
    } finally { database.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

it('hands normalized evidence to Investigator, journals the workspace read and skips duplicate work', async () => {
  const plan = eligible(failure);
  await withTriage(failure, [readTurn(file), JSON.stringify(plan)], async ({ coordinator, database, stores, runId, root, sentinel, investigator }) => {
    const incident = await coordinator.run(runId, failure, root);
    expect(incident.currentStage).toBe('INVESTIGATED');
    expect(incident.plan).toMatchObject({ repairEligibility: 'ELIGIBLE', evidenceCitations: plan.evidenceCitations });
    expect(incident.plan?.probableRootCause).toMatch(/^Unverified hypothesis:/);
    expect(database.listAgentRuns(incident.incidentId).map(({ agent }) => agent)).toEqual(['sentinel', 'investigator']);
    expect(database.getLatestIncidentCheckpoint(incident.incidentId)?.checkpoint).toMatchObject({ phase: 'finished' });
    const record = await stores.workflowRunStore.get(incident.workflowRunId);
    expect(record?.status).toBe('succeeded');
    expect(record?.run.steps.map(({ nodeId }) => nodeId)).toEqual(['input', 'sentinel', 'investigator', 'output']);
    const journal = await stores.durableTaskJournalStore.list();
    expect(journal.some(({ status }) => status === 'succeeded')).toBe(true);
    expect(JSON.stringify(investigator.requests[0]?.messages)).toContain(incident.incidentId);
    expect(JSON.stringify(investigator.requests[1]?.messages)).toContain('2:   return 1;');
    expect(sentinel.requests[0]?.tools.map(({ name }) => name).sort()).toEqual(['incident_dedupe_lookup', 'normalize_incident_evidence']);
    expect(investigator.requests[0]?.tools.map(({ name }) => name).sort()).toEqual(['git_diff_summary', 'workspace_read_file']);

    const duplicate = await coordinator.run(runId, { ...failure, detectedAtUtc: '2026-01-02T00:00:00.000Z' }, root);
    expect(duplicate.incidentId).toBe(incident.incidentId);
    expect(sentinel.calls).toBe(1);
    expect(investigator.calls).toBe(2);
    expect(database.listIncidents()).toHaveLength(1);
    const log = readFileSync(join(root, 'runs', runId, 'events.jsonl'), 'utf8');
    const events = log.trimEnd().split('\n').map((line) => RunEventRecordSchema.parse(JSON.parse(line)));
    expect(events.at(-1)).toMatchObject({ kind: 'incident.duplicate_prevented', incidentId: incident.incidentId });
  });
}, 30_000);

it('hints the TypeScript source for a missing ESM import without escalating', async () => {
  const plan = eligible(failure);
  const turns = [readTurn('src/file.js', 'read-import'), readTurn(file), JSON.stringify(plan)];
  await withTriage(failure, turns, async ({ coordinator, runId, root, investigator }) => {
    const incident = await coordinator.run(runId, failure, root);
    expect(incident.currentStage).toBe('INVESTIGATED');
    expect(incident.plan).toMatchObject({ repairEligibility: 'ELIGIBLE', evidenceCitations: plan.evidenceCitations });
    const hint = JSON.stringify(investigator.requests[1]?.messages);
    expect(hint).toContain("TypeScript ESM import 'src/file.js' is not on disk; call workspace_read_file on 'src/file.ts'");
    expect(hint).not.toContain('2:   return 1;');
    expect(JSON.stringify(investigator.requests[2]?.messages)).toContain('2:   return 1;');
  });
}, 30_000);

it.each(['src/missing.ts', 'src/missing.js', 'src/file.js', 'alias/file.js'])('escalates when %s cannot be read or safely redirected', async (path) => {
  await withTriage(failure, [readTurn(path), JSON.stringify(eligible(failure))], async ({ coordinator, runId, root, investigator }) => {
    mkdirSync(join(root, 'src/file.js'));
    const protectedDir = join(root, 'node_modules');
    mkdirSync(protectedDir);
    writeFileSync(join(protectedDir, 'file.ts'), 'not readable');
    symlinkSync(protectedDir, join(root, 'alias'), 'junction');
    const incident = await coordinator.run(runId, failure, root);
    expect(incident.currentStage).toBe('ESCALATED');
    expect(incident.plan?.escalationReason).toBe('A workspace evidence tool failed or rejected a path');
    const messages = JSON.stringify(investigator.requests[1]?.messages);
    expect(messages).toContain('Workspace file is unavailable, protected, or outside the root');
    expect(messages).not.toContain('TypeScript ESM import');
  });
}, 30_000);

it.each(['after_superstep', 'failed'] as const)('resumes before an empty %s checkpoint left by Sentinel', async (phase) => {
  await withTriage(failure, [JSON.stringify(eligible(failure))], async ({ coordinator, database, stores, runId, root, sentinel, investigator }) => {
    const interrupted = new NightOpsTriageCoordinator({ database, stores, runsDir: join(root, 'runs'), investigatorModel: investigator,
      sentinelModel: scriptedModel({ id: sentinel.id, turns: [new Error('Sentinel interrupted')] }) });
    await expect(interrupted.run(runId, failure, root)).rejects.toThrow('Triage workflow failed');
    const [incident] = database.listIncidents();
    if (!incident) throw new Error('Missing interrupted incident');
    const record = await stores.workflowRunStore.get(incident.workflowRunId);
    if (!record) throw new Error('Missing interrupted workflow run');
    const [resumeCheckpoint, failedCheckpoint] = record.run.checkpoints;
    if (!resumeCheckpoint || !failedCheckpoint) throw new Error('Missing interrupted workflow checkpoints');
    expect(record.status).toBe('failed');
    expect(resumeCheckpoint).toMatchObject({ superstep: 0, nextNodeIds: ['sentinel'] });
    expect(failedCheckpoint).toMatchObject({ superstep: 1, nextNodeIds: [] });
    expect(record.run.steps.at(-1)).toMatchObject({ nodeId: 'sentinel', status: 'failed', superstep: 1 });
    await stores.workflowRunStore.save({ ...record, run: { ...record.run, checkpoints: [resumeCheckpoint, { ...failedCheckpoint, phase }] } });

    const recovery = await coordinator.execute(incident, true);
    expect(recovery).toMatchObject({ resumedFromCheckpointId: resumeCheckpoint.id, resumedStage: 'INVESTIGATED' });
    expect(database.getIncident(incident.incidentId)?.currentStage).toBe('INVESTIGATED');
    expect(sentinel.calls).toBe(1);
    expect(investigator.calls).toBe(1);
    const resumed = await stores.workflowRunStore.get(incident.workflowRunId);
    expect(resumed?.run.steps.map(({ nodeId, status }) => [nodeId, status])).toEqual([
      ['input', 'succeeded'], ['sentinel', 'succeeded'], ['investigator', 'succeeded'], ['output', 'succeeded'],
    ]);
    expect(resumed?.run.checkpoints.map(({ id }) => id)).not.toContain(failedCheckpoint.id);
  });
}, 30_000);

it.each(['', 'JsOn'])('accepts a fenced investigation plan with info string %j', async (info) => {
  const answer = `  \n\`\`\`${info}\r\n${JSON.stringify(eligible(failure))}\r\n\`\`\`  \n`;
  await withTriage(failure, [answer], async ({ coordinator, runId, root }) => {
    expect((await coordinator.run(runId, failure, root)).currentStage).toBe('INVESTIGATED');
  });
}, 30_000);

it('escalates a fenced investigation plan without a closing fence', async () => {
  const answer = `\`\`\`json\n${JSON.stringify(eligible(failure))}\n${' '.repeat(16_384)}`;
  await withTriage(failure, [answer], async ({ coordinator, runId, root }) => {
    const incident = await coordinator.run(runId, failure, root);
    expect(incident.currentStage).toBe('ESCALATED');
    expect(incident.plan?.escalationReason).toBe('No valid investigation plan for this incident');
  });
}, 30_000);

it.each([
  { label: 'low confidence', change: { confidence: 0.69 }, input: failure, reason: 'below 0.70' },
  { label: 'missing corroboration', change: { evidenceCitations: [{ file, line: 2, excerpt: 'return 9;' }] }, input: failure, reason: 'do not corroborate' },
  { label: 'protected CI path', change: { remediationPlan: { ...eligible(failure).remediationPlan, targetFiles: ['.github/workflows/ci.yml'] } }, input: failure, reason: 'protected or invalid path' },
  { label: 'auth variable in the evidence', change: {}, input: { ...failure, evidence: ['GITHUB_TOKEN is missing'] }, reason: 'authentication, credentials, or protected data' },
])('escalates $label even when the model asks for eligibility', async ({ change, input, reason }) => {
  await withTriage(input, [JSON.stringify({ ...eligible(input), ...change })], async ({ coordinator, runId, root }) => {
    const incident = await coordinator.run(runId, input, root);
    expect(incident.currentStage).toBe('ESCALATED');
    expect(incident.plan?.repairEligibility).toBe('ESCALATE');
    expect(incident.plan?.escalationReason).toContain(reason);
    expect(incident.plan?.probableRootCause).toBe('Root cause not established from available evidence.');
  });
}, 30_000);

it.each(['../outside.ts', '..\\outside.ts', '.env'])('refuses %s directly and through the Omega tool', async (path) => {
  await withTriage(failure, [readTurn(path), JSON.stringify(eligible(failure))], async ({ coordinator, runId, root, investigator }) => {
    expect(() => readWorkspaceFile(root, path)).toThrow('Workspace path is protected or invalid');
    const incident = await coordinator.run(runId, failure, root);
    expect(incident.currentStage).toBe('ESCALATED');
    expect(incident.plan?.escalationReason).toContain('rejected a path');
    expect(JSON.stringify(investigator.requests[1]?.messages)).toContain('outside the root');
    expect(JSON.stringify(investigator.requests)).not.toContain('not-for-agent');
  });
}, 30_000);

it('refuses a link that resolves outside the workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-link-'));
  try {
    const workspace = join(root, 'workspace');
    const outside = join(root, 'outside');
    mkdirSync(workspace);
    mkdirSync(outside);
    writeFileSync(join(outside, 'file.ts'), excerpt);
    symlinkSync(outside, join(workspace, 'alias'), 'junction');
    expect(() => readWorkspaceFile(workspace, 'alias/file.ts')).toThrow('escapes the root');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('wraps the Google model even when Omega automatic retries are disabled', () => {
  vi.stubEnv('OMEGA_MODEL_RETRY', 'off');
  try {
    const model = 'google:gemini-3.5-flash-lite';
    const provider = createNightOpsModelProvider(loadNightOpsConfig({ NIGHTOPS_OMEGA_MODEL: model }));
    expect(provider.id).toBe(model);
    expect(isRetryingModelProvider(provider)).toBe(true);
  } finally { vi.unstubAllEnvs(); }
});

it('uses the retry-wrapped native Ollama transport with configured host and context', async () => {
  const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ message: { content: '{"ok":true}' } }));
  vi.stubGlobal('fetch', fakeFetch);
  try {
    const provider = createNightOpsModelProvider(loadNightOpsConfig({ NIGHTOPS_OMEGA_MODEL: 'ollama:qwen2.5-coder:7b',
      OLLAMA_HOST: 'http://127.0.0.1:11999', OLLAMA_NUM_CTX: '8192' }));
    expect(provider.id).toBe('ollama:qwen2.5-coder:7b');
    expect(isRetryingModelProvider(provider)).toBe(true);
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } } };
    const answer = await provider.generate({ agent: agent({ name: 'test', instructions: 'Return JSON' }).spec,
      messages: [{ role: 'user', content: 'Ready?' }], tools: [], modalities: ['text'],
      responseFormat: { name: 'test', type: 'json_schema', schema } });
    expect(answer.content).toBe('{"ok":true}');
    expect(fakeFetch).toHaveBeenCalledTimes(1);
    const [url, init] = fakeFetch.mock.calls[0] ?? [];
    expect(typeof url === 'string' ? url : url instanceof URL ? url.href : url?.url).toBe('http://127.0.0.1:11999/api/chat');
    if (typeof init?.body !== 'string') throw new Error('Ollama request body was not serialized');
    expect(JSON.parse(init.body)).toMatchObject({ model: 'qwen2.5-coder:7b', options: { num_ctx: 8192 }, format: schema });
  } finally { vi.unstubAllGlobals(); }
});
