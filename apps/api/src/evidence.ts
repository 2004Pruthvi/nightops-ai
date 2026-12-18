import { validateRunEvidence } from '@nightops/reporting';
import type { ShiftRun } from '@nightops/shared';
import { existingArtifact } from './read-artifacts.js';

export type ValidationPhase = 'IN_PROGRESS_BELOW_MIN' | 'MIN_HOURS_REACHED' | 'VALIDATED' | 'INVALID';
const sixHoursMs = 6 * 3_600_000;

export function elapsed(shift: Pick<ShiftRun, 'startedAtUtc' | 'endedAtUtc'>): number {
  return Math.max(0, (shift.endedAtUtc === null ? Date.now() : Date.parse(shift.endedAtUtc)) - Date.parse(shift.startedAtUtc));
}

export function evidenceValidation(runsDir: string, shift: ShiftRun) {
  const directory = existingArtifact(runsDir, shift.runId, true);
  const running = shift.status === 'RUNNING';
  const belowMinimum = shift.mode === 'SHIFT' && running && elapsed(shift) < sixHoursMs;
  const validation = directory ? validateRunEvidence(directory, shift.mode === 'DEMO' ? { allowDemo: true, minHours: 0 } : { minHours: 6 }) : null;
  const errors = validation?.errors ?? ['Run evidence directory not available'];
  let validationPhase: ValidationPhase = 'INVALID';
  if (validation?.valid) validationPhase = running && shift.mode === 'SHIFT' ? 'MIN_HOURS_REACHED' : 'VALIDATED';
  else if (belowMinimum && (!directory || errors.every((error) =>
    ['Elapsed duration is below 6 hours', 'No scheduled polls recorded'].includes(error)))) validationPhase = 'IN_PROGRESS_BELOW_MIN';
  return { valid: validation?.valid ?? false, errors: validationPhase === 'IN_PROGRESS_BELOW_MIN' ? [] : errors,
    elapsedMs: validation?.elapsedMs ?? 0, elapsedHours: validation?.elapsedHours ?? 0, counts: validation?.counts ?? null,
    actualElapsedMs: validation?.elapsedMs ?? 0, meetsMinimumSixHours: (validation?.elapsedMs ?? 0) >= sixHoursMs,
    mode: shift.mode, validationPhase };
}
