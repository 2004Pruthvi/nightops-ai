export const remediationColumns = {
  attempt: 'INTEGER', branch_name: 'TEXT', pr_number: 'INTEGER', pr_url: 'TEXT',
  repair_patch: 'TEXT', verification_verdict: 'TEXT',
} as const;

export const schema = `
  CREATE TABLE IF NOT EXISTS shift_runs (
    run_id TEXT PRIMARY KEY, payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS incidents (
    incident_id TEXT PRIMARY KEY,
    dedupe_key TEXT NOT NULL UNIQUE,
    run_id TEXT NOT NULL REFERENCES shift_runs(run_id),
    workflow_run_id TEXT NOT NULL UNIQUE,
    current_stage TEXT NOT NULL,
    payload TEXT NOT NULL,
    input TEXT NOT NULL,
    workspace_root TEXT NOT NULL,
    plan TEXT,
    ${Object.entries(remediationColumns).map(([name, type]) => `${name} ${type}`).join(', ')}
  );
  CREATE INDEX IF NOT EXISTS incidents_run ON incidents(run_id);
  CREATE INDEX IF NOT EXISTS incidents_stage ON incidents(current_stage);
  CREATE TABLE IF NOT EXISTS incident_checkpoints (
    checkpoint_id TEXT PRIMARY KEY,
    incident_id TEXT NOT NULL REFERENCES incidents(incident_id),
    created_at TEXT NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS incident_checkpoints_incident ON incident_checkpoints(incident_id);
  CREATE TABLE IF NOT EXISTS side_effect_journal (
    idempotency_key TEXT PRIMARY KEY,
    incident_id TEXT NOT NULL REFERENCES incidents(incident_id),
    status TEXT NOT NULL CHECK(status IN ('STARTED', 'SUCCEEDED', 'FAILED')),
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS side_effect_journal_pending ON side_effect_journal(incident_id) WHERE status = 'STARTED';
  CREATE TABLE IF NOT EXISTS incident_events (
    sequence INTEGER PRIMARY KEY,
    incident_id TEXT NOT NULL REFERENCES incidents(incident_id),
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS incident_events_incident ON incident_events(incident_id);
  CREATE TABLE IF NOT EXISTS recovery_events (
    sequence INTEGER PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES shift_runs(run_id),
    incident_id TEXT NOT NULL REFERENCES incidents(incident_id),
    payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS agent_runs (
    runtime_run_id TEXT PRIMARY KEY,
    incident_id TEXT NOT NULL REFERENCES incidents(incident_id),
    checkpoint_id TEXT NOT NULL REFERENCES incident_checkpoints(checkpoint_id),
    payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS evidence_passports (
    incident_id TEXT PRIMARY KEY REFERENCES incidents(incident_id),
    payload TEXT NOT NULL
  );
`;
