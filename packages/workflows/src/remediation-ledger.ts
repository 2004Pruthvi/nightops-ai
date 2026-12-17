import { z } from 'zod';
import { RunLogWriter, type AgentRun, type IncidentRecord, type NightOpsDatabase, type RemediationFields } from '@nightops/persistence';
import { removeWorktree, type RepairWorktree } from '@nightops/integrations';
import { redactSecrets, type IncidentState, type LogValue } from '@nightops/shared';

export const worktreeSchema = z.strictObject({ worktreePath: z.string(), branchName: z.string(), baseCommitSha: z.string() });
export function effectKey(incidentId: string, attempt: number, operation: string): string {
  return `${operation}:${incidentId}:a${String(attempt)}`;
}

export function remediationFields(record: IncidentRecord): RemediationFields {
  const { attempt, branchName, prNumber, prUrl, repairPatch, verificationVerdict } = record;
  return { attempt, branchName, prNumber, prUrl, repairPatch, verificationVerdict };
}

const restartable = new Set(['sandbox_baseline', 'tirion_repair', 'git_commit_patch', 'sandbox_verification']);

export class RemediationLedger {
  private readonly log: RunLogWriter;
  constructor(private readonly db: NightOpsDatabase, runsDir: string, private readonly identity: IncidentRecord) {
    this.log = new RunLogWriter(runsDir, identity.runId, db.getShiftRun(identity.runId)?.mode);
  }

  current(): IncidentRecord {
    const record = this.db.getIncident(this.identity.incidentId);
    if (!record) throw new Error('Incident disappeared');
    return record;
  }

  stage(from: IncidentRecord, to: IncidentState, fields: RemediationFields): void {
    const attempt = fields.attempt ?? 0;
    const checkpointId = `remediation:${from.incidentId}:a${String(attempt)}:${to}`;
    const event = this.event('remediation.transition', { from: from.currentStage, to, attempt }, checkpointId);
    this.db.transaction(() => {
      const current = this.current();
      if (current.currentStage !== from.currentStage || current.attempt !== from.attempt) throw new Error('Concurrent remediation transition');
      const previous = this.db.getLatestIncidentCheckpoint(from.incidentId);
      this.db.updateIncidentStage(from.incidentId, to);
      this.db.updateRemediationFields(from.incidentId, fields);
      this.db.saveIncidentCheckpoint({ incidentId: event.incidentId, workflowRunId: event.workflowRunId,
        checkpointId, createdAtUtc: event.timestamp,
        checkpoint: { from: from.currentStage, to }, currentStage: to,
        completedStages: [...new Set([...(previous?.completedStages ?? []), from.currentStage])], attempt });
      this.db.recordIncidentEvent(event);
    });
    this.log.writeEvent(event);
  }

  recordAgent({ runtimeRunId, startedAtUtc, endedAtUtc }: Pick<AgentRun, 'runtimeRunId' | 'startedAtUtc' | 'endedAtUtc'>,
    agent: AgentRun['agent'], status: AgentRun['status']): void {
    const { incidentId } = this.identity;
    const checkpoint = this.db.getLatestIncidentCheckpoint(incidentId);
    if (!checkpoint) throw new Error('Cannot record an agent run without an incident checkpoint');
    this.db.recordAgentRun({ runtimeRunId, startedAtUtc, endedAtUtc, incidentId, checkpointId: checkpoint.checkpointId, agent, status });
    this.log.writeEvent({ ...this.event('agent.completed', { runtimeRunId }, checkpoint.checkpointId), agent,
      stage: checkpoint.currentStage, action: 'run-agent', result: status, durationMs: Math.max(0, Date.parse(endedAtUtc) - Date.parse(startedAtUtc)) });
  }

  updateFields(fields: RemediationFields): void { this.db.updateRemediationFields(this.identity.incidentId, fields); }

  async effect<T>(attempt: number, operation: string, schema: z.ZodType<T>, action: () => Promise<T>, replay = true): Promise<T> {
    const incidentId = this.identity.incidentId;
    const key = effectKey(incidentId, attempt, operation);
    const earlier = this.db.getSideEffect(key);
    const start = this.event('remediation.effect', { key, operation, status: 'STARTED' });
    const receipt = this.db.recordSideEffectStart({ idempotencyKey: key, incidentId, operation, startedAtUtc: start.timestamp }, restartable.has(operation));
    if (receipt.status === 'SUCCEEDED') return schema.parse(receipt.outcome);
    if (receipt.status === 'FAILED') throw new Error(`${operation} failed in this attempt`);
    this.record(start);
    let result: T;
    let payload: z.infer<ReturnType<typeof z.json>>;
    try {
      if (!replay && earlier?.status === 'STARTED') throw new Error(`${operation} was interrupted and cannot safely be replayed`);
      result = await action();
      payload = z.json().parse(JSON.parse(JSON.stringify(schema.parse(result))));
    } catch (error) {
      const reason = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 4_000);
      this.finish(key, operation, 'FAILED', { reason });
      throw new Error(reason);
    }
    this.finish(key, operation, 'SUCCEEDED', payload);
    return result;
  }

  adopt(attempt: number, operation: string, outcome: LogValue): boolean {
    const incidentId = this.identity.incidentId;
    const key = effectKey(incidentId, attempt, operation);
    const record = this.db.recordSideEffectStart({ idempotencyKey: key, incidentId, operation, startedAtUtc: new Date().toISOString() });
    if (record.status === 'SUCCEEDED') return false;
    if (record.status !== 'STARTED') throw new Error(`Cannot adopt failed ${operation}`);
    this.finish(key, operation, 'SUCCEEDED', outcome);
    return true;
  }

  interrupt(attempt: number, operations: readonly string[], discardTirion = false): string[] {
    const { incidentId } = this.identity;
    const keys = operations.map((operation) => effectKey(incidentId, attempt, operation));
    const discarded = discardTirion ? effectKey(incidentId, attempt, 'tirion_repair') : undefined;
    const timestamp = new Date().toISOString();
    this.db.recordSideEffectInterruption(keys, timestamp, discarded);
    for (const key of new Set([...keys, ...(discarded ? [discarded] : [])])) {
      this.record(this.event('remediation.effect', { key, status: 'FAILED' }));
    }
    return keys;
  }

  async cleanup(attempt: number, tree: RepairWorktree): Promise<void> {
    try {
      await this.effect(attempt, 'git_remove_worktree', z.null(), async () => {
        await removeWorktree(this.identity.workspaceRoot, tree);
        return null;
      });
    } catch { /* The journal records cleanup failure without overwriting the repair verdict. */ }
  }

  private finish(key: string, operation: string, status: 'SUCCEEDED' | 'FAILED', outcome: LogValue): void {
    const event = this.event('remediation.effect', { key, operation, status });
    this.db.recordSideEffectOutcome(key, { status, outcome: z.json().parse(outcome), endedAtUtc: event.timestamp });
    this.record(event);
  }

  private record(event: ReturnType<RemediationLedger['event']>): void {
    this.db.recordIncidentEvent(event);
    this.log.writeEvent(event);
  }

  private event(kind: string, details: Record<string, string | number>, checkpointId?: string) {
    const { incidentId, runId, workflowRunId } = this.identity;
    return { runId, incidentId, workflowRunId, timestamp: new Date().toISOString(), kind, details,
      ...(checkpointId ? { checkpointId } : {}) };
  }
}
