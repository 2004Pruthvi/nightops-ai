import { setTimeout as delay } from 'node:timers/promises';
import { DurableRunController, DurableRunDueTaskScheduler, OmegaRuntime, planOmegaDurableTaskSchedule,
  runDueOmegaDurableTaskSchedules, type AgentSpec, type DurableRunRecord, type OmegaDurableTaskSchedule } from '@future-agi/omega-core';
import { readShiftControl, RunLogWriter, type NightOpsDatabase, type OmegaWorkflowStores } from '@nightops/persistence';
import { composeMorningReport, writeMorningReportArtifacts } from '@nightops/reporting';
import { RegressionCheckRecordSchema, ShiftSummarySchema, createRunId, redactJsonRecord, redactSecrets, regressionCheckEventFields,
  type RecoveryEvent, type RegressionCheckRecord, type RunEventRecord, type ShiftRun, type ShiftSummary, type TestCounts } from '@nightops/shared';
import type { DiscoveryResult } from './discovery.js';
import type { PipelineFailure } from './full-pipeline.js';

export interface RegressionResult extends Pick<RegressionCheckRecord, 'failureKind' | 'diagnosticTail'> {
  exitCode: number;
  counts: TestCounts | null;
  timedOut?: boolean;
}
export interface ShiftSchedulerOptions {
  database: NightOpsDatabase;
  stores: Pick<OmegaWorkflowStores, 'durableRunStore'>;
  runsDir: string;
  reportsDir?: string;
  repositories?: readonly string[] | undefined;
  controlPath?: string;
  discover: () => Promise<DiscoveryResult>;
  runPipeline: (runId: string, failures: readonly PipelineFailure[], signal?: AbortSignal) => Promise<unknown>;
  reconcile?: (runId: string, signal?: AbortSignal) => Promise<readonly RecoveryEvent[]>;
  runRegressionCheck?: (signal?: AbortSignal) => Promise<RegressionResult>;
  durationMinutes?: number;
  pollIntervalSeconds?: number;
  maxCycles?: number;
  once?: boolean;
  recover?: boolean;
  closeoutOnly?: boolean;
  regressionEveryCycles?: number;
  signal?: AbortSignal;
  now?: () => Date;
}

const taskId = 'nightops-poll';
const task: AgentSpec = { id: taskId, name: 'NightOps poll', instructions: 'Host-executed shift poll; no model or tools are used.', model: 'host' };
const staleMs = 30_000;
const polling = new Set(['IDLE_POLL', 'ACTIVE_POLL', 'POLL_ERROR']);
const message = (error: unknown) => redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 2_048);
type PollResult = { active: boolean; errors: boolean; telemetry?: DiscoveryResult['telemetry'] };

export class NightOpsShiftScheduler {
  private readonly now: () => Date;
  private readonly duration: number;
  private readonly pollSeconds: number;
  private readonly limit: number;
  private readonly regressionCadence: number;
  private readonly controller: DurableRunController;
  private readonly queue: DurableRunDueTaskScheduler;
  private running = false;

  constructor(private readonly options: ShiftSchedulerOptions) {
    this.now = options.now ?? (() => new Date());
    this.duration = options.durationMinutes ?? 420;
    this.pollSeconds = options.pollIntervalSeconds ?? 600;
    this.limit = options.closeoutOnly ? 0 : options.once ? 1 : options.maxCycles ?? Number.MAX_SAFE_INTEGER;
    this.regressionCadence = options.regressionEveryCycles ?? 6;
    if (![this.duration * 60_000, this.pollSeconds * 1_000].every((ms) => Number.isFinite(ms) && ms >= 1 && ms <= 2_147_483_647) ||
        !Number.isSafeInteger(this.limit) || this.limit < 0 || !Number.isSafeInteger(this.regressionCadence) || this.regressionCadence < 1) {
      throw new Error('Invalid shift duration, poll interval or cycle count');
    }
    this.controller = new DurableRunController({ runtime: new OmegaRuntime({ autoTracing: false }), store: options.stores.durableRunStore });
    this.queue = new DurableRunDueTaskScheduler({ controller: this.controller, resolveRun: (plan) => ({
      agent: task, input: { input: 'Poll the allowlisted repositories.', sessionId: plan.scheduleId },
      metadata: { shiftId: plan.scheduleId, sequence: plan.metadata?.sequence ?? 0 },
    }) });
  }

  async run(): Promise<ShiftSummary> {
    if (this.running) throw new Error('Shift scheduler already running');
    this.running = true;
    try { return await this.monitor(); }
    finally { this.running = false; }
  }

