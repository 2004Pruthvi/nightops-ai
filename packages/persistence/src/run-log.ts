import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import {
  RecoveryEventSchema, RunEventRecordSchema, RunIdSchema, redactLogValue,
  type LogValue, type RecoveryEvent, type RunEventRecord,
} from '@nightops/shared';

export class RunLogWriter {
  readonly directory: string;

  constructor(runsDir: string, readonly runId: string) {
    this.directory = join(runsDir, RunIdSchema.parse(runId));
    mkdirSync(this.directory, { recursive: true });
  }

  writeEvent(event: RunEventRecord): void {
    const { runId, timestamp, kind, incidentId, workflowRunId, checkpointId, details } = RunEventRecordSchema.parse(event);
    this.append('events.jsonl', { runId, timestamp, kind, ...(incidentId === undefined ? {} : { incidentId }),
      ...(workflowRunId === undefined ? {} : { workflowRunId }), ...(checkpointId === undefined ? {} : { checkpointId }),
      ...(details === undefined ? {} : { details }) });
  }

  writeRecovery(event: RecoveryEvent): void {
    const { reconciledEffects, ...rest } = RecoveryEventSchema.parse(event);
    this.append('recovery.jsonl', { ...rest, ...(reconciledEffects === undefined ? {} : { reconciledEffects }) });
  }

  private append(name: string, record: LogValue & { runId: string }): void {
    if (record.runId !== this.runId) throw new Error('Run log identifier mismatch');
    const bytes = Buffer.from(`${JSON.stringify(redactLogValue(record))}\n`);
    const fd = openSync(join(this.directory, name), 'a', 0o600);
    try {
      // O_APPEND and a single write keep each record together across writers.
      if (writeSync(fd, bytes) !== bytes.length) throw new Error('Incomplete run log append');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  writeSummary(summary: LogValue): void {
    const temp = join(this.directory, `.summary-${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, `${JSON.stringify(redactLogValue(summary), null, 2)}\n`, { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temp, join(this.directory, 'summary.json'));
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
