import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { createNightOpsModelProvider, normalizeIncidentEvidence } from '@nightops/agents';
import { GitHubClient, SonarQubeClient, SandboxVerificationRunner, TirionRepairRunner, readCheckoutIdentity } from '@nightops/integrations';
import { NightOpsDatabase, NightOpsLessonMemory, RunLogWriter, openOmegaWorkflowStores } from '@nightops/persistence';
import { composeMorningReport, writeMorningReportArtifacts } from '@nightops/reporting';
import { ShiftSummarySchema, TriageInputSchema, createRunId, loadNightOpsConfig, redactSecrets, type NightOpsConfig, type ShiftRun, type TriageInput } from '@nightops/shared';
import { NightOpsPipelineCoordinator, NightOpsRecoveryCoordinator, NightOpsShiftScheduler, NightOpsTriageCoordinator,
  discoverRepositoryFailures, type DiscoveryResult } from '@nightops/workflows';

const help = `NightOps AI — unattended shift monitoring
  shift:start  [--once] [--duration-minutes N] [--poll-seconds N] [--no-recover] [--offline] [--input PATH]
  shift:resume [--continue] [--duration-minutes N] [--poll-seconds N] [--offline]
  shift:status Inspect shifts, incident stages, checkpoints and recovery status
  demo         Run the offline DEMO scenario
Common: [--workspace PATH] [--db PATH] [--runs-dir PATH] [--reports-dir PATH] [--json] [--help]`;

const commands = { 'shift:start': ['--once', '--no-recover', '--offline', '--duration-minutes', '--poll-seconds', '--input'],
  'shift:resume': ['--continue', '--offline', '--duration-minutes', '--poll-seconds'], 'shift:status': [], demo: [] } as const;
const switches = ['--json', '--once', '--no-recover', '--offline', '--continue'];
const common = ['--db', '--workspace', '--runs-dir', '--reports-dir', '--json'];
const gatedFetch: typeof fetch = () => Promise.reject(new Error('Live GitHub and SonarQube are disabled in offline mode'));
const emptyDiscovery = (): DiscoveryResult => ({ failures: [], pollErrors: [] });

function isCommand(command: string): command is keyof typeof commands {
  return Object.hasOwn(commands, command);
}

export async function routeWorkerCli(args: readonly string[], signal?: AbortSignal): Promise<{ exitCode: number; message: string }> {
  const [command, ...flags] = args;
  const result = (message: string, exitCode = 0) => ({ message, exitCode });
  if (command === undefined || command === '--help' && !flags.length) return result(help);
  const invalid = () => result('Unknown command or invalid argument. Use --help for usage.', 2);
  if (!isCommand(command)) return invalid();
  if (flags.length === 1 && flags[0] === '--help') return result(help);
  const allowed = new Set<string>([...common, ...commands[command]]);
  const options = new Map<string, string>();
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index];
    if (flag === undefined || !allowed.has(flag) || options.has(flag)) return invalid();
    if (switches.includes(flag)) { options.set(flag, 'true'); continue; }
    const value = flags[++index];
    if (!value?.trim() || value.startsWith('--')) return invalid();
    if (flag === '--duration-minutes' || flag === '--poll-seconds') {
      const scale = flag === '--duration-minutes' ? 60_000 : 1_000;
      if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) * scale > 2_147_483_647) return invalid();
    }
    options.set(flag, value);
  }
  const output = (value: object, banner = '') => result(`${options.has('--json') ? '' : banner}${JSON.stringify(value, null, options.has('--json') ? undefined : 2)}`);
  try {
    const config = loadNightOpsConfig();
    const workspace = resolve(options.get('--workspace') ?? '.');
    const dbPath = options.has('--db') ? resolve(options.get('--db') ?? '') : resolve(workspace, config.NIGHTOPS_DB_PATH);
    const runsDir = resolve(options.get('--runs-dir') ?? join(workspace, 'runs'));
    const reportsDir = resolve(options.get('--reports-dir') ?? join(workspace, 'reports'));
    if (command === 'shift:status' && !existsSync(dbPath)) return output({ shifts: 0, incidents: 0, checkpoints: 0, recoveryEvents: 0,
      latestShift: null, shiftRuns: [], latestSummary: null, elapsedMs: null, incidentsByStage: {}, pendingSideEffects: 0 });
    if (command === 'shift:resume' && !existsSync(dbPath)) return output({ resumed: 0 });
    const database = new NightOpsDatabase(dbPath, { readOnly: command === 'shift:status' });
    try {
      if (command === 'shift:status') return output(status(database, runsDir));
      const prior = command === 'shift:resume' ? database.getLatestIncompleteShiftRun() : undefined;
      if (command === 'shift:resume' && !prior) return output({ resumed: 0 });
      const workspaceRoot = realpathSync(workspace);
      if (command === 'demo') return output(await demo(database, dbPath, runsDir, workspaceRoot), 'DEMO — offline scenario\n');
      const inputPath = options.get('--input');
      const input = inputPath === undefined ? undefined : TriageInputSchema.parse(JSON.parse(readFileSync(resolve(inputPath), 'utf8')));
      if (input && !config.NIGHTOPS_ALLOWED_REPOS.includes(input.repository.toLowerCase())) throw new Error('Repository is not allowlisted');
      const previousRecoveries = prior ? database.listRecoveryEvents(prior.runId).length : 0;
      const summary = await monitor({ database, dbPath, runsDir, reportsDir, workspaceRoot, options, config, signal, input,
        closeoutOnly: command === 'shift:resume' && !options.has('--continue') });
      return output(command === 'shift:resume' ? { ...summary, resumed: summary.counts.recoveryEvents - previousRecoveries } : summary);
    } finally { database.close(); }
  } catch (error) {
    return result(redactSecrets(error instanceof Error ? error.message : 'NightOps command failed'), 1);
  }
}

