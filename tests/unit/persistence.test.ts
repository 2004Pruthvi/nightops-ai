import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeIncidentEvidence } from '@nightops/agents';
import { NightOpsDatabase, RunLogWriter } from '@nightops/persistence';
import { RunEventRecordSchema, RecoveryEventSchema, createRunId, type RecoveryEvent } from '@nightops/shared';
import { expect, it, vi } from 'vitest';
import { failure } from '../recovery/triage-fixture.js';

const timestamp = failure.detectedAtUtc;

it('fingerprints a Sonar incident independently of issue-key order, including collation ties', () => {
  const keys = ['rule-Z', 'rule-é', 'rule-e\u0301'];
  const input = { ...failure, failureCategory: 'SONAR_ISSUE', sonarIssueKeys: keys } as const;
  const { dedupeKey, incidentId } = normalizeIncidentEvidence(input);
  expect(normalizeIncidentEvidence({ ...input, sonarIssueKeys: [...keys].reverse() })).toMatchObject({ dedupeKey, incidentId });
  expect(keys).toEqual(['rule-Z', 'rule-é', 'rule-e\u0301']);
});

it('deduplicates incidents, validates transitions and preserves checkpoints and journal state across a WAL reopen', () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-db-'));
  const path = join(root, 'nightops.sqlite');
  const runId = createRunId();
  const envelope = normalizeIncidentEvidence(failure);
  const { incidentId, dedupeKey } = envelope;
  const workflowRunId = 'triage-run';
  const checkpoint = { checkpointId: 'cp-1', incidentId, workflowRunId, createdAtUtc: timestamp,
    checkpoint: { nextNodeIds: ['investigator'] }, currentStage: 'INVESTIGATING', completedStages: ['DETECTED'], attempt: 0 } as const;
  try {
    const database = new NightOpsDatabase(path);
    try {
      const reader = new DatabaseSync(path, { readOnly: true });
      try {
        expect(reader.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
        expect(reader.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map((row) => row.name)).toEqual([
          'agent_runs', 'evidence_passports', 'incident_checkpoints', 'incident_events', 'incidents', 'recovery_events', 'shift_runs', 'side_effect_journal',
        ]);
        expect(() => database.upsertIncident(envelope, { runId, workflowRunId, input: failure, workspaceRoot: root })).toThrow(/foreign key/i);
        database.createShiftRun({ runId, mode: 'SHIFT', status: 'RUNNING', startedAtUtc: timestamp, endedAtUtc: null });
        const context = { runId, workflowRunId, input: failure, workspaceRoot: root };
        expect(database.upsertIncident(envelope, context).created).toBe(true);
        const repeatedFailure = { ...failure, detectedAtUtc: '2026-01-02T00:00:00.000Z' };
        const duplicate = normalizeIncidentEvidence(repeatedFailure);
        expect(duplicate.dedupeKey).toBe(dedupeKey);
        expect(database.upsertIncident(duplicate, { ...context, input: repeatedFailure, workflowRunId: 'another-run' })).toMatchObject({
          created: false, incident: { incidentId, workflowRunId },
        });
        expect(database.listIncidents()).toHaveLength(1);
        expect(database.findIncidentByDedupeKey(dedupeKey)?.incidentId).toBe(incidentId);
        expect(() => { database.updateIncidentStage(incidentId, 'INVESTIGATED'); }).toThrow('Invalid incident stage transition');
        database.updateIncidentStage(incidentId, 'INVESTIGATING');
        database.saveIncidentCheckpoint({ ...checkpoint, completedStages: [...checkpoint.completedStages] });
        expect(database.getLatestIncidentCheckpoint(incidentId)).toEqual(checkpoint);
        const start = { idempotencyKey: 'report:a1', incidentId, operation: 'report', startedAtUtc: timestamp };
        const pending = database.recordSideEffectStart(start);
        expect(pending.status).toBe('STARTED');
        expect(database.recordSideEffectStart(start)).toEqual(pending);
        expect(database.listPendingSideEffects()).toEqual([pending]);
        expect(database.listPendingSideEffects(incidentId)).toEqual([pending]);
        expect(database.listPendingSideEffects('INC-20260101-other')).toEqual([]);
        expect(() => database.recordSideEffectStart({ ...start, operation: 'different' })).toThrow('Side effect key conflict');
        expect(() => database.recordSideEffectStart({ ...start, incidentId: 'INC-20260101-a' })).toThrow('Side effect key conflict');
        expect(database.recordSideEffectOutcome(start.idempotencyKey, { status: 'SUCCEEDED', endedAtUtc: timestamp,
          outcome: { resource: 'example', token: 'synthetic' } })).toMatchObject({ status: 'SUCCEEDED', outcome: { resource: 'example', token: '[REDACTED]' } });
        expect(database.listPendingSideEffects()).toEqual([]);
        expect(() => database.recordSideEffectOutcome(start.idempotencyKey, { status: 'FAILED', endedAtUtc: timestamp, outcome: null }))
          .toThrow('Side effect is not pending');
      } finally { reader.close(); }
    } finally { database.close(); }

    const reopened = new NightOpsDatabase(path);
    try {
      expect(reopened.getLatestShiftRun()?.runId).toBe(runId);
      expect(reopened.getCounts()).toEqual({ shifts: 1, incidents: 1, checkpoints: 1, recoveryEvents: 0 });
      expect(reopened.getIncident(incidentId)?.currentStage).toBe('INVESTIGATING');
      expect(reopened.getLatestIncidentCheckpoint(incidentId)).toEqual(checkpoint);
      expect(reopened.getSideEffect('report:a1')?.status).toBe('SUCCEEDED');
    } finally { reopened.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('appends redacted JSONL records and replaces summaries without leaving temporary files', () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-log-'));
  const configured = 'synthetic"custom\nvalue';
  const prefixed = 'ghp_synthetic_fixture';
  vi.stubEnv('GITHUB_TOKEN', configured);
  try {
    const runId = createRunId();
    const log = new RunLogWriter(root, runId);
    const incidentId = normalizeIncidentEvidence(failure).incidentId;
    const record = { runId, incidentId, timestamp, kind: 'workflow.checkpointed', details: { text: `${prefixed}\n${configured}`, password: 'fixture' } };
    log.writeEvent(record);
    log.writeEvent({ ...record, kind: 'workflow.finished', details: {} });
    const recovery: RecoveryEvent = { runId, incidentId, detectedAtUtc: timestamp, interruptedStage: 'INVESTIGATING',
      resumedStage: 'INVESTIGATED', resumedFromCheckpointId: 'cp-1', duplicatesPrevented: [prefixed, configured], recoveryDurationMs: 3 };
    log.writeRecovery(recovery);
    log.writeSummary({ runId, replaced: true });
    log.writeSummary({ runId, evidence: [prefixed, configured] });

    const read = (file: string) => readFileSync(join(log.directory, file), 'utf8');
    const events = read('events.jsonl').trimEnd().split('\n').map((line) => RunEventRecordSchema.parse(JSON.parse(line)));
    expect(events.map((event) => event.kind)).toEqual(['workflow.checkpointed', 'workflow.finished']);
    expect(events[0]?.details).toEqual({ text: '[REDACTED]\n[REDACTED]', password: '[REDACTED]' });
    expect(RecoveryEventSchema.parse(JSON.parse(read('recovery.jsonl'))).duplicatesPrevented).toEqual(['[REDACTED]', '[REDACTED]']);
    expect(JSON.parse(read('summary.json'))).toEqual({ runId, evidence: ['[REDACTED]', '[REDACTED]'] });
    expect(readdirSync(log.directory).sort()).toEqual(['events.jsonl', 'recovery.jsonl', 'summary.json']);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
