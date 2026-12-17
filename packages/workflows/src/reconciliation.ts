import { evaluateVerificationGate } from '@nightops/agents';
import { inspectRepairBranchState, resetWorktreeToBase, restoreRepairWorktree, TirionRepairResultSchema,
  validatePatchDiff, type RepairWorktree } from '@nightops/integrations';
import { RunLogWriter, type IncidentRecord } from '@nightops/persistence';
import { RepairPatchSchema, redactSecrets, type LogValue, type PullRequestResult, type RecoveryEvent } from '@nightops/shared';
import type { NightOpsTriageCoordinator } from './index.js';
import { NightOpsRemediationCoordinator, type RemediationOptions } from './remediation.js';
import { effectKey, RemediationLedger, remediationFields, worktreeSchema } from './remediation-ledger.js';

const stages = new Set<IncidentRecord['currentStage']>([
  'INVESTIGATED', 'REPAIR_PLANNED', 'REPAIR_STARTED', 'RETRY_PENDING', 'PATCH_CREATED', 'TESTING',
  'TESTS_PASSED', 'SONAR_PENDING', 'SONAR_PASSED',
]);
const cleanupStages = new Set<IncidentRecord['currentStage']>(['PR_READY', 'BLOCKED', 'ESCALATED', 'RETRY_PENDING']);

class Reconciliation {
  readonly ledger: RemediationLedger;
  readonly effects = new Set<string>();
  readonly duplicates = new Set(['sentinel', 'investigator']);
  private readonly pending: Set<string>;

  constructor(readonly options: RemediationOptions, readonly incident: IncidentRecord) {
    this.ledger = new RemediationLedger(options.database, options.runsDir, incident);
    this.pending = new Set(options.database.listPendingSideEffects(incident.incidentId).map(({ idempotencyKey }) => idempotencyKey));
  }

  private key(attempt: number, operation: string): string { return effectKey(this.incident.incidentId, attempt, operation); }
  private started(attempt: number, operation: string): boolean { return this.pending.has(this.key(attempt, operation)); }
  private receipt(attempt: number, operation: string) { return this.options.database.getSideEffect(this.key(attempt, operation)); }
  private adopt(attempt: number, operation: string, outcome: LogValue): void {
    if (this.ledger.adopt(attempt, operation, outcome)) this.effects.add(this.key(attempt, operation));
  }

  private inspect(attempt: number) {
    const { incidentId, workspaceRoot, commitSha } = this.incident;
    return inspectRepairBranchState({ repositoryPath: workspaceRoot, incidentId, attempt, baseCommitSha: commitSha });
  }

  async repair(attempt: number): Promise<void> {
    const record = this.incident;
    const observed = await this.inspect(attempt);
    if (observed.hasCommittedPatch) {
      const plan = record.plan?.remediationPlan;
      const guarded = validatePatchDiff(observed.diff, { allowedFiles: plan?.targetFiles.filter((file) => !plan.doNotTouch.includes(file)) ?? [],
        maxChangedFiles: this.options.maxChangedFiles ?? 5, maxDiffLines: this.options.maxDiffLines ?? 250 });
      if (record.plan?.repairEligibility !== 'ELIGIBLE' || record.plan.confidence < 0.7 || !guarded.ok) {
        throw new Error(`Cannot adopt unsafe committed repair: ${guarded.violations.join('; ')}`);
      }
      const { worktree, diff, headSha } = observed;
      if (observed.dirty) await restoreRepairWorktree(worktree, headSha);
      const saved = this.receipt(attempt, 'tirion_repair');
      const tirion = saved?.status === 'SUCCEEDED' ? TirionRepairResultSchema.parse(saved.outcome) : {
        sessionId: `nightops-${record.incidentId}-a${String(attempt)}`, exitCode: 0, timedOut: false, succeeded: true,
        summary: 'Recovered from committed repair', stdout: '', stderr: '',
      };
      const patch = RepairPatchSchema.parse({ ...diff, worktreePath: worktree.worktreePath, branchName: worktree.branchName,
        afterCommitSha: headSha, incidentId: record.incidentId, attempt,
        tirionSessionId: tirion.sessionId, tirionExitCode: tirion.exitCode, tirionSummary: tirion.summary });
      this.adopt(attempt, 'git_worktree_branch', { ...worktree });
      this.adopt(attempt, 'tirion_repair', tirion);
      this.adopt(attempt, 'git_commit_patch', patch);
      this.ledger.stage(record, 'PATCH_CREATED', { attempt, branchName: patch.branchName, repairPatch: patch });
      this.duplicates.add('tirion').add('git_commit_patch');
      return;
    }
    const interrupted = ['sandbox_baseline', 'tirion_repair', 'git_commit_patch'].filter((operation) => this.started(attempt, operation));
    if (interrupted.length) {
      if (observed.dirty && observed.worktree) await resetWorktreeToBase(observed.worktree);
      for (const key of this.ledger.interrupt(attempt, interrupted, interrupted.includes('git_commit_patch') &&
        this.receipt(attempt, 'tirion_repair')?.status === 'SUCCEEDED')) this.effects.add(key);
    }
    if (observed.worktree && this.started(attempt, 'git_worktree_branch')) this.adopt(attempt, 'git_worktree_branch', { ...observed.worktree });
  }

