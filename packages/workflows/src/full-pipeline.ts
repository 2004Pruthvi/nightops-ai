import type { ModelProvider } from '@future-agi/omega-core';
import { buildEvidencePassport, createMorningBriefingAgent } from '@nightops/agents';
import { RunLogWriter, type IncidentRecord } from '@nightops/persistence';
import { composeMorningReport, writeMorningReportArtifacts } from '@nightops/reporting';
import { IncidentOutcomeSchema, type MorningReport, type RunEventRecord, type ShiftRun, type TriageInput } from '@nightops/shared';
import { runBoundAgent } from './agent-run.js';
import { NightOpsTriageCoordinator, type TriageOptions } from './index.js';
import { NightOpsRemediationCoordinator, type RemediationOptions } from './remediation.js';
import { NightOpsRecoveryCoordinator } from './reconciliation.js';

export interface PipelineFailure { input: TriageInput; workspaceRoot: string }
export interface PipelineOptions extends TriageOptions {
  remediation: Omit<RemediationOptions, 'database' | 'runsDir' | 'repairEngineerModel' | 'qualityGuardianModel'>;
  repairEngineerModel: ModelProvider;
  qualityGuardianModel: ModelProvider;
  morningBriefingModel: ModelProvider;
  reportsDir?: string;
  repositories?: readonly string[] | undefined;
}

const remediationStages = new Set<IncidentRecord['currentStage']>([
  'INVESTIGATED', 'REPAIR_PLANNED', 'REPAIR_STARTED', 'PATCH_CREATED', 'TESTING', 'TESTS_PASSED',
  'SONAR_PENDING', 'SONAR_PASSED', 'RETRY_PENDING',
]);

export class NightOpsPipelineCoordinator {
  private readonly triage: NightOpsTriageCoordinator;
  private readonly remediation: NightOpsRemediationCoordinator;
  private readonly recovery: NightOpsRecoveryCoordinator;
  private readonly activeRuns = new Set<string>();

  constructor(private readonly options: PipelineOptions) {
    this.triage = new NightOpsTriageCoordinator(options);
    const remediation = { ...options.remediation, database: options.database, runsDir: options.runsDir,
      repairEngineerModel: options.repairEngineerModel, qualityGuardianModel: options.qualityGuardianModel };
    this.remediation = new NightOpsRemediationCoordinator(remediation);
    this.recovery = new NightOpsRecoveryCoordinator(remediation, this.triage, this.remediation);
  }

  /** Process a batch and close the shift. Retry closeout with an empty batch. */
  run(runId: string, failures: readonly PipelineFailure[] = []): Promise<MorningReport> {
    return this.process(runId, failures, true);
  }

  /** Publish the current outcomes without closing intake or replacing the scheduler summary. */
  runCycle(runId: string, failures: readonly PipelineFailure[], signal?: AbortSignal): Promise<MorningReport> {
    return this.process(runId, failures, false, signal);
  }

  private async process(runId: string, failures: readonly PipelineFailure[], close: boolean, signal?: AbortSignal): Promise<MorningReport> {
    const { database, runsDir } = this.options;
    const shift = database.getShiftRun(runId);
    if (!shift) throw new Error('Shift run not found');
    if (shift.endedAtUtc !== null && failures.length) throw new Error('A closed intake cannot accept more failures; retry with an empty batch');
    if (this.activeRuns.has(runId)) throw new Error('Shift pipeline is already running');
    this.activeRuns.add(runId);
    try {
      await this.processIncidents(runId, failures, close, signal);
      signal?.throwIfAborted();
      const recoveryEvents = database.listAllRecoveryEvents(runId);
      database.transaction(() => {
        for (const incident of database.listIncidents(runId)) {
          if (incident.currentStage === 'COMPLETED' || incident.currentStage === 'REPORTED') {
            if (!database.getEvidencePassport(incident.incidentId)) throw new Error('Reported incident is missing a passport');
            continue;
          }
          if (!IncidentOutcomeSchema.safeParse(incident.currentStage).success) throw new Error('Shift has an unfinished incident');
          database.upsertEvidencePassport(buildEvidencePassport({ shift, incident, recoveryEvents,
            checkpoints: database.listIncidentCheckpoints(incident.incidentId), agentRuns: database.listAgentRuns(incident.incidentId) }));
        }
        if (close && shift.endedAtUtc === null) database.updateShiftRun(runId, { status: 'RUNNING', endedAtUtc: new Date().toISOString() });
      });
      return await this.brief(new RunLogWriter(runsDir, runId, shift.mode), close, shift.mode);
    } finally { this.activeRuns.delete(runId); }
  }

  private async processIncidents(runId: string, failures: readonly PipelineFailure[], reconcile: boolean, signal?: AbortSignal): Promise<void> {
    const { database, remediation: { github } } = this.options;
    for (const { input } of failures) github.assertAllowedRepo(input.repository);
    if (reconcile) await this.recovery.reconcileAndResumeIncidents(runId, signal);
    for (const { input, workspaceRoot } of failures) {
      signal?.throwIfAborted();
      await this.triage.run(runId, input, workspaceRoot);
    }
    for (const incident of database.listIncidents(runId)) {
      signal?.throwIfAborted();
      if (!remediationStages.has(incident.currentStage)) continue;
      if (incident.plan?.repairEligibility === 'ELIGIBLE') await this.remediation.run(incident.incidentId);
      else if (incident.currentStage === 'INVESTIGATED') database.updateIncidentStage(incident.incidentId, 'ESCALATED');
    }
  }

