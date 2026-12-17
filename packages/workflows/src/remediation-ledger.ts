import { z } from 'zod';
import { RunLogWriter, type AgentRun, type IncidentRecord, type NightOpsDatabase, type RemediationFields } from '@nightops/persistence';
import { redactSecrets, type IncidentState } from '@nightops/shared';

export class RemediationLedger {
  private readonly log: RunLogWriter;
  constructor(private readonly db: NightOpsDatabase, runsDir: string, private readonly identity: IncidentRecord) {
    this.log = new RunLogWriter(runsDir, identity.runId);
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
  }

  updateFields(fields: RemediationFields): void { this.db.updateRemediationFields(this.identity.incidentId, fields); }

  async effect<T>(attempt: number, operation: string, schema: z.ZodType<T>, action: () => Promise<T>, replay = true): Promise<T> {
    const incidentId = this.identity.incidentId;
    const key = `${operation}:${incidentId}:a${String(attempt)}`;
    const earlier = this.db.getSideEffect(key);
    if (earlier?.status === 'SUCCEEDED') return schema.parse(earlier.outcome);
    if (earlier?.status === 'FAILED') throw new Error(`${operation} failed in this attempt`);
    const start = this.event('remediation.effect', { key, operation, status: 'STARTED' });
    this.db.recordSideEffectStart({ idempotencyKey: key, incidentId, operation, startedAtUtc: start.timestamp });
    this.record(start);
    let result: T;
    let payload: z.infer<ReturnType<typeof z.json>>;
    try {
      if (!replay && earlier) throw new Error(`${operation} was interrupted and cannot safely be replayed`);
      result = await action();
      payload = z.json().parse(JSON.parse(JSON.stringify(result)));
    } catch (error) {
      const reason = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 4_000);
      this.finish(key, operation, 'FAILED', { reason });
      throw new Error(reason);
    }
    this.finish(key, operation, 'SUCCEEDED', payload);
    return result;
  }

  private finish(key: string, operation: string, status: 'SUCCEEDED' | 'FAILED', outcome: z.infer<ReturnType<typeof z.json>>): void {
    const event = this.event('remediation.effect', { key, operation, status });
    this.db.recordSideEffectOutcome(key, { status, outcome, endedAtUtc: event.timestamp });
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
