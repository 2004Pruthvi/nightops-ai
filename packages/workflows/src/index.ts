import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, agentStep, defineWorkflow, inputStep,
  outputStep, workflowEdge, workflowRunCheckpoint, workflowRunCheckpointsThrough,
  type AgentWorkflowRunOutput, type AgentWorkflowStepResult, type ModelProvider, type OmegaAgent,
  type AgentWorkflowCheckpoint, type ContentPart, type JsonValue, type WorkflowRunRecord,
} from '@future-agi/omega-core';
import { z } from 'zod';
import { assessInvestigation, createInvestigatorAgent, createSentinelAgent, MEMORY_RECALL_TOOL, normalizeIncidentEvidence } from '@nightops/agents';
import { RunLogWriter, type IncidentRecord, type NightOpsDatabase, type NightOpsLessonMemory, type OmegaWorkflowStores } from '@nightops/persistence';
import { InvestigationPlanSchema, TriageInputSchema, redactSecrets, sanitizeForPrompt, type RecoveryEvent, type TriageInput } from '@nightops/shared';

export { AgentWorkflowRunner, defineWorkflow };
export { NightOpsRemediationCoordinator, type RemediationOptions } from './remediation.js';
export { NightOpsPipelineCoordinator, type PipelineOptions, type PipelineFailure } from './full-pipeline.js';
export { NightOpsRecoveryCoordinator } from './reconciliation.js';
export { discoverRepositoryFailures, type DiscoveryOptions, type DiscoveryResult, type PollError } from './discovery.js';
export { NightOpsShiftScheduler, type ShiftSchedulerOptions, type RegressionResult } from './scheduler.js';

export function buildTriageWorkflow(sentinel: OmegaAgent, investigator: OmegaAgent) {
  return defineWorkflow({ id: 'nightops-triage', name: 'NightOps triage',
    steps: [inputStep('input'), agentStep('sentinel', sentinel), agentStep('investigator', investigator), outputStep('output')],
    edges: [workflowEdge('input', 'sentinel'), workflowEdge('sentinel', 'investigator'), workflowEdge('investigator', 'output')],
  });
}

export interface TriageOptions {
  database: NightOpsDatabase;
  stores: OmegaWorkflowStores;
  runsDir: string;
  sentinelModel: ModelProvider;
  investigatorModel: ModelProvider;
  memory?: NightOpsLessonMemory;
  onCheckpoint?: (checkpoint: AgentWorkflowCheckpoint) => void | Promise<void>;
}