  private async storeLessons(runId: string): Promise<number> {
    const { database, memory } = this.options;
    if (!memory) return 0;
    let stored = 0;
    for (const passport of database.listEvidencePassports(runId)) {
      if (database.getIncident(passport.incidentId)?.currentStage === 'COMPLETED') continue;
      await memory.rememberIncidentLesson({ incidentId: passport.incidentId, repository: passport.repository,
        failureCategory: passport.whatFailed.category, target: passport.whatFailed.summary, outcomeStage: passport.outcomeStage,
        rootCause: passport.rootCause.summary, mode: passport.mode,
        resolutionSummary: [passport.tirionOutput.summary, ...passport.nextDeveloperAction.checklist].join('\n'),
        tags: [passport.outcomeStage],
      });
      stored++;
    }
    return stored;
  }

  private async brief(log: RunLogWriter, close: boolean, mode: ShiftRun['mode']): Promise<MorningReport> {
    const { database, morningBriefingModel, reportsDir = 'reports', runsDir, repositories } = this.options;
    const { runId } = log;
    const state: { report?: MorningReport; lessons?: Promise<number>; lessonsDone: boolean; written: boolean } = {
      lessonsDone: false, written: false,
    };
    const agent = createMorningBriefingAgent(morningBriefingModel.id, {
      readShift: () => state.report ??= composeMorningReport(database, runId, undefined, undefined, { runsDir, repositories }),
      storeLessons: async () => {
        if (!state.report) throw new Error('Read the persisted shift first');
        const stored = await (state.lessons ??= this.storeLessons(runId));
        state.lessonsDone = true;
        return stored;
      },
      writeArtifacts: () => {
        const { report, lessonsDone } = state;
        if (!report || !lessonsDone) throw new Error('Read the shift and store its lessons first');
        if (!state.written) writeMorningReportArtifacts({ report, reportsDir, runDirectory: log.directory });
        state.written = true;
      },
    });
    // Briefing is shift-scoped, so track its retries in the durable run log rather than inventing an incident recovery.
    const previous = log.readEvents().findLast(({ kind }) => kind === 'morning-briefing.started' || kind === 'morning-briefing.completed');
    log.writeEvent({ runId, kind: 'morning-briefing.started', timestamp: new Date().toISOString(),
      stage: 'REPORTING', action: 'write-artifacts', details: { mode } });
    const audit = await runBoundAgent(agent, morningBriefingModel, runId, 'Close out this shift using only the three shift-bound tools.');
    const { report, written } = state;
    if (!report || !written) throw new Error('Morning Briefing did not write the shift artifacts');
    const { runtimeRunId, startedAtUtc, endedAtUtc } = audit;
    log.writeEvent({ runId, kind: 'morning-briefing.completed', timestamp: endedAtUtc, agent: 'morning-briefing',
      stage: 'REPORTING', action: 'write-artifacts', result: 'SUCCEEDED', details: { runtimeRunId, startedAtUtc, mode: report.mode } });
    this.completeIncidents(log);
    if (previous?.kind === 'morning-briefing.started') {
      log.writeEvent({ runId, kind: 'morning-briefing.recovered', timestamp: new Date().toISOString(),
        stage: 'REPORTING', action: 'resume-closeout', result: 'SUCCEEDED', details: {
          interruptedStartedAtUtc: previous.timestamp, runtimeRunId, mode: report.mode,
        } });
    }
    if (!close) return report;
    const shift = database.updateShiftRun(runId, { status: 'COMPLETED', endedAtUtc: report.endedAtUtc });
    log.writeSummary({ ...shift, generatedAtUtc: report.generatedAtUtc, counts: report.counts,
      incidents: database.listIncidents(runId).map(({ incidentId, currentStage }) => ({ incidentId, currentStage })),
      briefing: { agent: 'morning-briefing', runtimeRunId, startedAtUtc, endedAtUtc },
    });
    return report;
  }

  private completeIncidents(log: RunLogWriter): void {
    const { database } = this.options;
    const events: RunEventRecord[] = [];
    database.transaction(() => {
      for (const incident of database.listIncidents(log.runId)) {
        const { incidentId, workflowRunId, attempt = 0, currentStage } = incident;
        if (currentStage === 'COMPLETED') continue;
        const passport = database.getEvidencePassport(incidentId);
        if (!passport || currentStage !== 'REPORTED' && currentStage !== passport.outcomeStage) {
          throw new Error('Incident no longer matches the published evidence');
        }
        const prior = database.getLatestIncidentCheckpoint(incidentId);
        const completed = new Set(prior?.completedStages ?? []);
        let from = currentStage;
        const stages = currentStage === 'REPORTED' ? ['COMPLETED'] as const : ['REPORTED', 'COMPLETED'] as const;
        for (const to of stages) {
          const checkpointId = `reporting:${incidentId}:${to}`;
          const timestamp = new Date().toISOString();
          const event = { runId: log.runId, incidentId, workflowRunId, checkpointId, timestamp,
            kind: 'reporting.transition', details: { from, to, outcome: passport.outcomeStage, mode: passport.mode } };
          database.updateIncidentStage(incidentId, to);
          completed.add(from);
          database.saveIncidentCheckpoint({ incidentId, workflowRunId, checkpointId, createdAtUtc: timestamp,
            checkpoint: event.details, currentStage: to, completedStages: [...completed], attempt });
          database.recordIncidentEvent(event);
          events.push(event);
          if (to === 'REPORTED') from = to;
        }
      }
    });
    for (const event of events) log.writeEvent(event);
  }
}
