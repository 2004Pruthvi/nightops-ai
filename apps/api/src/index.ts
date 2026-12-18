import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { defaultControlPath, readShiftControl, writeShiftControl, type NightOpsDatabase } from '@nightops/persistence';
import { renderMorningReportHtml, renderMorningReportMarkdown } from '@nightops/reporting';
import { MorningReportSchema, redactJsonRecord } from '@nightops/shared';
import { z } from 'zod';
import { ApprovalSchema, mirrorApproval, updateApproval } from './approval.js';
import { agents, incidentDetails, overview, recovery, withDatabase } from './data-service.js';
import { registerDemo } from './demo-sandbox.js';
import { controlBody, controlStates, incidentParam, invalid, noPassport, notFound } from './http-replies.js';
import { registerLiveOperations } from './live-operations.js';
import { registerReplay } from './replay.js';
import { morningReport } from './reports.js';
import { registerStream } from './sse.js';
import { registerStatic } from './static-assets.js';

export type Overview = ReturnType<typeof overview>;
export type AgentsView = ReturnType<typeof agents>;
export type IncidentDetails = ReturnType<typeof incidentDetails>;
export type RecoveryView = ReturnType<typeof recovery>;
export type MorningReportView = ReturnType<typeof morningReport>;
export type { ShiftControl } from '@nightops/persistence';
export type { OperationalState } from './agents.js';
export type { DemoScenario, DemoState } from './demo-sandbox.js';
export type { ValidationPhase } from './evidence.js';
export type { IntegrationId, IntegrationsStatus } from './integrations.js';
export type { SchedulerStatus } from './poll-telemetry.js';
export type { ReplayRun, ReplayRunBundle } from './replay.js';

export interface NightOpsApiOptions {
  dbPath?: string;
  runsDir?: string;
  reportsDir?: string;
  controlPath?: string;
  dashboardDistDir?: string;
  sseIntervalMs?: number;
  logger?: boolean;
}

const exportQuery = z.strictObject({ format: z.enum(['md', 'json', 'html']).default('md') });
const contentTypes = { md: 'text/markdown', json: 'application/json', html: 'text/html' };

export function buildServer(options: NightOpsApiOptions = {}) {
  const dbPath = resolve(options.dbPath ?? process.env.NIGHTOPS_DB_PATH ?? '.nightops/nightops.sqlite');
  const paths = { dbPath, controlPath: options.controlPath ?? defaultControlPath(dbPath),
    runsDir: resolve(options.runsDir ?? 'runs'), reportsDir: resolve(options.reportsDir ?? 'reports') };
  const interval = options.sseIntervalMs ?? Number(process.env.NIGHTOPS_SSE_INTERVAL_MS ?? 10_000);
  const read = <T>(use: (database: NightOpsDatabase | undefined) => T) => withDatabase(dbPath, true, use);
  const snapshot = () => read((database) => overview(paths, database));
  const report = () => read((database) => morningReport(paths, database));
  const server = Fastify({ logger: options.logger ?? false, bodyLimit: 16_384 });
  server.addHook('onRequest', (_request, reply, done) => {
    reply.headers({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" });
    done();
  });
  server.setErrorHandler((error: { statusCode?: number }, _request, reply) => {
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send(redactJsonRecord({ error: 'Invalid request' }));
    }
    return reply.code(503).send(redactJsonRecord({ error: 'NightOps data temporarily unavailable' }));
  });
  const broadcast = registerStream(server, Number.isSafeInteger(interval) && interval > 0 && interval <= 2_147_483_647 ? interval : 10_000, snapshot);
  server.get('/health', () => redactJsonRecord({ status: 'ok', service: 'nightops-api' }));
  server.get('/api/overview', () => redactJsonRecord(snapshot()));
  server.get('/api/agents', () => redactJsonRecord(read((database) => agents(paths, database))));
  server.get('/api/incidents', () => redactJsonRecord({ incidents: read((database) =>
    database ? database.listIncidents().map((entry) => incidentDetails(database, entry)) : []) }));
  server.get('/api/incidents/:incidentId', (request, reply) => {
    const parsed = incidentParam.safeParse(request.params);
    if (!parsed.success) return notFound(reply);
    const detail = read((database) => {
      const incident = database?.getIncident(parsed.data.incidentId);
      return incident && database ? incidentDetails(database, incident) : undefined;
    });
    return detail ? reply.send(redactJsonRecord(detail)) : notFound(reply);
  });
  server.post('/api/incidents/:incidentId/approval', (request, reply) => {
    const parsed = incidentParam.safeParse(request.params);
    const body = ApprovalSchema.safeParse(request.body);
    if (!body.success) return invalid(reply);
    if (!parsed.success) return notFound(reply);
    const result = withDatabase(dbPath, false, (database) => database && updateApproval(database, parsed.data.incidentId, body.data));
    if (!result || result.code === 404) return notFound(reply);
    if (result.code === 409) return noPassport(reply);
    try { mirrorApproval(paths.runsDir, result.event); }
    catch { request.log.warn('Approval committed to SQLite; run log append unavailable'); }
    broadcast();
    return reply.send(redactJsonRecord(result.dto));
  });
  server.get('/api/recovery', () => redactJsonRecord(read((database) => recovery(paths, database))));
  server.get('/api/morning-report', () => redactJsonRecord(report()));
  server.get('/api/morning-report/export', (request, reply) => {
    const parsed = exportQuery.safeParse(request.query);
    if (!parsed.success) return invalid(reply);
    const { format } = parsed.data;
    const { report: stored } = report();
    if (!stored) return notFound(reply);
    const safe = MorningReportSchema.parse(redactJsonRecord(stored));
    const body = format === 'md' ? renderMorningReportMarkdown(safe)
      : format === 'html' ? renderMorningReportHtml(safe) : `${JSON.stringify(safe, null, 2)}\n`;
    return reply.header('Content-Disposition', `attachment; filename="morning-report.${format}"`)
      .type(`${contentTypes[format]}; charset=utf-8`).send(body);
  });
  server.get('/api/control', () => redactJsonRecord(readShiftControl(paths.controlPath)));
  server.post('/api/control', (request, reply) => {
    const parsed = controlBody.safeParse(request.body);
    if (!parsed.success) return invalid(reply);
    const { action, reason } = parsed.data;
    const control = writeShiftControl(paths.controlPath, controlStates[action], reason);
    broadcast();
    return reply.send(redactJsonRecord(control));
  });
  registerLiveOperations(server, paths);
  registerReplay(server, paths.runsDir);
  registerDemo(server);
  registerStatic(server, resolve(options.dashboardDistDir ?? fileURLToPath(new URL('../../dashboard/dist/site', import.meta.url))));
  return server;
}
