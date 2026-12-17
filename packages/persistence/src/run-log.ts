import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  IncidentIdSchema, RecoveryEventSchema, RunEventRecordSchema, RunIdSchema, redactJsonRecord, redactLogValue,
  type LogValue, type RecoveryEvent, type RunEventRecord, type ShiftRun,
} from '@nightops/shared';

function ensureDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory() || realpathSync(path) !== path) throw new Error('Unsafe run evidence directory');
}

function append(path: string, value: LogValue): void {
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`);
  if (existsSync(path) && !lstatSync(path).isFile()) throw new Error('Unsafe run evidence file');
  const fd = openSync(path, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY |
    (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK), 0o600);
  try {
    // O_APPEND and a single write keep each record together across writers.
    if (writeSync(fd, bytes) !== bytes.length) throw new Error('Incomplete run log append');
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

export class RunLogWriter {
  readonly directory: string;
  private readonly mirror: string | undefined;

  constructor(runsDir: string, readonly runId: string, mode?: ShiftRun['mode']) {
    RunIdSchema.parse(runId);
    mkdirSync(runsDir, { recursive: true, mode: 0o700 });
    const root = realpathSync(runsDir);
    this.directory = join(root, runId);
    ensureDirectory(this.directory);
    if (mode === 'SHIFT' && !runId.startsWith('demo-')) this.mirror = join(root, 'night-shift.log');
  }

  writeEvent(event: RunEventRecord): void {
    const record = RunEventRecordSchema.parse(event);
    this.assertRun(record.runId);
    append(join(this.directory, 'events.jsonl'), redactJsonRecord(record));
    if (this.mirror && record.details?.mode !== 'DEMO') {
      const { runId, timestamp, kind, action, agent, stage, result, incidentId, checkpointId, durationMs, error } = record;
      append(this.mirror, redactJsonRecord({ timestamp, runId, kind, action, agent, stage, result, incidentId, checkpointId, durationMs, error }));
    }
  }

  readEvents(): RunEventRecord[] {
    const path = join(this.directory, 'events.jsonl');
    if (!existsSync(path)) return [];
    if (!lstatSync(path).isFile()) throw new Error('Unsafe run evidence file');
    return readFileSync(path, 'utf8').split(/\r?\n/).filter((line) => line.length > 0).map((line) => {
      const record = RunEventRecordSchema.parse(JSON.parse(line));
      this.assertRun(record.runId);
      return record;
    });
  }

  writeRecovery(event: RecoveryEvent): void {
    const record = RecoveryEventSchema.parse(event);
    this.assertRun(record.runId);
    append(join(this.directory, 'recovery.jsonl'), redactJsonRecord(record));
  }

  writeIncidentSnapshot(incidentId: string, payload: object): void {
    const name = `${IncidentIdSchema.parse(incidentId)}.json`;
    const directory = join(this.directory, 'incidents');
    ensureDirectory(directory);
    this.atomicWrite(join(directory, name), redactJsonRecord(payload));
  }

  writeSummary(summary: LogValue): void {
    this.atomicWrite(join(this.directory, 'summary.json'), redactLogValue(summary));
  }

  private assertRun(runId: string): void {
    if (runId !== this.runId) throw new Error('Run log identifier mismatch');
  }

  private atomicWrite(path: string, value: LogValue): void {
    const temp = join(dirname(path), `.evidence-${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temp, path);
    } finally { rmSync(temp, { force: true }); }
  }
}