function status(database: NightOpsDatabase, runsDir: string) {
  const latestShift = database.getLatestShiftRun() ?? null;
  const path = latestShift && join(runsDir, latestShift.runId, 'summary.json');
  const parsed = path && existsSync(path) ? ShiftSummarySchema.safeParse(JSON.parse(readFileSync(path, 'utf8'))) : null;
  const elapsedMs = latestShift === null ? null : (latestShift.endedAtUtc === null ? Date.now() : Date.parse(latestShift.endedAtUtc)) - Date.parse(latestShift.startedAtUtc);
  return { ...database.getCounts(), shiftRuns: database.listShiftRuns(), latestShift, latestSummary: parsed?.success ? parsed.data : null, elapsedMs,
    incidentsByStage: database.countIncidentsByStage(), pendingSideEffects: database.listPendingSideEffects().length };
}

interface MonitorOptions {
  database: NightOpsDatabase; dbPath: string; runsDir: string; reportsDir: string; workspaceRoot: string;
  options: Map<string, string>; config: NightOpsConfig; signal: AbortSignal | undefined; input: TriageInput | undefined; closeoutOnly: boolean;
}

async function monitor({ database, dbPath, runsDir, reportsDir, workspaceRoot, options, config, signal, input, closeoutOnly }: MonitorOptions) {
  const offline = options.has('--offline');
  const stores = await openOmegaWorkflowStores(dbPath);
  try {
    const memory = await NightOpsLessonMemory.open(`${dbPath}.lessons.sqlite`);
    try {
      const provider = createNightOpsModelProvider(config);
      const github = new GitHubClient({ allowedRepos: config.NIGHTOPS_ALLOWED_REPOS, ...(offline ? { fetch: gatedFetch } : {}) });
      const sonar = new SonarQubeClient({ organization: config.SONAR_ORG, projectKey: config.SONAR_PROJECT_KEY,
        hostUrl: config.SONAR_HOST_URL, ...(offline ? { fetch: gatedFetch } : {}) });
      const verifier = new SandboxVerificationRunner();
      const remediation = { database, runsDir, github, sonar, verifier, tirion: new TirionRepairRunner({ sessionStorePath: `${dbPath}.tirion.json` }),
        maxRetries: config.NIGHTOPS_MAX_REPAIR_RETRIES, maxChangedFiles: config.NIGHTOPS_MAX_CHANGED_FILES, maxDiffLines: config.NIGHTOPS_MAX_DIFF_LINES,
        ...(config.GITHUB_TOKEN ? { pushToken: config.GITHUB_TOKEN } : {}) };
      const triage = { database, stores, runsDir, memory, sentinelModel: provider, investigatorModel: provider };
      const recovery = new NightOpsRecoveryCoordinator(remediation, new NightOpsTriageCoordinator(triage));
      const pipeline = new NightOpsPipelineCoordinator({ ...triage, remediation, reportsDir, repairEngineerModel: provider,
        qualityGuardianModel: provider, morningBriefingModel: provider });
      const liveFetch: typeof fetch = (target, init) => fetch(target, { ...init,
        ...(signal ? { signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal } : {}) });
      const discover = async (): Promise<DiscoveryResult> => {
        if (input) return { failures: [{ input, workspaceRoot }], pollErrors: [] };
        if (offline) return emptyDiscovery();
        const { origin, head } = await readCheckoutIdentity(workspaceRoot);
        const repo = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)$/i.exec(origin)?.[1]?.replace(/\.git$/i, '').toLowerCase();
        return discoverRepositoryFailures({ config, database, workspaceRoot,
          github: new GitHubClient({ allowedRepos: config.NIGHTOPS_ALLOWED_REPOS, fetch: liveFetch }),
          sonar: new SonarQubeClient({ organization: config.SONAR_ORG, projectKey: config.SONAR_PROJECT_KEY, hostUrl: config.SONAR_HOST_URL, fetch: liveFetch }),
          ...(signal ? { signal } : {}), admit: ({ input: entry }) => entry.repository === repo && entry.commitSha === head });
      };
      return await new NightOpsShiftScheduler({ database, stores, runsDir, reportsDir, discover, closeoutOnly,
        once: options.has('--once') || input !== undefined, recover: !options.has('--no-recover') && input === undefined,
        durationMinutes: Number(options.get('--duration-minutes') ?? config.NIGHTOPS_SHIFT_DURATION_MINUTES),
        pollIntervalSeconds: Number(options.get('--poll-seconds') ?? config.NIGHTOPS_POLL_INTERVAL_SECONDS),
        ...(signal ? { signal } : {}), reconcile: (runId, abort) => recovery.reconcileAndResumeIncidents(runId, abort),
        runPipeline: (runId, failures, abort) => pipeline.runCycle(runId, failures, abort),
        ...(!offline && input === undefined ? { runRegressionCheck: async () => {
          await readCheckoutIdentity(workspaceRoot);
          const [check] = await verifier.run(workspaceRoot, 'before');
          if (!check) throw new Error('Regression check did not run');
          return { exitCode: check.exitCode, counts: check.testCounts ?? null, timedOut: check.timedOut };
        } } : {}),
      }).run();
    } finally { memory.close(); }
  } finally { stores.close(); }
}