  private async monitor(): Promise<ShiftSummary> {
    const { database, runsDir, signal } = this.options;
    const prior = this.options.recover === false ? undefined : database.getLatestIncompleteShiftRun();
    const startedAtUtc = this.now().toISOString();
    const shift = prior ? database.updateShiftRun(prior.runId, { status: 'RUNNING', endedAtUtc: null }) :
      database.createShiftRun({ runId: createRunId(), mode: 'SHIFT', status: 'RUNNING', startedAtUtc, endedAtUtc: null });
    const log = new RunLogWriter(runsDir, shift.runId, shift.mode);
    log.writeEvent({ runId: shift.runId, kind: 'shift.started', timestamp: startedAtUtc,
      details: { mode: shift.mode, resumed: prior !== undefined } });
    let summary = this.persist(log, shift);
    const deadline = Date.parse(shift.startedAtUtc) + this.duration * 60_000;
    try {
      for (let cycle = 0; cycle < this.limit && !signal?.aborted && this.now().getTime() < deadline;) {
        const control = this.controlState();
        if (control === 'STOPPED') return this.stop(log, shift);
        if (control === 'PAUSED') {
          this.event(log, 'shift.paused', { action: 'wait-for-resume', result: 'PAUSED' });
          await delay(this.controlWait(deadline - this.now().getTime()), undefined, { signal });
          continue;
        }
        const schedule: OmegaDurableTaskSchedule = { scheduleId: shift.runId, taskId, cadence: 'interval',
          intervalMs: Math.ceil(this.pollSeconds * 1_000), epochPrefix: `${taskId}-${String(summary.pollCount)}`,
          metadata: { sequence: summary.pollCount }, ...(summary.lastPollAtUtc === null ? {} : { lastRunAt: summary.lastPollAtUtc }) };
        const now = this.now();
        const plan = planOmegaDurableTaskSchedule({ schedule, now: now.toISOString() });
        // A resumed shift may poll immediately; unfinished queued epochs keep their original identity.
        const force = prior !== undefined && cycle === 0;
        const pending = await this.pending(shift.runId, summary.pollCount);
        if (!plan.due && !force && !pending) {
          const next = plan.dueState.nextRunAt;
          if (!next) throw new Error('Interval schedule has no next tick');
          await delay(this.controlWait(Math.min(Date.parse(next), deadline) - now.getTime()), undefined, { signal });
          continue;
        }
        signal?.throwIfAborted();
        let epoch = pending;
        if (!epoch) {
          const receipt = await runDueOmegaDurableTaskSchedules({ schedules: [schedule], queue: this.queue, now: now.toISOString(), force });
          const key = receipt.records[0]?.scheduleRunKey;
          epoch = (await this.controller.store.list('queued')).find((entry) => entry.metadata?.durableTaskScheduleRunKey === key && entry.metadata?.shiftId === shift.runId);
        }
        if (!epoch) throw new Error('Due shift epoch was not queued');
        await this.executeEpoch(log, epoch, deadline, cycle + 1 < this.limit);
        cycle++;
        if (this.controlState() === 'RUNNING' && (summary.pollCount + 1) % this.regressionCadence === 0 && !signal?.aborted) {
          await this.regression(log, summary.pollCount + 1);
        }
        summary = this.persist(log, shift);
      }
      if (signal?.aborted) return this.finish(log, shift, 'INTERRUPTED');
      if (this.controlState() === 'STOPPED') return this.stop(log, shift);
      if (this.controlState() === 'PAUSED') return this.finish(log, shift, 'INTERRUPTED');
      // Resume/closeout must also reconcile when the original wall-clock deadline already passed.
      if (this.hasWork(shift.runId)) await this.work(log, false);
      signal?.throwIfAborted();
      if (this.controlState() === 'STOPPED') return this.stop(log, shift);
      if (this.controlState() === 'PAUSED') return this.finish(log, shift, 'INTERRUPTED');
      if (!log.readEvents().some((event) => event.kind === 'regression.checked' && event.details?.pollCount === summary.pollCount)) {
        await this.regression(log, summary.pollCount);
      }
      signal?.throwIfAborted();
      return this.finish(log, shift, 'COMPLETED');
    } catch (error) {
      const interrupted = this.finish(log, shift, 'INTERRUPTED', signal?.aborted ? undefined : message(error));
      if (signal?.aborted) return interrupted;
      throw error;
    }
  }

