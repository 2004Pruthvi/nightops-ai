import { RunLogWriter, type NightOpsDatabase } from '@nightops/persistence';
import { EvidencePassportSchema, redactSecrets } from '@nightops/shared';
import { z } from 'zod';
import { existingArtifact } from './read-artifacts.js';

export const ApprovalSchema = z.strictObject({
  status: EvidencePassportSchema.shape.nextDeveloperAction.shape.humanApprovalStatus,
  note: z.string().trim().max(1000).optional(),
});

export function updateApproval(database: NightOpsDatabase, incidentId: string, body: z.infer<typeof ApprovalSchema>) {
  return database.transaction(() => {
    const incident = database.getIncident(incidentId);
    if (!incident) return { code: 404 } as const;
    const passport = database.getEvidencePassport(incidentId);
    if (!passport) return { code: 409 } as const;
    const { status, note } = body;
    const prefix = 'Human review note: ';
    const checklist = passport.nextDeveloperAction.checklist;
    const safeNote = note === undefined ? undefined : redactSecrets(note);
    const saved = database.upsertEvidencePassport({ ...passport, nextDeveloperAction: { ...passport.nextDeveloperAction,
      humanApprovalStatus: status, checklist: safeNote === undefined ? checklist : [
        ...checklist.filter((line) => !line.startsWith(prefix)), ...(safeNote ? [prefix + safeNote] : []),
      ] } });
    const event = { runId: incident.runId, incidentId, timestamp: new Date().toISOString(), kind: 'human.approval_updated',
      action: 'local-review', result: status, details: { mode: passport.mode, ...(safeNote === undefined ? {} : { note: safeNote }) } };
    database.recordIncidentEvent(event);
    return { code: 200, event, dto: { incidentId, humanApprovalStatus: status, passport: saved } } as const;
  });
}

export function mirrorApproval(runsDir: string, event: Extract<ReturnType<typeof updateApproval>, { code: 200 }>['event']): void {
  if (existingArtifact(runsDir, `${event.runId}/events.jsonl`)) new RunLogWriter(runsDir, event.runId).writeEvent(event);
}