async function demo(database: NightOpsDatabase, dbPath: string, runsDir: string, root: string): Promise<ShiftRun> {
  const startedAtUtc = new Date().toISOString();
  const runId = createRunId('DEMO');
  const log = new RunLogWriter(runsDir, runId, 'DEMO');
  const shift = database.createShiftRun({ runId, mode: 'DEMO', status: 'RUNNING', startedAtUtc, endedAtUtc: null });
  log.writeEvent({ runId, kind: 'shift.started', timestamp: startedAtUtc, details: { mode: 'DEMO' } });
  const input: TriageInput = { repository: 'demo/local', commitSha: 'd'.repeat(40), workflowRunId: null, jobId: null, failureCategory: 'CI_TEST_FAILURE',
    severity: 'LOW', sonarIssueKeys: [], detectedAtUtc: startedAtUtc, target: `demo-${startedAtUtc}`, evidence: ['Synthetic deployment test failed without a source trace.'] };
  const sentinel = normalizeIncidentEvidence(input);
  const stores = await openOmegaWorkflowStores(dbPath);
  try {
    const incident = await new NightOpsTriageCoordinator({ database, stores, runsDir,
      sentinelModel: scriptedModel({ id: 'demo-sentinel', turns: [JSON.stringify(sentinel)] }),
      investigatorModel: scriptedModel({ id: 'demo-investigator', turns: [JSON.stringify({ incidentId: sentinel.incidentId,
        probableRootCause: 'Unconfirmed', confidence: 0.2, evidenceCitations: [], similarMemoryIds: [], repairEligibility: 'ESCALATE',
        escalationReason: 'Synthetic failure has no corroborating source evidence', remediationPlan: { targetFiles: [], constraints: [], expectedChecks: [], doNotTouch: [] } })] }),
    }).run(runId, input, root);
    const endedAtUtc = new Date().toISOString();
    writeMorningReportArtifacts({ report: composeMorningReport(database, runId, new Date(), endedAtUtc), reportsDir: log.directory, runDirectory: log.directory });
    log.writeIncidentSnapshot(incident.incidentId, { incident, passport: null });
    const final = database.updateShiftRun(runId, { status: 'COMPLETED', endedAtUtc });
    log.writeSummary(ShiftSummarySchema.parse({ ...final, targetDurationMinutes: 1, pollIntervalSeconds: 1, lastPollAtUtc: null,
      pollCount: 0, idlePollCount: 0, activePollCount: 0, regressionChecks: [], incidents: [{ incidentId: incident.incidentId, currentStage: incident.currentStage }],
      counts: { incidentsTotal: 1, repairsVerified: 0, recoveryEvents: 0, agentActions: database.listAgentRuns(incident.incidentId).length } }));
    log.writeEvent({ runId, kind: 'shift.completed', timestamp: endedAtUtc, details: { mode: 'DEMO' } });
    return final;
  } catch (error) {
    database.updateShiftRun(shift.runId, { status: 'INTERRUPTED', endedAtUtc: new Date().toISOString() });
    throw error;
  } finally { stores.close(); }
}
