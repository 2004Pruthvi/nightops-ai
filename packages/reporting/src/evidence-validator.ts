import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { EvidencePassportSchema, IncidentIdSchema, RecoveryEventSchema, RunEventRecordSchema, ShiftSummarySchema, redactSecrets } from '@nightops/shared';

const count = z.int().nonnegative();
const countsSchema = z.strictObject({ pollCount: count, idlePollCount: count, activePollCount: count,
  incidentsTotal: count, repairsVerified: count, recoveryEvents: count, agentActions: count });
export const RunEvidenceValidationSchema = z.strictObject({ valid: z.boolean(), errors: z.array(z.string()),
  elapsedMs: count, elapsedHours: z.number().nonnegative(), counts: countsSchema });
export type RunEvidenceValidation = z.infer<typeof RunEvidenceValidationSchema>;
export interface RunEvidenceOptions { minHours?: number; allowDemo?: boolean; now?: Date; requireReport?: boolean }

const snapshotSchema = z.object({ incident: z.object({ incidentId: IncidentIdSchema, runId: z.string() }), passport: EvidencePassportSchema.nullable() });

function assertRedacted(text: string): void {
  if (redactSecrets(text) !== text) throw new Error('Unredacted credentials in run evidence');
}

function parse(text: string, label: string): unknown {
  let value: z.infer<ReturnType<typeof z.json>>;
  try { value = z.json().parse(JSON.parse(text)); }
  catch { throw new Error(`Malformed JSON in ${label}`); }
  const scan = (item: typeof value): void => {
    if (typeof item === 'string') assertRedacted(item);
    else if (Array.isArray(item)) for (const child of item) scan(child);
    else if (item !== null && typeof item === 'object') for (const [key, child] of Object.entries(item)) {
      assertRedacted(key);
      scan(child);
    }
  };
  scan(value);
  return value;
}

function readFiles(directory: string, prefix = ''): Map<string, string> {
  const files = new Map<string, string>();
  if (!lstatSync(directory).isDirectory()) throw new Error('Expected a regular run directory');
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const name = `${prefix}${entry.name}`;
    if (entry.isDirectory()) for (const [key, value] of readFiles(path, `${name}/`)) files.set(key, value);
    else {
      if (!entry.isFile()) throw new Error('Unexpected link or special file in run evidence');
      const text = readFileSync(path, 'utf8');
      assertRedacted(text);
      files.set(name, text);
    }
  }
  return files;
}

function parseLines<T>(text: string, label: string, schema: z.ZodType<T>): T[] {
  if (text === '') return [];
  return text.replace(/\r?\n$/, '').split(/\r?\n/).map((line, index) => {
    const location = `${label} line ${String(index + 1)}`;
    const value = schema.safeParse(parse(line, location));
    if (!value.success) throw new Error(`Invalid record in ${location}`);
    return value.data;
  });
}

