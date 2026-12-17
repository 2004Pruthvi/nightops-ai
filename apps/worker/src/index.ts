import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { createNightOpsModelProvider, normalizeIncidentEvidence } from '@nightops/agents';
import { NightOpsDatabase, RunLogWriter, openOmegaWorkflowStores } from '@nightops/persistence';
import { TriageInputSchema, createRunId, loadNightOpsConfig, redactSecrets, type ShiftRun, type TriageInput } from '@nightops/shared';
import { NightOpsTriageCoordinator, resumeInterruptedTriageRuns } from '@nightops/workflows';

const help = `NightOps AI — Phase 3 triage
Usage: npm run <command> -- [--json] [--db PATH] [--runs-dir PATH] [--workspace PATH] [--once]
  shift:start   Run one triage cycle; --input PATH supplies local failure evidence as JSON
  shift:status  Inspect persisted shift, incident, checkpoint and recovery counts
  shift:resume  Resume interrupted triage
  demo          Run the offline DEMO scenario
  --help        Show usage`;

export async function routeWorkerCli(args: readonly string[]): Promise<{ exitCode: number; message: string }> {
  const [command, ...flags] = args;
  const result = (message: string, exitCode = 0) => ({ message, exitCode });
  if (command === undefined || command === '--help' && flags.length === 0) return result(help);
  const invalid = () => result('Unknown command or argument. Use --help for usage.', 2);
  if (!['shift:start', 'shift:status', 'shift:resume', 'demo'].includes(command)) return invalid();
  if (flags.length === 1 && flags[0] === '--help') return result(help);
  const options = new Map<string, string>();
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index];
    if (flag === undefined || options.has(flag)) return invalid();
    if (flag === '--json' || flag === '--once') { options.set(flag, 'true'); continue; }
    if (!['--db', '--runs-dir', '--workspace', '--input'].includes(flag) || flag === '--input' && command !== 'shift:start') return invalid();
    const value = flags[++index];
    if (!value?.trim() || value.startsWith('--')) return invalid();
    options.set(flag, value);
  }
  const output = (value: object, banner = '') => result(`${options.has('--json') ? '' : banner}${JSON.stringify(value, null, options.has('--json') ? undefined : 2)}`);
  try {
    const config = loadNightOpsConfig();
    const workspace = resolve(options.get('--workspace') ?? '.');
    const dbPath = options.get('--db') === undefined ? resolve(workspace, config.NIGHTOPS_DB_PATH) : resolve(options.get('--db') ?? '');
    const runsDir = resolve(options.get('--runs-dir') ?? resolve(workspace, 'runs'));
    const empty = { shifts: 0, incidents: 0, checkpoints: 0, recoveryEvents: 0 };
    if ((command === 'shift:status' || command === 'shift:resume') && !existsSync(dbPath)) {
      return command === 'shift:status' ? output({ ...empty, latestShift: null }) : output({ resumed: 0 });
    }
    const database = new NightOpsDatabase(dbPath, { readOnly: command === 'shift:status' });
    try {
      if (command === 'shift:status') return output({ ...database.getCounts(), latestShift: database.getLatestShiftRun() ?? null });
      if (command === 'shift:resume') {
        if (!database.listIncidents().some((incident) => ['DETECTED', 'INVESTIGATING'].includes(incident.currentStage))) return output({ resumed: 0 });
        const stores = await openOmegaWorkflowStores(dbPath);
        try {
          const provider = createNightOpsModelProvider(config);
          const events = await resumeInterruptedTriageRuns({ database, stores, runsDir, sentinelModel: provider, investigatorModel: provider });
          for (const runId of new Set(events.map((event) => event.runId))) finishShift(database, new RunLogWriter(runsDir, runId), 'COMPLETED');
          return output({ resumed: events.length, events });
        } finally { stores.close(); }
      }
      const mode = command === 'demo' ? 'DEMO' : 'SHIFT';
      const startedAtUtc = new Date().toISOString();
      const inputPath = options.get('--input');
      const input = mode === 'DEMO' ? demoInput(startedAtUtc) : inputPath === undefined ? undefined
        : TriageInputSchema.parse(JSON.parse(readFileSync(resolve(inputPath), 'utf8')));
      if (mode === 'SHIFT' && input && !config.NIGHTOPS_ALLOWED_REPOS.includes(input.repository.toLowerCase())) throw new Error('Repository is not allowlisted');
      const root = realpathSync(workspace);
      const runId = createRunId(mode);
      const log = new RunLogWriter(runsDir, runId);
      database.createShiftRun({ runId, mode, status: 'RUNNING', startedAtUtc, endedAtUtc: null });
      try {
        log.writeEvent({ runId, kind: 'shift.started', timestamp: startedAtUtc, details: { mode } });
        if (!input) log.writeEvent({ runId, kind: 'IDLE_POLL', timestamp: startedAtUtc, details: { mode, reason: 'No local evidence supplied' } });
        else {
          const stores = await openOmegaWorkflowStores(dbPath);
          try {
            const models = mode === 'DEMO' ? demoModels(input) : (() => {
              const provider = createNightOpsModelProvider(config);
              return { sentinelModel: provider, investigatorModel: provider };
            })();
            await new NightOpsTriageCoordinator({ database, stores, runsDir, ...models }).run(runId, input, root);
          } finally { stores.close(); }
        }
      } catch (error) {
        finishShift(database, log, 'INTERRUPTED');
        throw error;
      }
      return output(finishShift(database, log, 'COMPLETED'), mode === 'DEMO' ? 'DEMO — offline scenario\n' : '');
    } finally { database.close(); }
  } catch (error) {
    return result(redactSecrets(error instanceof Error ? error.message : 'NightOps command failed'), 1);
  }
}

function finishShift(database: NightOpsDatabase, log: RunLogWriter, status: ShiftRun['status']): ShiftRun {
  const run = database.updateShiftRun(log.runId, { status, endedAtUtc: new Date().toISOString() });
  log.writeSummary({ ...run, incidents: database.listIncidents(run.runId).map(({ incidentId, currentStage }) => ({ incidentId, currentStage })) });
  log.writeEvent({ runId: run.runId, kind: `shift.${status.toLowerCase()}`, timestamp: run.endedAtUtc ?? run.startedAtUtc, details: { mode: run.mode } });
  return run;
}

function demoInput(detectedAtUtc: string): TriageInput {
  return { repository: 'demo/local', commitSha: 'd'.repeat(40), workflowRunId: null, jobId: null, failureCategory: 'CI_TEST_FAILURE',
    severity: 'LOW', sonarIssueKeys: [], detectedAtUtc, target: `demo-${detectedAtUtc}`, evidence: ['Synthetic deployment test failed without a source trace.'] };
}

function demoModels(input: TriageInput) {
  const sentinel = normalizeIncidentEvidence(input);
  return {
    sentinelModel: scriptedModel({ id: 'demo-sentinel', turns: [JSON.stringify(sentinel)] }),
    investigatorModel: scriptedModel({ id: 'demo-investigator', turns: [JSON.stringify({
      incidentId: sentinel.incidentId, probableRootCause: 'Unconfirmed', confidence: 0.2, evidenceCitations: [], similarMemoryIds: [],
      repairEligibility: 'ESCALATE', escalationReason: 'Synthetic failure has no corroborating source evidence',
      remediationPlan: { targetFiles: [], constraints: [], expectedChecks: [], doNotTouch: [] },
    })] }),
  };
}
