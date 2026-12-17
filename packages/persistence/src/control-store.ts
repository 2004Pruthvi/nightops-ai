import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { UtcTimestampSchema, redactSecrets } from '@nightops/shared';
import { z } from 'zod';

export const ControlSchema = z.strictObject({
  state: z.enum(['RUNNING', 'PAUSED', 'STOPPED']),
  updatedAtUtc: UtcTimestampSchema.nullable(),
  reason: z.string().nullable(),
});
export type ShiftControl = z.infer<typeof ControlSchema>;
export const defaultControlPath = (dbPath: string) => join(dirname(dbPath), 'control.json');

export function readShiftControl(path: string): ShiftControl {
  let contents: string;
  try { contents = readFileSync(path, 'utf8'); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { state: 'RUNNING', updatedAtUtc: null, reason: null };
    }
    throw error;
  }
  return ControlSchema.parse(JSON.parse(contents));
}

export function writeShiftControl(path: string, state: ShiftControl['state'], reason?: string): ShiftControl {
  const control = ControlSchema.parse({ state, updatedAtUtc: new Date().toISOString(), reason: reason ? redactSecrets(reason) : null });
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(control)}\n`, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
  return control;
}
