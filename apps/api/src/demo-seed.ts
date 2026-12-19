import { dirname, join } from 'node:path';
import { RunLogWriter, type NightOpsDatabase } from '@nightops/persistence';
import { composeMorningReport, writeMorningReportArtifacts } from '@nightops/reporting';
import { createRunId, redactJsonRecord, ShiftSummarySchema, type ShiftRun } from '@nightops/shared';
import type { DataPaths } from './data-service.js';
import { seedSandboxIncident } from './demo-incident.js';
import { sandboxFixtures, type DemoScenario } from './demo-scenarios.js';

export { demoScenarios, type DemoScenario } from './demo-scenarios.js';

/** Outcomes and timeline offsets are fixture data; each invocation gets a fresh run identity and start time. */
export function seedSandbox(database: NightOpsDatabase, paths: DataPaths, scenario: DemoScenario): ShiftRun {
  let time = Date.now() - 120_000;
  const tick = (advanceMs = 100) => new Date(time += advanceMs).toISOString();
  const mode = 'DEMO';
  const runId = createRunId(mode);
  const log = new RunLogWriter(paths.runsDir, runId, mode);
  const startedAtUtc = tick();
  const shift = database.createShiftRun({ runId, mode, status: 'RUNNING', startedAtUtc, endedAtUtc: null });
  const details = { mode, scenario };
  log.writeEvent({ runId, timestamp: startedAtUtc, kind: 'shift.started', details });
  const idlePollAt = tick(15_000);
  log.writeEvent({ runId, timestamp: idlePollAt, kind: 'IDLE_POLL', stage: 'POLL', action: 'poll', result: 'IDLE', details });

  const workspaceRoot = join(dirname(paths.dbPath), 'fixture-workspace');
  for (const fixture of sandboxFixtures[scenario]) seedSandboxIncident({ database, log, shift, workspaceRoot, tick }, fixture);
  const lastPollAtUtc = tick(15_000);
  log.writeEvent({ runId, timestamp: lastPollAtUtc, kind: 'ACTIVE_POLL', stage: 'POLL', action: 'poll', result: 'ACTIVE', details });
  const reportAt = tick();
  const report = composeMorningReport(database, runId, new Date(reportAt));
  writeMorningReportArtifacts({ report, reportsDir: paths.reportsDir, runDirectory: log.directory });
  log.writeEvent({ runId, timestamp: reportAt, kind: 'morning-briefing.completed', agent: 'morning-briefing', action: 'write-artifacts',
    result: 'succeeded', details });
  // The completed incidents stay inspectable while the next simulated Sentinel cycle projects pause/resume/stop.
  // There is no worker running behind this marker.
  log.writeEvent({ runId, timestamp: tick(), kind: 'agent.started', agent: 'sentinel', action: 'watch-fixture-repository', stage: 'DISCOVERY',
    details: { ...details, repository: 'demo/local' } });

  const incidents = database.listIncidents(runId).map(({ incidentId, currentStage }) => ({ incidentId, currentStage }));
  const summary = ShiftSummarySchema.parse({ ...shift, targetDurationMinutes: 15, pollIntervalSeconds: 15,
    lastPollAtUtc, pollCount: 2, idlePollCount: 1, activePollCount: 1, regressionChecks: [], incidents,
    counts: { incidentsTotal: report.counts.totalIncidents, repairsVerified: report.counts.fixedIncidents, recoveryEvents: report.counts.recoveryEvents,
      agentActions: log.readEvents().filter(({ agent }) => agent !== undefined).length } });
  log.writeSummary(redactJsonRecord(summary));
  return shift;
}
