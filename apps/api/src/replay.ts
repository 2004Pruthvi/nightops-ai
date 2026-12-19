import { IncidentRecordSchema } from '@nightops/persistence';
import { EvidencePassportSchema, IncidentIdSchema, MorningReportSchema, RecoveryEventSchema, RunEventRecordSchema, RunIdSchema,
  ShiftSummarySchema, redactJsonRecord, type ShiftRun } from '@nightops/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { elapsed, evidenceValidation } from './evidence.js';
import { notFound } from './http-replies.js';
import { isPoll, pollTelemetry } from './poll-telemetry.js';
import { artifactNames, existingArtifact, readArtifact, readRecords } from './read-artifacts.js';
import { enrichMorningReport } from './reports.js';

const snapshotSchema = z.object({ incident: IncidentRecordSchema, passport: EvidencePassportSchema.nullable() });
const params = z.strictObject({ runId: RunIdSchema });

function readRun(runsDir: string, runId: string) {
  if (!RunIdSchema.safeParse(runId).success) return undefined;
  const directory = existingArtifact(runsDir, runId, true);
  if (!directory) return undefined;
  const parsed = readArtifact(directory, 'summary.json', ShiftSummarySchema);
  const summary = parsed?.runId === runId ? parsed : null;
  const records = (readRecords(directory, 'events.jsonl', RunEventRecordSchema) ?? []).filter((event) => event.runId === runId);
  const started = records.find(({ kind }) => kind === 'shift.started');
  if (!summary && !started) return undefined;
  const mode = summary?.mode ?? (started?.details?.mode === 'DEMO' || runId.startsWith('demo-') ? 'DEMO' : 'SHIFT');
  const startedAtUtc = summary?.startedAtUtc ?? started?.timestamp;
  if (!startedAtUtc) return undefined;
  const events = records.filter(({ details }) => mode === 'DEMO' || details?.mode !== 'DEMO');
  const closeout = events.findLast(({ kind }) => ['shift.started', 'shift.completed', 'shift.interrupted'].includes(kind));
  const status = closeout?.kind === 'shift.completed' ? 'COMPLETED' : closeout?.kind === 'shift.interrupted' ? 'INTERRUPTED' : 'RUNNING';
  const shift: ShiftRun = { runId, mode, startedAtUtc, status: summary?.status ?? status,
    endedAtUtc: summary ? summary.endedAtUtc : status === 'RUNNING' ? null : closeout?.timestamp ?? null };
  const recoveries = (readRecords(directory, 'recovery.jsonl', RecoveryEventSchema) ?? [])
    .filter((entry) => entry.runId === runId && (entry.mode === undefined || entry.mode === mode));
  return { directory, summary, shift, events, recoveries };
}

function readSnapshots(directory: string, shift: ShiftRun) {
  const snapshots = existingArtifact(directory, 'incidents', true);
  if (!snapshots) return [];
  return artifactNames(snapshots, false).flatMap((name) => {
    const id = name.endsWith('.json') ? name.slice(0, -5) : '';
    if (!IncidentIdSchema.safeParse(id).success) return [];
    const snapshot = readArtifact(snapshots, name, snapshotSchema);
    if (snapshot?.incident.incidentId !== id || snapshot.incident.runId !== shift.runId) return [];
    const { incident, passport } = snapshot;
    return [{ incident, passport: passport?.incidentId === id && passport.runId === shift.runId && passport.mode === shift.mode ? passport : null }];
  });
}

function replayRun(runsDir: string, runId: string) {
  const run = readRun(runsDir, runId);
  if (!run) return undefined;
  const { directory, summary, events, recoveries, shift } = run;
  const snapshots = readSnapshots(directory, shift);
  const report = readArtifact(directory, 'morning-report.json', MorningReportSchema);
  const incidents = snapshots.map(({ incident }) => incident);
  return { summary, events, recoveries, incidents,
    passports: snapshots.flatMap(({ passport }) => passport ? [passport] : []),
    report: report?.runId === runId && report.mode === shift.mode ? enrichMorningReport(report, { runsDir, events,
      repositories: incidents.map(({ repository }) => repository), ...(summary ? { summary } : {}) }) : null,
    evidenceValidation: evidenceValidation(runsDir, shift) };
}

export type ReplayRunBundle = NonNullable<ReturnType<typeof replayRun>>;
export interface ReplayRun extends ShiftRun { elapsedMs: number; pollCount: number; incidentsTotal: number; repairsVerified: number; recoveryEvents: number }

function replayRuns(runsDir: string): ReplayRun[] {
  return artifactNames(runsDir, true).flatMap((runId) => {
    const run = readRun(runsDir, runId);
    if (!run) return [];
    const { summary, directory, events, recoveries, shift } = run;
    const snapshots = readSnapshots(directory, shift);
    const incidentIds = new Set([...snapshots.map(({ incident }) => incident.incidentId), ...(summary?.incidents ?? []).map(({ incidentId }) => incidentId),
      ...events.flatMap(({ incidentId }) => incidentId ? [incidentId] : [])]);
    const lastAt = events.findLast((event) => event.kind !== 'human.approval_updated')?.timestamp ?? shift.startedAtUtc;
    return [{ ...shift, elapsedMs: elapsed({ ...shift, endedAtUtc: shift.endedAtUtc ?? lastAt }),
      pollCount: summary ? pollTelemetry(events, summary).pollsCompleted : events.filter(isPoll).length,
      incidentsTotal: Math.max(incidentIds.size, summary?.counts.incidentsTotal ?? 0),
      repairsVerified: Math.max(snapshots.filter(({ passport }) => passport?.outcomeStage === 'PR_READY').length, summary?.counts.repairsVerified ?? 0),
      recoveryEvents: Math.max(recoveries.length, summary?.counts.recoveryEvents ?? 0) }];
  }).sort((a, b) => Date.parse(b.startedAtUtc) - Date.parse(a.startedAtUtc) || a.runId.localeCompare(b.runId));
}

export function registerReplay(server: FastifyInstance, runsDir: string): void {
  server.get('/api/replay/runs', () => redactJsonRecord({ runs: replayRuns(runsDir) }));
  server.get('/api/replay/runs/:runId', (request, reply) => {
    const parsed = params.safeParse(request.params);
    const run = parsed.success ? replayRun(runsDir, parsed.data.runId) : undefined;
    return run ? reply.send(redactJsonRecord(run)) : notFound(reply);
  });
}
