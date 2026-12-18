import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import { z } from 'zod';
import {
  IncidentCheckpointSchema, IncidentIdSchema, IncidentStateSchema, InvestigationPlanSchema, RecoveryEventSchema,
  RunIdSchema, SentinelIncidentSchema, ShiftRunSchema, SideEffectRecordSchema, TriageInputSchema, UtcTimestampSchema,
  canTransition, redactLogValue, type IncidentState, type InvestigationPlan, type RecoveryEvent,
  type ShiftRun, type SideEffectRecord, RepairPatchSchema, RepairBranchSchema, VerificationVerdictSchema,
  EvidencePassportSchema, RunEventRecordSchema, type EvidencePassport, type RunEventRecord,
} from '@nightops/shared';
import { remediationColumns, schema } from './schema.js';

const text = z.string();
const RemediationFieldsSchema = z.strictObject({
  attempt: z.int().min(1).max(3).optional(), branchName: RepairBranchSchema.optional(), prNumber: z.int().positive().optional(),
  prUrl: z.url().optional(), repairPatch: RepairPatchSchema.optional(), verificationVerdict: VerificationVerdictSchema.optional(),
});
export type RemediationFields = z.infer<typeof RemediationFieldsSchema>;
export const IncidentRecordSchema = SentinelIncidentSchema.extend({
  ...RemediationFieldsSchema.shape,
  runId: RunIdSchema,
  workflowRunId: text.min(1),
  currentStage: IncidentStateSchema,
  input: TriageInputSchema,
  workspaceRoot: text.min(1),
  plan: InvestigationPlanSchema.nullable(),
});
const StoredCheckpointSchema = IncidentCheckpointSchema.extend({
  checkpointId: text.min(1), incidentId: IncidentIdSchema, createdAtUtc: UtcTimestampSchema,
});
const AgentRunSchema = z.strictObject({
  runtimeRunId: text.min(1), incidentId: IncidentIdSchema, checkpointId: text.min(1),
  agent: z.enum(['sentinel', 'investigator', 'repair-engineer', 'quality-guardian']), status: z.enum(['succeeded', 'failed', 'waiting', 'skipped']),
  startedAtUtc: UtcTimestampSchema, endedAtUtc: UtcTimestampSchema,
});

export type IncidentRecord = z.infer<typeof IncidentRecordSchema>;
export type StoredCheckpoint = z.infer<typeof StoredCheckpointSchema>;
export type AgentRun = z.infer<typeof AgentRunSchema>;
type Row = Record<string, SQLOutputValue>;
const interruptionReason = 'Interrupted before completion; reconciled on restart';

function json(value: unknown): string {
  // The round trip drops omitted fields and rejects non-JSON payloads at the storage boundary.
  return JSON.stringify(redactLogValue(z.json().parse(JSON.parse(JSON.stringify(value)))));
}

function decode<T>(expected: z.ZodType<T>, value: SQLOutputValue | undefined): T {
  return expected.parse(JSON.parse(text.parse(value)));
}

function incidentFromRow(row: Row): IncidentRecord {
  return IncidentRecordSchema.parse({
    ...decode(SentinelIncidentSchema, row.payload),
    runId: row.run_id, workflowRunId: row.workflow_run_id, currentStage: row.current_stage,
    input: decode(TriageInputSchema, row.input), workspaceRoot: row.workspace_root,
    plan: row.plan === null ? null : decode(InvestigationPlanSchema, row.plan),
    ...(row.attempt == null ? {} : { attempt: row.attempt }),
    ...(row.branch_name == null ? {} : { branchName: row.branch_name }),
    ...(row.pr_number == null ? {} : { prNumber: row.pr_number }),
    ...(row.pr_url == null ? {} : { prUrl: row.pr_url }),
    ...(row.repair_patch == null ? {} : { repairPatch: decode(RepairPatchSchema, row.repair_patch) }),
    ...(row.verification_verdict == null ? {} : { verificationVerdict: decode(VerificationVerdictSchema, row.verification_verdict) }),
  });
}