  async verify(attempt: number): Promise<void> {
    const { repairPatch } = this.incident;
    if (!repairPatch) throw new Error('Missing checkpointed repair patch');
    const observed = await this.inspect(attempt);
    if (!observed.hasCommittedPatch || observed.headSha !== repairPatch.afterCommitSha ||
        observed.worktree.worktreePath !== repairPatch.worktreePath) throw new Error('Checkpointed repair branch changed');
    this.duplicates.add('tirion');
    if (this.started(attempt, 'sandbox_verification')) {
      if (observed.dirty) await restoreRepairWorktree(observed.worktree, observed.headSha);
      for (const key of this.ledger.interrupt(attempt, ['sandbox_verification'])) this.effects.add(key);
    }
  }

  async publish(attempt: number): Promise<void> {
    const record = this.incident;
    const { repairPatch: patch, verificationVerdict: verdict } = record;
    if (!patch || !verdict || patch.attempt !== attempt || verdict.attempt !== attempt) throw new Error('Missing verified patch');
    this.duplicates.add('tirion');
    const promoting = record.currentStage === 'SONAR_PASSED';
    const readyReceipt = this.receipt(attempt, 'github_pr_ready');
    if (promoting ? readyReceipt === undefined : record.prNumber !== undefined &&
        !this.started(attempt, 'git_push_repair') && !this.started(attempt, 'github_draft_pr')) return;
    let pr: PullRequestResult | undefined;
    try {
      pr = await this.options.github.findPullRequestByBranch(record.repository, patch.branchName, this.options.baseBranch ?? 'main');
      if (pr && (pr.state !== 'open' || pr.branchName !== patch.branchName || pr.headSha !== patch.afterCommitSha ||
          (record.prNumber !== undefined && record.prNumber !== pr.number))) throw new Error('Existing pull request does not match the checkpointed repair');
      if (promoting && (!pr || pr.number !== verdict.prNumber || verdict.sonarReport?.status !== 'OK' ||
          evaluateVerificationGate({ ...verdict, sonar: verdict.sonarReport }).status !== 'SONAR_PASSED')) {
        throw new Error('Cannot reconcile promotion without matching PR and passing verification evidence');
      }
      if (promoting && readyReceipt?.status === 'SUCCEEDED' && pr?.draft) throw new Error('Pull request is draft again after promotion');
    } catch (error) {
      if (record.currentStage === 'TESTS_PASSED') this.ledger.stage(record, 'SONAR_PENDING', remediationFields(record));
      this.ledger.stage(this.ledger.current(), 'BLOCKED', { ...remediationFields(record), verificationVerdict: { ...verdict, verdict: 'BLOCKED',
        feedback: { kind: 'publication', messages: [redactSecrets(error instanceof Error ? error.message : String(error))] } } });
      await this.cleanup(attempt);
      return;
    }
    if (!pr) return;
    const fields = { ...remediationFields(record), prNumber: pr.number, prUrl: pr.url,
      verificationVerdict: { ...verdict, prNumber: pr.number, prUrl: pr.url, prState: pr.draft ? 'DRAFT' as const : 'READY' as const } };
    if (promoting) {
      if (!pr.draft) {
        this.adopt(attempt, 'github_pr_ready', pr);
        this.duplicates.add('github_pr_ready');
        this.ledger.stage(record, 'PR_READY', { ...fields, verificationVerdict: { ...fields.verificationVerdict, verdict: 'VERIFIED_PR_READY' } });
        await this.cleanup(attempt);
      }
      return;
    }
    this.adopt(attempt, 'git_push_repair', patch.afterCommitSha);
    this.adopt(attempt, 'github_draft_pr', pr);
    this.duplicates.add(`github_create_pr:${patch.branchName}`).add(`git_push:${patch.branchName}`);
    if (record.currentStage === 'TESTS_PASSED') this.ledger.stage(record, 'SONAR_PENDING', fields);
    else this.ledger.updateFields(fields);
  }

  needsCleanup(attempt: number): boolean {
    const cleanup = this.receipt(attempt, 'git_remove_worktree');
    return cleanup?.status === 'STARTED' || (!cleanup && this.receipt(attempt, 'git_worktree_branch')?.status === 'SUCCEEDED');
  }