  private controlState() {
    const { controlPath } = this.options;
    return controlPath ? readShiftControl(controlPath).state : 'RUNNING';
  }

  private controlWait(wait: number): number {
    return Math.max(1, this.options.controlPath ? Math.min(1000, wait) : wait);
  }

  private stop(log: RunLogWriter, shift: ShiftRun): ShiftSummary {
    this.event(log, 'shift.stopped', { action: 'flush-checkpoints', result: 'STOPPED' });
    return this.finish(log, shift, 'INTERRUPTED');
  }

  private async pending(runId: string, sequence: number): Promise<DurableRunRecord | undefined> {
    const store = this.options.stores.durableRunStore;
    const records = (await store.list()).filter((entry) => entry.metadata?.shiftId === runId && entry.metadata.sequence === sequence);
    const running = records.find((entry) => entry.status === 'running');
    if (running) {
      const now = Date.now();
      const recovered = await store.recoverStale(running.id, running.startedAt,
        { status: 'queued', reason: 'Recovering an orphaned shift poll' }, { status: 'queued' }, now - staleMs);
      if (!recovered) throw new Error('A shift poll still has a live claim; retry resume after its heartbeat expires');
      return recovered;
    }
    return records.find((entry) => entry.status === 'queued');
  }

  private async executeEpoch(log: RunLogWriter, epoch: DurableRunRecord, deadline: number, hasMoreCycles: boolean): Promise<void> {
    // A poll is deterministic host work. Claim the Omega run explicitly rather than giving a model control of scheduling.
    const claimed = await this.controller.claim(epoch.id);
    const started = performance.now();
    const store = this.options.stores.durableRunStore;
    let heartbeat = Promise.resolve();
    const timer = setInterval(() => {
      heartbeat = store.heartbeat(claimed.id, claimed.startedAt).then(() => undefined, () => undefined);
    }, staleMs / 3).unref();
    try {
      this.event(log, 'poll.started', { stage: 'POLL', action: 'poll', details: { epochRunId: claimed.id } });
      const result = await this.work(log, true);
      const status = result.active ? 'ACTIVE' : result.errors ? 'ERROR' : 'IDLE';
      const kind = status === 'ERROR' ? 'POLL_ERROR' : `${status}_POLL`;
      const completedAt = this.now();
      const next = completedAt.getTime() + Math.ceil(this.pollSeconds * 1_000);
      const nextCycleAtUtc = hasMoreCycles && next < deadline && !this.options.signal?.aborted && this.controlState() === 'RUNNING'
        ? new Date(next).toISOString() : undefined;
      log.writeEvent({ runId: log.runId, timestamp: completedAt.toISOString(), kind, stage: 'POLL', action: 'poll', result: status,
        durationMs: Math.round(performance.now() - started), details: { epochRunId: claimed.id,
          ...(result.telemetry ? { telemetry: result.telemetry } : {}), ...(nextCycleAtUtc ? { nextCycleAtUtc } : {}) } });
      await this.controller.complete(claimed.id, { id: claimed.id, traceId: claimed.traceId, agentId: taskId,
        sessionId: claimed.sessionId, content: kind, messages: [], toolResults: [], learningItems: [], memoriesWritten: [] });
    } catch (error) {
      await this.controller.fail(claimed.id, message(error));
      throw error;
    } finally {
      clearInterval(timer);
      await heartbeat;
    }
  }

  private hasWork(runId: string): boolean {
    return this.options.database.listIncidents(runId).some(({ currentStage }) => currentStage !== 'COMPLETED');
  }

  private async work(log: RunLogWriter, discover: boolean): Promise<PollResult> {
    const { signal, reconcile, runPipeline } = this.options;
    if (this.controlState() !== 'RUNNING') return { active: false, errors: false };
    const existing = this.hasWork(log.runId);
    const recovered = existing ? await reconcile?.(log.runId, signal) : undefined;
    signal?.throwIfAborted();
    if (this.controlState() !== 'RUNNING') return { active: false, errors: false };
    const { failures, pollErrors, successfulSources, telemetry } = discover ? await this.options.discover() : { failures: [], pollErrors: [] };
    signal?.throwIfAborted();
    for (const { repository, source, error } of pollErrors) this.event(log, 'poll.source_error', { stage: 'DISCOVERY', action: source,
      result: 'ERROR', error, details: { repository } });
    for (const { repository, source } of successfulSources ?? []) this.event(log, 'poll.source_scanned', { stage: 'DISCOVERY',
      action: source, result: 'SUCCEEDED', details: { repository } });
    const active = existing || Boolean(recovered?.length) || failures.length > 0;
    if (active && this.controlState() === 'RUNNING') {
      await runPipeline(log.runId, failures, signal);
      this.snapshot(log);
      this.report(log);
    }
    return { active, errors: pollErrors.length > 0, telemetry };
  }