export class NightOpsDatabase {
  private readonly db: DatabaseSync;

  constructor(dbPath: string, { readOnly = false, existingOnly = false, busyTimeoutMs = 5000 }:
    { readOnly?: boolean; existingOnly?: boolean; busyTimeoutMs?: number } = {}) {
    z.int().min(0).max(2_147_483_647).parse(busyTimeoutMs);
    if (!readOnly && !existingOnly && dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
    const location = existingOnly && !readOnly ? pathToFileURL(resolve(dbPath)) : dbPath;
    if (location instanceof URL) location.searchParams.set('mode', 'rw');
    this.db = new DatabaseSync(location, { readOnly });
    try {
      this.db.exec(`PRAGMA busy_timeout = ${String(busyTimeoutMs)}; PRAGMA foreign_keys = ON;`);
      if (!readOnly && !existingOnly) {
        this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
        this.transaction(() => {
          this.db.exec(schema);
          const columns = new Set(this.db.prepare('PRAGMA table_info(incidents)').all().map((row) => row.name));
          for (const [name, type] of Object.entries(remediationColumns)) {
            if (!columns.has(name)) this.db.exec(`ALTER TABLE incidents ADD COLUMN ${name} ${type}`);
          }
        });
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void { this.db.close(); }

  createShiftRun(run: ShiftRun): ShiftRun {
    this.db.prepare('INSERT INTO shift_runs (run_id, payload) VALUES (?, ?)').run(run.runId, json(ShiftRunSchema.parse(run)));
    return run;
  }

  updateShiftRun(runId: string, patch: Pick<ShiftRun, 'status' | 'endedAtUtc'>): ShiftRun {
    const existing = this.getShiftRun(runId);
    if (!existing) throw new Error('Shift run not found');
    const run = ShiftRunSchema.parse({ ...existing, ...patch });
    this.db.prepare('UPDATE shift_runs SET payload = ? WHERE run_id = ?').run(json(run), runId);
    return run;
  }

  getShiftRun(runId: string): ShiftRun | undefined {
    const row = this.db.prepare('SELECT payload FROM shift_runs WHERE run_id = ?').get(runId);
    return row && decode(ShiftRunSchema, row.payload);
  }

  getLatestShiftRun(): ShiftRun | undefined {
    const row = this.db.prepare('SELECT payload FROM shift_runs ORDER BY rowid DESC LIMIT 1').get();
    return row && decode(ShiftRunSchema, row.payload);
  }

  getLatestIncompleteShiftRun(): ShiftRun | undefined {
    const row = this.db.prepare(`SELECT payload FROM shift_runs WHERE json_extract(payload, '$.mode') = 'SHIFT'
      AND json_extract(payload, '$.status') IN ('RUNNING', 'INTERRUPTED') ORDER BY rowid DESC LIMIT 1`).get();
    return row && decode(ShiftRunSchema, row.payload);
  }

  listShiftRuns(): ShiftRun[] {
    return this.db.prepare('SELECT payload FROM shift_runs ORDER BY rowid').all().map((row) => decode(ShiftRunSchema, row.payload));
  }

  findIncidentByDedupeKey(dedupeKey: string): IncidentRecord | undefined {
    const row = this.db.prepare('SELECT * FROM incidents WHERE dedupe_key = ?').get(dedupeKey);
    return row && incidentFromRow(row);
  }

  upsertIncident(envelope: z.infer<typeof SentinelIncidentSchema>, context: Pick<IncidentRecord, 'runId' | 'workflowRunId' | 'input' | 'workspaceRoot'>): { created: boolean; incident: IncidentRecord } {
    const record = IncidentRecordSchema.parse({ ...envelope, ...context, currentStage: 'DETECTED', plan: null });
    const { changes } = this.db.prepare(`INSERT INTO incidents
      (incident_id, dedupe_key, run_id, workflow_run_id, current_stage, payload, input, workspace_root)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(dedupe_key) DO NOTHING`).run(
      record.incidentId, record.dedupeKey, record.runId, record.workflowRunId, record.currentStage,
      json(SentinelIncidentSchema.parse(envelope)), json(record.input), record.workspaceRoot,
    );
    const incident = this.findIncidentByDedupeKey(record.dedupeKey);
    if (!incident) throw new Error('Incident not stored');
    return { created: Number(changes) === 1, incident };
  }

  updateIncidentStage(incidentId: string, currentStage: IncidentState, plan?: InvestigationPlan): void {
    const existing = this.getIncident(incidentId);
    if (!existing || (existing.currentStage !== currentStage && !canTransition(existing.currentStage, currentStage))) {
      throw new Error('Invalid incident stage transition');
    }
    const result = this.db.prepare('UPDATE incidents SET current_stage = ?, plan = COALESCE(?, plan) WHERE incident_id = ? AND current_stage = ?')
      .run(currentStage, plan === undefined ? null : json(InvestigationPlanSchema.parse(plan)), incidentId, existing.currentStage);
    if (Number(result.changes) !== 1) throw new Error('Incident stage changed concurrently');
  }

  updateRemediationFields(incidentId: string, fields: RemediationFields): void {
    const safe = decode(RemediationFieldsSchema, json(RemediationFieldsSchema.parse(fields)));
    const result = this.db.prepare(`UPDATE incidents SET attempt = ?, branch_name = ?, pr_number = ?, pr_url = ?,
      repair_patch = ?, verification_verdict = ? WHERE incident_id = ?`).run(
      safe.attempt ?? null, safe.branchName ?? null, safe.prNumber ?? null, safe.prUrl ?? null,
      safe.repairPatch === undefined ? null : json(safe.repairPatch),
      safe.verificationVerdict === undefined ? null : json(safe.verificationVerdict), incidentId,
    );
    if (Number(result.changes) !== 1) throw new Error('Incident not found');
  }

  recordIncidentEvent(event: RunEventRecord & { incidentId: string }): void {
    this.db.prepare('INSERT INTO incident_events (incident_id, payload) VALUES (?, ?)')
      .run(event.incidentId, json(RunEventRecordSchema.parse(event)));
  }

  listIncidentEvents(incidentId: string): RunEventRecord[] {
    return this.db.prepare('SELECT payload FROM incident_events WHERE incident_id = ? ORDER BY sequence').all(incidentId)
      .map((row) => decode(RunEventRecordSchema, row.payload));
  }

  getIncident(incidentId: string): IncidentRecord | undefined {
    const row = this.db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(incidentId);
    return row && incidentFromRow(row);
  }

  listIncidents(runId?: string): IncidentRecord[] {
    const rows = runId === undefined ? this.db.prepare('SELECT * FROM incidents ORDER BY rowid').all()
      : this.db.prepare('SELECT * FROM incidents WHERE run_id = ? ORDER BY rowid').all(runId);
    return rows.map(incidentFromRow);
  }

  countIncidentsByStage(): Partial<Record<IncidentState, number>> {
    return Object.fromEntries(this.db.prepare('SELECT current_stage, COUNT(*) AS total FROM incidents GROUP BY current_stage').all()
      .map(({ current_stage, total }) => [IncidentStateSchema.parse(current_stage), z.int().nonnegative().parse(total)]));
  }

  saveIncidentCheckpoint(checkpoint: StoredCheckpoint): void {
    this.db.prepare(`INSERT INTO incident_checkpoints (checkpoint_id, incident_id, created_at, payload)
      VALUES (?, ?, ?, ?) ON CONFLICT(checkpoint_id) DO NOTHING`).run(checkpoint.checkpointId, checkpoint.incidentId,
      checkpoint.createdAtUtc, json(StoredCheckpointSchema.parse(checkpoint)));
  }

  listIncidentCheckpoints(incidentId: string): StoredCheckpoint[] {
    return this.db.prepare('SELECT payload FROM incident_checkpoints WHERE incident_id = ? ORDER BY rowid').all(incidentId)
      .map((row) => decode(StoredCheckpointSchema, row.payload));
  }

  upsertEvidencePassport(passport: EvidencePassport): EvidencePassport {
    const safe = decode(EvidencePassportSchema, json(EvidencePassportSchema.parse(passport)));
    const incident = this.getIncident(safe.incidentId);
    if (incident?.runId !== safe.runId || this.getShiftRun(safe.runId)?.mode !== safe.mode) {
      throw new Error('Evidence Passport does not match the incident shift');
    }
    this.db.prepare(`INSERT INTO evidence_passports (incident_id, payload) VALUES (?, ?)
      ON CONFLICT(incident_id) DO UPDATE SET payload = excluded.payload`).run(safe.incidentId, json(safe));
    return safe;
  }

  getEvidencePassport(incidentId: string): EvidencePassport | undefined {
    const row = this.db.prepare('SELECT payload FROM evidence_passports WHERE incident_id = ?').get(incidentId);
    return row && decode(EvidencePassportSchema, row.payload);
  }

  listEvidencePassports(runId?: string): EvidencePassport[] {
    const rows = runId === undefined ? this.db.prepare('SELECT payload FROM evidence_passports ORDER BY rowid').all()
      : this.db.prepare(`SELECT p.payload FROM evidence_passports p JOIN incidents i USING (incident_id)
          WHERE i.run_id = ? ORDER BY p.rowid`).all(runId);
    return rows.map((row) => decode(EvidencePassportSchema, row.payload));
  }

  getLatestIncidentCheckpoint(incidentId: string): StoredCheckpoint | undefined {
    const row = this.db.prepare('SELECT payload FROM incident_checkpoints WHERE incident_id = ? ORDER BY rowid DESC LIMIT 1').get(incidentId);
    return row && decode(StoredCheckpointSchema, row.payload);
  }

  recordSideEffectStart(start: Pick<SideEffectRecord, 'idempotencyKey' | 'incidentId' | 'operation' | 'startedAtUtc'>,
    retryInterrupted = false): SideEffectRecord {
    return this.transaction(() => {
      const existing = this.getSideEffect(start.idempotencyKey);
      if (existing) {
        if (existing.incidentId !== start.incidentId || existing.operation !== start.operation) throw new Error('Side effect key conflict');
        if (!retryInterrupted || existing.status !== 'FAILED' ||
            !z.object({ reason: z.literal(interruptionReason) }).safeParse(existing.outcome).success) return existing;
        const restarted = SideEffectRecordSchema.parse({ ...start, status: 'STARTED', endedAtUtc: null, outcome: null });
        this.writeSideEffect(restarted);
        return restarted;
      }
      const record = SideEffectRecordSchema.parse({ ...start, status: 'STARTED', endedAtUtc: null, outcome: null });
      this.db.prepare('INSERT INTO side_effect_journal (idempotency_key, incident_id, status, payload) VALUES (?, ?, ?, ?)')
        .run(record.idempotencyKey, record.incidentId, record.status, json(record));
      return decode(SideEffectRecordSchema, json(record));
    });
  }

  recordSideEffectOutcome(idempotencyKey: string, outcome: Pick<SideEffectRecord, 'outcome'> & {
    status: Exclude<SideEffectRecord['status'], 'STARTED'>; endedAtUtc: string;
  }): SideEffectRecord {
    return this.transaction(() => {
      const existing = this.getSideEffect(idempotencyKey);
      if (existing?.status !== 'STARTED') throw new Error('Side effect is not pending');
      return this.writeSideEffect(SideEffectRecordSchema.parse({ ...existing, ...outcome }));
    });
  }

  /** Called only after the caller has made retry safe (e.g. restored a dirty checkout). */
  recordSideEffectInterruption(idempotencyKeys: readonly string[], endedAtUtc: string, discardedTirionKey?: string): void {
    this.transaction(() => {
      for (const key of new Set([...idempotencyKeys, ...(discardedTirionKey ? [discardedTirionKey] : [])])) {
        const existing = this.getSideEffect(key);
        if (existing && (existing.status === 'STARTED' ||
            (key === discardedTirionKey && existing.operation === 'tirion_repair' && existing.status === 'SUCCEEDED'))) {
          this.writeSideEffect(SideEffectRecordSchema.parse({ ...existing, status: 'FAILED', endedAtUtc,
            outcome: { reason: interruptionReason } }));
        }
      }
    });
  }

  private writeSideEffect(record: SideEffectRecord): SideEffectRecord {
    const payload = json(record);
    this.db.prepare('UPDATE side_effect_journal SET status = ?, payload = ? WHERE idempotency_key = ?')
      .run(record.status, payload, record.idempotencyKey);
    return decode(SideEffectRecordSchema, payload);
  }

  getSideEffect(idempotencyKey: string): SideEffectRecord | undefined {
    const row = this.db.prepare('SELECT payload FROM side_effect_journal WHERE idempotency_key = ?').get(idempotencyKey);
    return row && decode(SideEffectRecordSchema, row.payload);
  }

  listSideEffects(): SideEffectRecord[] {
    return this.db.prepare('SELECT payload FROM side_effect_journal ORDER BY rowid').all()
      .map((row) => decode(SideEffectRecordSchema, row.payload));
  }

  listPendingSideEffects(incidentId?: string): SideEffectRecord[] {
    const rows = incidentId === undefined ? this.db.prepare("SELECT payload FROM side_effect_journal WHERE status = 'STARTED' ORDER BY rowid").all()
      : this.db.prepare("SELECT payload FROM side_effect_journal WHERE status = 'STARTED' AND incident_id = ? ORDER BY rowid").all(incidentId);
    return rows.map((row) => decode(SideEffectRecordSchema, row.payload));
  }

  recordRecoveryEvent(event: RecoveryEvent): void {
    this.db.prepare('INSERT INTO recovery_events (run_id, incident_id, payload) VALUES (?, ?, ?)')
      .run(event.runId, event.incidentId, json(RecoveryEventSchema.parse(event)));
  }

  listRecoveryEvents(runId?: string): RecoveryEvent[] {
    const rows = runId === undefined ? this.db.prepare('SELECT payload FROM recovery_events ORDER BY sequence').all()
      : this.db.prepare('SELECT payload FROM recovery_events WHERE run_id = ? ORDER BY sequence').all(runId);
    return rows.map((row) => decode(RecoveryEventSchema, row.payload));
  }

  listAllRecoveryEvents(runId?: string): RecoveryEvent[] { return this.listRecoveryEvents(runId); }

  recordAgentRun(run: AgentRun): void {
    this.db.prepare(`INSERT INTO agent_runs (runtime_run_id, incident_id, checkpoint_id, payload)
      VALUES (?, ?, ?, ?) ON CONFLICT(runtime_run_id) DO NOTHING`)
      .run(run.runtimeRunId, run.incidentId, run.checkpointId, json(AgentRunSchema.parse(run)));
  }

  listAgentRuns(incidentId?: string): AgentRun[] {
    const rows = incidentId === undefined ? this.db.prepare('SELECT payload FROM agent_runs ORDER BY rowid').all()
      : this.db.prepare('SELECT payload FROM agent_runs WHERE incident_id = ? ORDER BY rowid').all(incidentId);
    return rows.map((row) => decode(AgentRunSchema, row.payload));
  }

  getCounts(): { shifts: number; incidents: number; checkpoints: number; recoveryEvents: number } {
    const row = this.db.prepare(`SELECT (SELECT COUNT(*) FROM shift_runs) AS shifts,
      (SELECT COUNT(*) FROM incidents) AS incidents, (SELECT COUNT(*) FROM incident_checkpoints) AS checkpoints,
      (SELECT COUNT(*) FROM recovery_events) AS recoveryEvents`).get();
    const count = z.int().nonnegative();
    return z.object({ shifts: count, incidents: count, checkpoints: count, recoveryEvents: count }).parse(row);
  }

  transaction<T>(write: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
