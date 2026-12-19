import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultControlPath, NightOpsDatabase, writeShiftControl } from '@nightops/persistence';
import { loadNightOpsConfig, redactJsonRecord } from '@nightops/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApprovalSchema, mirrorApproval, updateApproval } from './approval.js';
import { agents, incidentDetails, overview, recovery, type DataPaths } from './data-service.js';
import { demoScenarios, seedSandbox, type DemoScenario } from './demo-seed.js';
import { controlBody, controlStates, incidentParam, invalid, noPassport, notFound } from './http-replies.js';
import { morningReport } from './reports.js';

const initial: DemoScenario = 'full-suite';
const scenarioBody = z.strictObject({ scenario: z.enum(demoScenarios) });
const config = loadNightOpsConfig({ NIGHTOPS_ALLOWED_REPOS: 'demo/local', SONAR_ORG: 'demo', SONAR_PROJECT_KEY: 'demo_local' });

class Sandbox {
  private constructor(private readonly root: string, readonly paths: DataPaths,
    readonly database: NightOpsDatabase, readonly scenario: DemoScenario) {}

  static create(scenario: DemoScenario): Sandbox {
    const root = mkdtempSync(join(tmpdir(), 'nightops-demo-sandbox-'));
    const dbPath = join(root, 'nightops.sqlite');
    const paths = { dbPath, controlPath: defaultControlPath(dbPath), runsDir: join(root, 'runs'), reportsDir: join(root, 'reports') };
    let database: NightOpsDatabase | undefined;
    try {
      database = new NightOpsDatabase(dbPath);
      seedSandbox(database, paths, scenario);
      return new Sandbox(root, paths, database, scenario);
    } catch (error) {
      try { database?.close(); }
      finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
      throw error;
    }
  }

  dispose(): void {
    try { this.database.close(); }
    finally { rmSync(this.root, { recursive: true, force: true, maxRetries: 5 }); }
  }

  state() {
    const { scenario, paths, database } = this;
    return { scenario, scenarios: demoScenarios, overview: overview(paths, database, config, true), agents: agents(paths, database),
      incidents: database.listIncidents().map((incident) => incidentDetails(database, incident)), recovery: recovery(paths, database),
      report: morningReport(paths, database, config, true) };
  }
}

export type DemoState = ReturnType<Sandbox['state']>;
export type { DemoScenario } from './demo-seed.js';

export function registerDemo(server: FastifyInstance): void {
  let sandbox: Sandbox | undefined;
  const current = () => sandbox ??= Sandbox.create(initial);
  const select = (scenario: DemoScenario) => {
    const old = sandbox;
    sandbox = Sandbox.create(scenario);
    old?.dispose();
    return redactJsonRecord(sandbox.state());
  };
  server.addHook('onClose', (_instance, done) => {
    sandbox?.dispose();
    sandbox = undefined;
    done();
  });
  server.get('/api/demo/state', () => redactJsonRecord(current().state()));
  server.post('/api/demo/scenario', (request, reply) => {
    const body = scenarioBody.safeParse(request.body);
    return body.success ? reply.send(select(body.data.scenario)) : invalid(reply);
  });
  server.post('/api/demo/control', (request, reply) => {
    const body = controlBody.safeParse(request.body);
    if (!body.success) return invalid(reply);
    const { paths } = current();
    return reply.send(redactJsonRecord(writeShiftControl(paths.controlPath, controlStates[body.data.action], body.data.reason)));
  });
  server.post('/api/demo/incidents/:incidentId/approval', (request, reply) => {
    const params = incidentParam.safeParse(request.params);
    const body = ApprovalSchema.safeParse(request.body);
    if (!body.success) return invalid(reply);
    if (!params.success) return notFound(reply);
    const { database, paths } = current();
    const result = updateApproval(database, params.data.incidentId, body.data);
    if (result.code === 404) return notFound(reply);
    if (result.code === 409) return noPassport(reply);
    try { mirrorApproval(paths.runsDir, result.event); }
    catch { request.log.warn('Demo approval committed to SQLite; run log append unavailable'); }
    return reply.send(redactJsonRecord(result.dto));
  });
  server.post('/api/demo/reset', () => select(initial));
}