  private async regression(log: RunLogWriter, pollCount: number): Promise<void> {
    const { runRegressionCheck, signal } = this.options;
    if (!runRegressionCheck || signal?.aborted || this.hasWork(log.runId)) return;
    const started = performance.now();
    let result: RegressionResult;
    let error: string | undefined;
    try { result = await runRegressionCheck(signal); }
    catch (cause) {
      if (signal?.aborted) return;
      result = { exitCode: 1, counts: null };
      error = message(cause);
    }
    const { exitCode, counts, timedOut = false, diagnosticTail } = result;
    const passed = exitCode === 0 && !timedOut;
    const failureKind = result.failureKind ?? (timedOut ? 'TIMEOUT' : passed ? 'NONE' : 'TEST_FAILURE');
    this.event(log, 'regression.checked', { stage: 'REGRESSION', action: 'regression-check', error,
      result: passed ? 'PASSED' : 'FAILED', durationMs: Math.round(performance.now() - started),
      details: { exitCode, timedOut, counts, pollCount, failureKind,
        ...(diagnosticTail === undefined ? {} : { diagnosticTail: redactSecrets(diagnosticTail).slice(-1_024) }) } });
  }

  private finish(log: RunLogWriter, shift: ShiftRun, status: 'COMPLETED' | 'INTERRUPTED', error?: string): ShiftSummary {
    this.snapshot(log);
    const endedAtUtc = this.now().toISOString();
    if (status === 'COMPLETED') this.report(log, endedAtUtc);
    const final = { ...shift, status, endedAtUtc };
    log.writeEvent({ runId: shift.runId, timestamp: endedAtUtc, kind: `shift.${status.toLowerCase()}`, result: status, error });
    const summary = this.persist(log, final);
    this.options.database.updateShiftRun(shift.runId, final);
    return summary;
  }

  private snapshot(log: RunLogWriter): void {
    const { database } = this.options;
    for (const incident of database.listIncidents(log.runId)) {
      const { incidentId } = incident;
      log.writeIncidentSnapshot(incidentId, { incident, passport: database.getEvidencePassport(incidentId) ?? null,
        checkpoints: database.listIncidentCheckpoints(incidentId), agentRuns: database.listAgentRuns(incidentId) });
    }
  }

  private report(log: RunLogWriter, endingAt?: string): void {
    const { database, reportsDir = 'reports', runsDir, repositories } = this.options;
    const report = composeMorningReport(database, log.runId, this.now(), endingAt, { runsDir, repositories });
    writeMorningReportArtifacts({ report, reportsDir, runDirectory: log.directory });
  }

  private persist(log: RunLogWriter, shift: ShiftRun): ShiftSummary {
    const { database } = this.options;
    const events = log.readEvents();
    const polls = events.filter(({ kind }) => polling.has(kind));
    const incidents = database.listIncidents(shift.runId).map(({ incidentId, currentStage }) => ({ incidentId, currentStage }));
    const summary = ShiftSummarySchema.parse({ ...shift, targetDurationMinutes: this.duration, pollIntervalSeconds: this.pollSeconds,
      lastPollAtUtc: polls.at(-1)?.timestamp ?? null, pollCount: polls.length, idlePollCount: polls.filter(({ kind }) => kind === 'IDLE_POLL').length,
      activePollCount: polls.filter(({ kind }) => kind === 'ACTIVE_POLL').length, incidents,
      regressionChecks: events.filter(({ kind }) => kind === 'regression.checked').map((event) =>
        RegressionCheckRecordSchema.parse(regressionCheckEventFields(event))),
      counts: { incidentsTotal: incidents.length, repairsVerified: database.listEvidencePassports(shift.runId).filter(({ outcomeStage }) => outcomeStage === 'PR_READY').length,
        recoveryEvents: database.listRecoveryEvents(shift.runId).length, agentActions: events.filter(({ agent }) => agent !== undefined).length } });
    log.writeSummary(redactJsonRecord(summary));
    return summary;
  }

  private event(log: RunLogWriter, kind: string, fields: Omit<RunEventRecord, 'runId' | 'timestamp' | 'kind'>): void {
    log.writeEvent({ ...fields, runId: log.runId, kind, timestamp: this.now().toISOString() });
  }
}