export function validateRunEvidence(runDirectory: string, options: RunEvidenceOptions = {}): RunEvidenceValidation {
  const result: RunEvidenceValidation = { valid: false, errors: [], elapsedMs: 0, elapsedHours: 0,
    counts: { pollCount: 0, idlePollCount: 0, activePollCount: 0, incidentsTotal: 0, repairsVerified: 0, recoveryEvents: 0, agentActions: 0 } };
  try {
    const { minHours = 6, now = new Date() } = options;
    if (!Number.isFinite(minHours) || minHours < 0 || !Number.isFinite(now.getTime())) throw new Error('Invalid validation options');
    const files = readFiles(runDirectory);
    const require = (file: string) => {
      const contents = files.get(file);
      if (!contents?.trim()) throw new Error(`Missing or empty ${file}`);
      return contents;
    };
    const parsed = ShiftSummarySchema.safeParse(parse(require('summary.json'), 'summary.json'));
    if (!parsed.success) throw new Error('Invalid shift summary');
    const { runId, mode, status, startedAtUtc, endedAtUtc, lastPollAtUtc } = parsed.data;
    if ((mode === 'DEMO' || runId.startsWith('demo-')) && !options.allowDemo) throw new Error('DEMO run is not overnight evidence');
    if (status === 'COMPLETED' || options.requireReport) require('morning-report.md');
    const allEvents = parseLines(require('events.jsonl'), 'events.jsonl', RunEventRecordSchema);
    const events = allEvents.filter(({ kind }) => kind !== 'human.approval_updated');
    const recovery = parseLines(files.get('recovery.jsonl') ?? '', 'recovery.jsonl', RecoveryEventSchema);
    const start = Date.parse(startedAtUtc);
    const future = now.getTime() + 300_000;
    const checkTime = (value: string, label: string, previous = start) => {
      const time = Date.parse(value);
      if (time > future) throw new Error(`Future timestamp in ${label}`);
      if (time < previous) throw new Error(`Backwards timestamp in ${label}`);
      return time;
    };
    checkTime(startedAtUtc, 'summary.json');
    const end = endedAtUtc === null ? null : checkTime(endedAtUtc, 'summary.json');
    if (lastPollAtUtc !== null) checkTime(lastPollAtUtc, 'summary.json');
    for (const check of parsed.data.regressionChecks) checkTime(check.timestamp, 'summary.json regression check');
    let last = start;
    for (const entry of events) {
      if (entry.runId !== runId || entry.details?.mode === 'DEMO' && mode !== 'DEMO') throw new Error('Run or mode mismatch in events.jsonl');
      last = checkTime(entry.timestamp, 'events.jsonl', last);
    }
    for (const review of allEvents.filter(({ kind }) => kind === 'human.approval_updated')) {
      if (review.runId !== runId || review.details?.mode !== mode || review.incidentId === undefined) {
        throw new Error('Run or mode mismatch in local review events');
      }
      checkTime(review.timestamp, 'events.jsonl local review');
    }
    const first = events[0];
    if (first?.kind !== 'shift.started' || Date.parse(first.timestamp) !== start) throw new Error('Missing matching shift.started event');
    if (status !== 'RUNNING' && (end === null || events.at(-1)?.kind !== `shift.${status.toLowerCase()}` || end !== last)) {
      throw new Error('Missing matching shift closeout event');
    }
    let lastRecovery = start;
    for (const item of recovery) {
      if (item.runId !== runId) throw new Error('Run mismatch in recovery.jsonl');
      lastRecovery = checkTime(item.detectedAtUtc, 'recovery.jsonl', lastRecovery);
      if (end !== null && lastRecovery > end) throw new Error('Recovery timestamp after shift closeout');
    }
    result.elapsedMs = last - start;
    result.elapsedHours = result.elapsedMs / 3_600_000;
    const polls = events.filter(({ kind }) => ['IDLE_POLL', 'ACTIVE_POLL', 'POLL_ERROR'].includes(kind));
    const snapshots = new Set<string>();
    for (const [name, text] of files) {
      if (name.startsWith('incidents/') && name.endsWith('.json')) {
        const snapshot = snapshotSchema.safeParse(parse(text, 'incident snapshot'));
        if (!snapshot.success) throw new Error('Invalid incident snapshot');
        const { incident, passport } = snapshot.data;
        if (name !== `incidents/${incident.incidentId}.json` || incident.runId !== runId ||
          passport && (passport.runId !== runId || passport.incidentId !== incident.incidentId || passport.mode !== mode)) throw new Error('Incident snapshot identity mismatch');
        snapshots.add(incident.incidentId);
        if (passport?.outcomeStage === 'PR_READY') result.counts.repairsVerified++;
      } else if (name.endsWith('.json')) parse(text, 'run JSON');
    }
    Object.assign(result.counts, { pollCount: polls.length, idlePollCount: polls.filter(({ kind }) => kind === 'IDLE_POLL').length,
      activePollCount: polls.filter(({ kind }) => kind === 'ACTIVE_POLL').length, recoveryEvents: recovery.length,
      incidentsTotal: new Set([...snapshots, ...events.flatMap(({ incidentId }) => incidentId ? [incidentId] : []),
        ...parsed.data.incidents.map(({ incidentId }) => incidentId)]).size,
      agentActions: events.filter(({ agent }) => agent !== undefined).length });
    if (parsed.data.pollCount !== result.counts.pollCount || parsed.data.idlePollCount !== result.counts.idlePollCount ||
      parsed.data.activePollCount !== result.counts.activePollCount || (polls.at(-1)?.timestamp ?? null) !== lastPollAtUtc) {
      result.errors.push('Poll counts or last poll timestamp do not match the event log');
    }
    if (result.elapsedHours < minHours) result.errors.push(`Elapsed duration is below ${String(minHours)} hours`);
    if (mode === 'SHIFT' && minHours > 0 && polls.length === 0) result.errors.push('No scheduled polls recorded');
  } catch (error) {
    // Do not echo arbitrary OS paths, JSON payloads or credential values.
    result.errors.push(error instanceof Error && !('code' in error) ? redactSecrets(error.message) : 'Cannot read run evidence files');
  }
  result.valid = result.errors.length === 0;
  return RunEvidenceValidationSchema.parse(result);
}