// Agent steps hand back a RunOutput envelope, not the model's structured answer directly.
function modelAnswer(output: JsonValue | ContentPart[] | undefined): unknown {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return undefined;
  const body = output.content;
  const content = typeof body === 'string' ? body : Array.isArray(body) ? body.map((part) => (
    part && typeof part === 'object' && !Array.isArray(part) && part.type === 'text' && typeof part.text === 'string' ? part.text : ''
  )).join('') : '';
  const trimmed = content.trim();
  let json = content;
  if (trimmed.length >= 6 && trimmed.startsWith('```') && trimmed.endsWith('```')) {
    json = trimmed.slice(3, -3);
    if (json.slice(0, 4).toLowerCase() === 'json') json = json.slice(4);
    json = json.trim();
  }
  try { return JSON.parse(json) as unknown; }
  catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function selectResumeCheckpoint(record: WorkflowRunRecord): AgentWorkflowCheckpoint {
  return record.run.checkpoints.findLast((entry) => entry.nextNodeIds.length > 0) ?? workflowRunCheckpoint(record, 'latest');
}

export class NightOpsTriageCoordinator {
  constructor(private readonly options: TriageOptions) {}

  async run(runId: string, input: TriageInput, workspaceRoot: string): Promise<IncidentRecord> {
    const { database, runsDir } = this.options;
    const safe = TriageInputSchema.parse({ ...input, target: redactSecrets(input.target),
      evidence: input.evidence.map((text) => redactSecrets(text)), sonarIssueKeys: input.sonarIssueKeys.map((key) => redactSecrets(key)) });
    const { created, incident } = database.upsertIncident(normalizeIncidentEvidence(safe), {
      runId, input: safe, workspaceRoot, workflowRunId: randomUUID(),
    });
    if (created) await this.execute(incident);
    else new RunLogWriter(runsDir, runId).writeEvent({ runId, incidentId: incident.incidentId,
      kind: 'incident.duplicate_prevented', timestamp: new Date().toISOString() });
    return database.getIncident(incident.incidentId) ?? incident;
  }

  async execute(incident: IncidentRecord, recovering = false): Promise<RecoveryEvent | undefined> {
    const { database, stores, runsDir, sentinelModel, investigatorModel } = this.options;
    const log = new RunLogWriter(runsDir, incident.runId, database.getShiftRun(incident.runId)?.mode);
    const started = performance.now();
    const detectedAtUtc = new Date().toISOString();
    const record = recovering ? await stores.workflowRunStore.get(incident.workflowRunId) : undefined;
    const checkpoint = record && record.status !== 'succeeded' ? selectResumeCheckpoint(record) : undefined;
    const previousCheckpoints = record && checkpoint ? workflowRunCheckpointsThrough(record, checkpoint) : [];
    const steps = record?.run.steps.filter((step) => checkpoint === undefined || step.superstep <= checkpoint.superstep) ?? [];
    const normalized = normalizeIncidentEvidence(incident.input);
    const sentinel = createSentinelAgent(sentinelModel.id, normalized, (key) => {
      const found = database.findIncidentByDedupeKey(key);
      return found?.incidentId === incident.incidentId ? undefined : found?.incidentId;
    });
    const { memory } = this.options;
    const mode = database.getShiftRun(incident.runId)?.mode;
    const investigator = createInvestigatorAgent(investigatorModel.id, incident.workspaceRoot, memory
      ? (query, limit) => memory.recallSimilarLessons(query, limit, mode) : undefined);
    const { workflow, tools } = buildTriageWorkflow(sentinel, investigator);
    const registry = new ToolRegistry({ validateInput: true });
    for (const entry of tools) registry.register(entry);
    const runtime = new OmegaRuntime({ tools: registry, autoTracing: false,
      providers: new ProviderRegistry().register(sentinelModel).register(investigatorModel) });
    for (const entry of [sentinel, investigator]) runtime.guardrailChecks.setAgentChecks(entry.spec.id, entry.guardrailChecks ?? []);
    const input = record?.input ?? { input: sanitizeForPrompt('triage-input', JSON.stringify({ ...incident.input, ...normalized })), sessionId: incident.incidentId };
    const checkpoints = [...previousCheckpoints];
    const persist = (run: AgentWorkflowRunOutput): Promise<WorkflowRunRecord> => stores.workflowRunStore.save({
      workflow, input, run: { ...run, id: incident.workflowRunId }, ...(record ? { createdAt: record.createdAt } : {}),
    });
    let toolFailed = false;
    const recalledIds = new Set<string>();
    const recallResults = z.array(z.object({ id: z.string() }));
    const runner = new AgentWorkflowRunner({ runtime, agents: [sentinel.spec, investigator.spec], durability: 'sync',
      journal: { store: stores.durableTaskJournalStore, runId: incident.workflowRunId },
      stepHooks: {
        agentRunOptions: ({ node }) => ({ strictToolAllowlist: true,
          journal: { store: stores.durableTaskJournalStore, runId: incident.workflowRunId, epochId: node.id },
          onToolResult: (result) => {
            if (node.id !== 'investigator') return;
            if (!result.ok) toolFailed = true;
            if (result.ok && result.name === MEMORY_RECALL_TOOL) {
              const hits = recallResults.safeParse(result.content);
              if (hits.success) for (const { id } of hits.data) recalledIds.add(id);
            }
          },
        }),
        afterNode: ({ node }, { output }) => {
          if (node.id === 'sentinel') return { output: { ...normalized, target: sanitizeForPrompt('target', incident.input.target) } };
          if (node.id === 'investigator') {
            const plan = assessInvestigation(normalized.incidentId, incident.input, modelAnswer(output), incident.workspaceRoot, toolFailed);
            return { output: memory ? { ...plan, similarMemoryIds: [...new Set(plan.similarMemoryIds)].filter((id) => recalledIds.has(id)) } : plan };
          }
        },
      },
      onEvent: (event) => {
        if (event.step) steps.push(event.step.error === undefined ? event.step : { ...event.step, error: redactSecrets(event.step.error) });
        if (event.kind === 'workflow.checkpointed' && event.checkpoint) log.writeEvent({
          runId: incident.runId, incidentId: incident.incidentId, kind: event.kind, timestamp: event.timestamp,
          workflowRunId: incident.workflowRunId, checkpointId: event.checkpoint.id, details: { next: [...event.checkpoint.nextNodeIds] },
        });
      },
      onCheckpoint: async (snapshot, context) => {
        checkpoints.push(snapshot);
        await persist({ id: context.workflowRunId, traceId: context.traceId, workflowId: context.workflowId,
          status: 'waiting', startedAt: record?.startedAt ?? detectedAtUtc, endedAt: snapshot.createdAt,
          supersteps: snapshot.superstep + 1, steps, checkpoints, output: null });
        this.mirrorCheckpoint(incident, snapshot, steps);
        await this.options.onCheckpoint?.(snapshot);
      },
    });
    if (record && checkpoint) this.mirrorCheckpoint(incident, checkpoint, steps);
    if (record?.status === 'succeeded' && incident.currentStage === 'DETECTED') database.updateIncidentStage(incident.incidentId, 'INVESTIGATING');
    const run = record?.status === 'succeeded' ? record.run : checkpoint
      ? await runner.resume(workflow, input, { checkpoint, previousSteps: steps.slice(), previousCheckpoints, runId: incident.workflowRunId })
      : await runner.run(workflow, input);
    if (record?.status !== 'succeeded') {
      // Keep the checkpoint copy of steps, with redacted error messages.
      await persist({ ...run, steps });
    }
    if (run.status !== 'succeeded') throw new Error(`Triage workflow ${run.status}; inspect the checkpoint and use shift:resume`);
    const plan = InvestigationPlanSchema.parse(run.output);
    const stage = plan.repairEligibility === 'ELIGIBLE' ? 'INVESTIGATED' : 'ESCALATED';
    const recovery: RecoveryEvent | undefined = recovering ? {
      runId: incident.runId, incidentId: incident.incidentId, detectedAtUtc, interruptedStage: incident.currentStage,
      resumedStage: stage, resumedFromCheckpointId: checkpoint?.id ?? record?.run.checkpoints.at(-1)?.id ?? null,
      duplicatesPrevented: steps.some((step) => step.nodeId === 'sentinel' && step.status === 'succeeded') &&
        (record?.run.steps.some((step) => step.nodeId === 'sentinel' && step.status === 'succeeded') ?? false) ? ['sentinel'] : [],
      recoveryDurationMs: Math.round(performance.now() - started),
    } : undefined;
    const logged = new Set(log.readEvents().flatMap((event) =>
      event.kind === 'agent.completed' && typeof event.details?.runtimeRunId === 'string' ? [event.details.runtimeRunId] : []));
    for (const { agent, checkpointId, runtimeRunId, status, startedAtUtc, endedAtUtc } of database.listAgentRuns(incident.incidentId)) {
      if (!logged.has(runtimeRunId)) log.writeEvent({ runId: incident.runId, incidentId: incident.incidentId, workflowRunId: incident.workflowRunId,
        checkpointId, kind: 'agent.completed', timestamp: new Date().toISOString(), agent, stage, action: 'run-agent', result: status,
        durationMs: Math.max(0, Date.parse(endedAtUtc) - Date.parse(startedAtUtc)), details: { runtimeRunId } });
    }
    database.transaction(() => {
      database.updateIncidentStage(incident.incidentId, stage, plan);
      if (recovery) database.recordRecoveryEvent(recovery);
    });
    if (recovery) log.writeRecovery(recovery);
    return recovery;
  }

  private mirrorCheckpoint(incident: IncidentRecord, snapshot: AgentWorkflowCheckpoint, steps: readonly AgentWorkflowStepResult[]): void {
    const { database } = this.options;
    const investigating = steps.some((step) => step.nodeId === 'sentinel' && step.status === 'succeeded');
    database.transaction(() => {
      database.saveIncidentCheckpoint({ incidentId: incident.incidentId, workflowRunId: incident.workflowRunId,
        checkpointId: snapshot.id, createdAtUtc: snapshot.createdAt, checkpoint: snapshot, attempt: 0,
        currentStage: investigating ? 'INVESTIGATING' : 'DETECTED', completedStages: investigating ? ['DETECTED'] : [] });
      if (investigating) database.updateIncidentStage(incident.incidentId, 'INVESTIGATING');
      for (const step of steps) {
        if ((step.nodeId !== 'sentinel' && step.nodeId !== 'investigator') || !step.runtimeRunId) continue;
        database.recordAgentRun({ incidentId: incident.incidentId, checkpointId: snapshot.id, runtimeRunId: step.runtimeRunId,
          agent: step.nodeId, status: step.status, startedAtUtc: step.startedAt, endedAtUtc: step.endedAt });
      }
    });
  }
}

export async function resumeInterruptedTriageRuns(options: TriageOptions): Promise<RecoveryEvent[]> {
  const coordinator = new NightOpsTriageCoordinator(options);
  const recovered: RecoveryEvent[] = [];
  for (const incident of options.database.listIncidents()) {
    if (incident.currentStage !== 'DETECTED' && incident.currentStage !== 'INVESTIGATING') continue;
    const event = await coordinator.execute(incident, true);
    if (event) recovered.push(event);
  }
  return recovered;
}