  async cleanup(attempt: number): Promise<void> {
    const receipt = this.receipt(attempt, 'git_worktree_branch');
    const patch = this.incident.repairPatch;
    const tree: RepairWorktree | undefined = receipt?.status === 'SUCCEEDED' ? worktreeSchema.parse(receipt.outcome) :
      patch?.attempt === attempt ? { worktreePath: patch.worktreePath, branchName: patch.branchName, baseCommitSha: patch.beforeCommitSha } : undefined;
    if (!tree) return;
    await this.ledger.cleanup(attempt, tree);
    if (this.receipt(attempt, 'git_remove_worktree')?.status === 'SUCCEEDED') this.effects.add(this.key(attempt, 'git_remove_worktree'));
  }
}

/** Run before accepting fresh work for a shift. Triage owns its Omega checkpoint recovery. */
export class NightOpsRecoveryCoordinator {
  constructor(private readonly options: RemediationOptions, private readonly triage: Pick<NightOpsTriageCoordinator, 'execute'>,
    private readonly remediation = new NightOpsRemediationCoordinator(options)) {}

  async reconcileAndResumeIncidents(runId?: string, signal?: AbortSignal): Promise<RecoveryEvent[]> {
    const events: RecoveryEvent[] = [];
    for (const incident of this.options.database.listIncidents(runId)) {
      signal?.throwIfAborted();
      this.options.github.assertAllowedRepo(incident.repository);
      const event = await this.resume(incident);
      if (event) events.push(event);
    }
    return events;
  }

  private async resume(incident: IncidentRecord): Promise<RecoveryEvent | undefined> {
    const { database, runsDir } = this.options;
    const { runId, incidentId, currentStage: interruptedStage, attempt } = incident;
    if (interruptedStage === 'DETECTED' || interruptedStage === 'INVESTIGATING') {
      const event = await this.triage.execute(incident, true);
      if (event) this.completed(incident, event);
      return event;
    }
    if (!stages.has(interruptedStage) && (!attempt || !cleanupStages.has(interruptedStage))) return undefined;
    if (interruptedStage === 'INVESTIGATED' && incident.plan?.repairEligibility !== 'ELIGIBLE') {
      database.updateIncidentStage(incidentId, 'ESCALATED');
      return undefined;
    }
    const started = performance.now();
    const detectedAtUtc = new Date().toISOString();
    const checkpoint = database.getLatestIncidentCheckpoint(incidentId);
    const reconciliation = new Reconciliation(this.options, incident);
    if (attempt && cleanupStages.has(interruptedStage) && reconciliation.needsCleanup(attempt)) await reconciliation.cleanup(attempt);
    if (attempt) {
      switch (interruptedStage) {
        case 'REPAIR_STARTED': await reconciliation.repair(attempt); break;
        case 'PATCH_CREATED': case 'TESTING': await reconciliation.verify(attempt); break;
        case 'TESTS_PASSED': case 'SONAR_PENDING': case 'SONAR_PASSED': await reconciliation.publish(attempt); break;
      }
    }
    let resumed = reconciliation.ledger.current();
    if (stages.has(resumed.currentStage)) resumed = await this.remediation.run(incidentId);
    else if (!reconciliation.effects.size && interruptedStage === resumed.currentStage) return undefined;
    const event: RecoveryEvent = { runId, incidentId, detectedAtUtc, interruptedStage, resumedStage: resumed.currentStage,
      resumedFromCheckpointId: checkpoint?.checkpointId ?? null, duplicatesPrevented: [...reconciliation.duplicates],
      reconciledEffects: [...reconciliation.effects], recoveryDurationMs: Math.round(performance.now() - started) };
    database.recordRecoveryEvent(event);
    new RunLogWriter(runsDir, runId).writeRecovery(event);
    this.completed(incident, event);
    return event;
  }

  private completed(incident: IncidentRecord, event: RecoveryEvent): void {
    const { runId, incidentId, workflowRunId } = incident;
    const { interruptedStage, resumedStage, recoveryDurationMs, duplicatesPrevented, reconciledEffects } = event;
    const record = { runId, incidentId, workflowRunId, kind: 'reconciliation.completed', timestamp: new Date().toISOString(),
      details: { interruptedStage, resumedStage, recoveryDurationMs, duplicatesPrevented, reconciledEffects: reconciledEffects ?? [] } };
    this.options.database.recordIncidentEvent(record);
    new RunLogWriter(this.options.runsDir, runId, this.options.database.getShiftRun(runId)?.mode).writeEvent({ ...record,
      stage: resumedStage, action: 'reconcile', result: 'SUCCEEDED', durationMs: recoveryDurationMs });
  }
}
