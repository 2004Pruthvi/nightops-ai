import { redactJsonRecord, RunIdSchema } from '@nightops/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { shiftEvents, withDatabase, type DataPaths } from './data-service.js';
import { invalid, notFound } from './http-replies.js';
import { integrationStatus, probeIntegrations } from './integrations.js';
import { apiRuntimeConfig } from './runtime-config.js';

const integrationsQuery = z.strictObject({ probe: z.string().optional() });
const logsQuery = z.strictObject({ runId: RunIdSchema.optional() });

function integrationEvents(paths: DataPaths) {
  try {
    return withDatabase(paths.dbPath, true, (database) => {
      const shift = database?.listShiftRuns().findLast(({ mode }) => mode === 'SHIFT');
      return shift ? shiftEvents(paths, database, shift) : [];
    });
  } catch { return []; }
}

export function registerLiveOperations(server: FastifyInstance, paths: DataPaths): void {
  server.get('/api/integrations', async (request, reply) => {
    const query = integrationsQuery.safeParse(request.query);
    if (!query.success) return invalid(reply);
    const config = apiRuntimeConfig();
    const status = integrationStatus(config, integrationEvents(paths));
    return reply.send(redactJsonRecord(query.data.probe === '1' ? await probeIntegrations(config, status) : status));
  });
  server.get('/api/logs/export', (request, reply) => {
    const query = logsQuery.safeParse(request.query);
    if (!query.success) return invalid(reply);
    const { runId } = query.data;
    const events = withDatabase(paths.dbPath, true, (database) => (database?.listShiftRuns() ?? [])
      .filter((shift) => shift.mode === 'SHIFT' && (runId === undefined || shift.runId === runId))
      .flatMap((shift) => shiftEvents(paths, database, shift)));
    if (!events.length) return notFound(reply);
    const lines = events.map((event) => JSON.stringify(redactJsonRecord(event)));
    return reply.header('Content-Disposition', 'attachment; filename="nightops-sanitized-events.jsonl"')
      .type('application/x-ndjson; charset=utf-8').send(`${lines.join('\n')}\n`);
  });
}
