import { z } from 'zod';
import type { ModelProvider } from '@future-agi/omega-core';
import { buildRepairPromptData, createQualityGuardianAgent, createRepairEngineerAgent, evaluateVerificationGate } from '@nightops/agents';
import { assertCleanWorktree, captureWorktreeDiff, commitWorktreePatch, isProtectedRepairPath, prepareRepairWorktree,
  pushRepairBranch, repairBranchName, TirionRepairResultSchema, validatePatchDiff, type GitHubClient,
  type RepairWorktree, type SandboxVerificationRunner, type SonarQubeClient, type TirionRepairRunner } from '@nightops/integrations';
import { type IncidentRecord, type NightOpsDatabase } from '@nightops/persistence';
import { PullRequestResultSchema, RepairPatchSchema, VerificationCheckSummarySchema, redactSecrets, type RepairFeedback,
  type RepairPatch, type SonarReport, type VerificationVerdict } from '@nightops/shared';
import { runBoundAgent } from './agent-run.js';
import { RemediationLedger, remediationFields as fields, worktreeSchema } from './remediation-ledger.js';

export interface RemediationOptions {
  database: NightOpsDatabase; runsDir: string;
  github: Pick<GitHubClient, 'assertAllowedRepo' | 'createOrReuseDraftPullRequest' | 'findPullRequestByBranch' | 'markPullRequestReadyForReview'> &
    Partial<Pick<GitHubClient, 'getPullRequestMergeSha'>>;
  sonar: Pick<SonarQubeClient, 'pollPullRequestGate'> & Partial<Pick<SonarQubeClient, 'pullRequestUrl'>>;
  tirion: TirionRepairRunner; verifier: SandboxVerificationRunner;
  baseBranch?: string; pushDestination?: string; pushToken?: string;
  maxRetries?: number; maxChangedFiles?: number; maxDiffLines?: number;
  sonarTimeoutMs?: number; sonarPollIntervalMs?: number;
  repairEngineerModel?: ModelProvider; qualityGuardianModel?: ModelProvider;
}
const checksSchema = z.array(VerificationCheckSummarySchema);
const finished = new Set(['PR_READY', 'BLOCKED', 'ESCALATED']);

function attemptOf(record: IncidentRecord): number {
  if (!record.attempt) throw new Error('Repair attempt is missing');
  return record.attempt;
}

function message(error: unknown): string { return redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 4_000); }

export class NightOpsRemediationCoordinator {
  private readonly retries: number;
  private readonly active = new Set<string>();

  constructor(private readonly options: RemediationOptions) { this.retries = z.int().min(0).max(2).parse(options.maxRetries ?? 2); }

  async run(incidentId: string): Promise<IncidentRecord> {
    const initial = this.options.database.getIncident(incidentId);
    if (!initial) throw new Error('Incident not found');
    if (finished.has(initial.currentStage)) return initial;
    this.options.github.assertAllowedRepo(initial.repository);
    this.plan(initial);
    if (this.active.has(incidentId)) throw new Error('Incident is already being repaired');
    this.active.add(incidentId);
    try {
      const ledger = new RemediationLedger(this.options.database, this.options.runsDir, initial);
      let record = initial;
      while (!finished.has(record.currentStage)) {
        await this.step(ledger, record);
        record = ledger.current();
      }
      return record;
    } finally { this.active.delete(incidentId); }
  }

  private plan(record: IncidentRecord) {
    const plan = record.plan;
    if (plan?.repairEligibility !== 'ELIGIBLE' || plan.confidence < 0.7 || plan.incidentId !== record.incidentId ||
        !plan.remediationPlan.targetFiles.length || plan.remediationPlan.targetFiles.some(isProtectedRepairPath)) {
      throw new Error('Remediation requires an eligible, scoped investigation');
    }
    return plan;
  }

  private async step(ledger: RemediationLedger, record: IncidentRecord): Promise<void> {
    switch (record.currentStage) {
      case 'INVESTIGATED':
        ledger.stage(record, 'REPAIR_PLANNED', {});
        return;
      case 'REPAIR_PLANNED': case 'RETRY_PENDING': {
        const attempt = (record.attempt ?? 0) + 1;
        ledger.stage(record, 'REPAIR_STARTED', { attempt, branchName: repairBranchName(record.incidentId, attempt),
          verificationVerdict: record.verificationVerdict });
        return;
      }
      case 'REPAIR_STARTED': return this.repair(ledger, record);
      case 'PATCH_CREATED':
        ledger.stage(record, 'TESTING', fields(record));
        return;
      case 'TESTING': return this.verify(ledger, record);
      case 'TESTS_PASSED':
        ledger.stage(record, 'SONAR_PENDING', fields(record));
        return;
      case 'SONAR_PENDING': return this.sonar(ledger, record);
      case 'SONAR_PASSED': return this.ready(ledger, record);
      default: throw new Error('Incident is not in a remediation stage');
    }
  }

  private async repair(ledger: RemediationLedger, record: IncidentRecord): Promise<void> {
    const attempt = attemptOf(record);
    const plan = this.plan(record);
    let worktree: RepairWorktree | undefined;
    let kind: RepairFeedback['kind'] = 'repair';
    let patch: RepairPatch;
    let prepared: Promise<RepairWorktree> | undefined;
    let repaired: Promise<z.infer<typeof TirionRepairResultSchema>> | undefined;
    let captured: Promise<RepairPatch> | undefined;
    const prepare = () => prepared ??= (async () => {
      const input = { repositoryPath: record.workspaceRoot, incidentId: record.incidentId, attempt, baseCommitSha: record.commitSha };
      const preparation: { fresh?: Promise<RepairWorktree> } = {};
      const receipt = await ledger.effect(attempt, 'git_worktree_branch', worktreeSchema,
        () => preparation.fresh = prepareRepairWorktree(input));
      const tree = preparation.fresh ? receipt : await prepareRepairWorktree(input);
      worktree = tree;
      await ledger.effect(attempt, 'sandbox_baseline', checksSchema, async () => {
        await assertCleanWorktree(tree, record.commitSha);
        const checks = await this.options.verifier.run(tree.worktreePath, 'before');
        await assertCleanWorktree(tree, record.commitSha);
        return checks;
      });
      return tree;
    })();
    const run = () => repaired ??= (async () => {
      if (!prepared) throw new Error('Prepare the worktree before running Tirion');
      const tree = await prepared;
      const result = await ledger.effect(attempt, 'tirion_repair', TirionRepairResultSchema, async () => {
        await assertCleanWorktree(tree, record.commitSha);
        return this.options.tirion.run({ worktreePath: tree.worktreePath, sessionName: `nightops-${record.incidentId}-a${String(attempt)}`,
          repositoryData: buildRepairPromptData(record, plan, attempt, record.verificationVerdict?.feedback) });
      }, false);
      if (!result.succeeded) throw new Error(`${result.timedOut ? 'Tirion timed out' : `Tirion exited ${String(result.exitCode)}`}: ${result.stderr || result.summary}`);
      return result;
    })();
    const capture = () => captured ??= (async () => {
      if (!prepared || !repaired) throw new Error('Run Tirion before capturing a repair');
      const tree = await prepared;
      const tirion = await repaired;
      kind = 'diffGuard';
      return ledger.effect(attempt, 'git_commit_patch', RepairPatchSchema, async () => {
        const diff = await captureWorktreeDiff(tree);
        const guarded = validatePatchDiff(diff, { allowedFiles: plan.remediationPlan.targetFiles.filter((file) => !plan.remediationPlan.doNotTouch.includes(file)),
          maxChangedFiles: this.options.maxChangedFiles ?? 5, maxDiffLines: this.options.maxDiffLines ?? 250 });
        if (!guarded.ok) throw new Error(guarded.violations.join('\n'));
        const afterCommitSha = await commitWorktreePatch(tree, diff);
        return RepairPatchSchema.parse({ ...diff, afterCommitSha, incidentId: record.incidentId, attempt, worktreePath: tree.worktreePath,
          branchName: tree.branchName, tirionSessionId: tirion.sessionId, tirionExitCode: tirion.exitCode, tirionSummary: tirion.summary });
      }, false);
    })();
    try {
      const model = this.options.repairEngineerModel;
      if (model) {
        const entry = createRepairEngineerAgent(model.id, {
          prepare: async () => ({ ...await prepare() }), run: async () => {
            const { sessionId, exitCode } = await run();
            return { sessionId, exitCode };
          }, capture: async () => ({ ...await capture() }),
        });
        const audit = await runBoundAgent(entry, model, record.incidentId, 'Execute the prepared, incident-scoped repair tools in order.');
        try {
          // Accept only the actual tool receipt, never a model-supplied patch.
          await prepared;
          await repaired;
          if (!captured) throw new Error('Repair Engineer did not capture a patch');
          patch = await captured;
          ledger.recordAgent(audit, 'repair-engineer', 'succeeded');
        } catch (error) {
          ledger.recordAgent(audit, 'repair-engineer', 'failed');
          throw error;
        }
      } else {
        await prepare();
        await run();
        patch = await capture();
      }
    } catch (error) {
      const feedback = { kind, messages: [message(error)] };
      this.retry(ledger, record, this.verdict(record), feedback);
      if (worktree) await ledger.cleanup(attemptOf(record), worktree);
      return;
    }
    ledger.stage(record, 'PATCH_CREATED', { attempt, branchName: patch.branchName, repairPatch: patch });
  }

  private patch(record: IncidentRecord) {
    const patch = record.repairPatch;
    if (!patch || patch.attempt !== record.attempt || patch.incidentId !== record.incidentId) throw new Error('No patch for this attempt');
    return { patch, tree: { worktreePath: patch.worktreePath, branchName: patch.branchName, baseCommitSha: patch.beforeCommitSha } };
  }

  private verdict(record: IncidentRecord): VerificationVerdict {
    const attempt = attemptOf(record);
    if (record.verificationVerdict?.attempt === attempt) return record.verificationVerdict;
    return { incidentId: record.incidentId, attempt, checks: [], testsBefore: null, testsAfter: null, prState: 'NONE', verdict: 'RETRY_NEEDED' };
  }

  private retry(ledger: RemediationLedger, record: IncidentRecord, verdict: VerificationVerdict, feedback: RepairFeedback): void {
    const retry = attemptOf(record) <= this.retries;
    ledger.stage(record, retry ? 'RETRY_PENDING' : 'ESCALATED', { ...fields(record),
      verificationVerdict: { ...verdict, feedback, verdict: retry ? 'RETRY_NEEDED' : 'ESCALATED' } });
  }

  private async verify(ledger: RemediationLedger, record: IncidentRecord): Promise<void> {
    const { patch, tree } = this.patch(record);
    const attempt = attemptOf(record);
    const verdict = this.verdict(record);
    try {
      const baseline = await ledger.effect(attempt, 'sandbox_baseline', checksSchema, () => Promise.reject(new Error('Missing baseline verification')));
      verdict.testsBefore = baseline.find(({ name }) => name === 'test')?.testCounts ?? null;
      verdict.checks = await ledger.effect(attempt, 'sandbox_verification', checksSchema, async () => {
        await assertCleanWorktree(tree, patch.afterCommitSha);
        const checks = await this.options.verifier.run(tree.worktreePath, 'after');
        await assertCleanWorktree(tree, patch.afterCommitSha);
        return checks;
      });
      verdict.testsAfter = verdict.checks.find(({ name }) => name === 'test')?.testCounts ?? null;
    } catch (error) {
      this.retry(ledger, record, verdict, { kind: 'test', messages: [message(error)] });
      await ledger.cleanup(attemptOf(record), tree);
      return;
    }
    const decision = evaluateVerificationGate(verdict);
    if ('feedback' in decision) {
      await this.recordQualityReview(ledger, record, verdict);
      this.retry(ledger, record, verdict, decision.feedback);
      await ledger.cleanup(attemptOf(record), tree);
    } else ledger.stage(record, 'TESTS_PASSED', { ...fields(record), verificationVerdict: { ...verdict, verdict: 'LOCAL_PASSED' } });
  }

  private async draft(ledger: RemediationLedger, record: IncidentRecord) {
    const { tree, patch } = this.patch(record);
    const { github, pushDestination, pushToken, baseBranch } = this.options;
    const attempt = attemptOf(record);
    github.assertAllowedRepo(record.repository);
    await ledger.effect(attempt, 'git_push_repair', z.string(), async () => {
      const destination = pushDestination ?? `https://github.com/${record.repository}.git`;
      await pushRepairBranch(tree, patch.afterCommitSha, destination, pushToken ?? process.env.GITHUB_TOKEN);
      return patch.afterCommitSha;
    });
    return ledger.effect(attempt, 'github_draft_pr', PullRequestResultSchema, () => github.createOrReuseDraftPullRequest(record.repository, {
      branchName: tree.branchName, base: baseBranch ?? 'main', headSha: patch.afterCommitSha, title: `NightOps repair: ${record.incidentId}`,
      body: `Proposed repair for ${record.incidentId}. Human review is required.`, idempotencyKey: `pr:${record.incidentId}:a${String(attempt)}`,
    }));
  }

  private async sonar(ledger: RemediationLedger, record: IncidentRecord): Promise<void> {
    const { tree, patch } = this.patch(record);
    const verdict = this.verdict(record);
    let report: SonarReport;
    try {
      const pr = await this.draft(ledger, record);
      verdict.prNumber = pr.number;
      verdict.prUrl = pr.url;
      verdict.prState = pr.draft ? 'DRAFT' : 'READY';
      const prFields = { ...fields(record), prNumber: pr.number, prUrl: pr.url };
      ledger.updateFields({ ...prFields, verificationVerdict: verdict });
      record = ledger.current();
      if (!pr.draft) throw new Error('The existing pull request was already marked ready outside NightOps');
      const { sonar, github } = this.options;
      report = await sonar.pollPullRequestGate(pr.number, patch.afterCommitSha, {
        timeoutMs: this.options.sonarTimeoutMs ?? 300_000, intervalMs: this.options.sonarPollIntervalMs ?? 5_000,
        acceptableRevisions: async () => {
          const sha = await github.getPullRequestMergeSha?.(record.repository, pr.number);
          return sha === undefined ? [] : [sha];
        },
      });
      if (!report.gateUrl && ['OK', 'ERROR', 'WARN'].includes(report.status)) {
        const gateUrl = sonar.pullRequestUrl?.(pr.number);
        if (gateUrl) report = { ...report, gateUrl };
      }
    } catch (error) {
      await this.recordQualityReview(ledger, record, verdict);
      this.block(ledger, record, verdict, { kind: 'publication', messages: [message(error)] });
      await ledger.cleanup(attemptOf(record), tree);
      return;
    }
    verdict.sonarReport = report;
    await this.recordQualityReview(ledger, record, verdict);
    const decision = evaluateVerificationGate({ ...verdict, sonar: report });
    if (decision.status === 'SONAR_PASSED') {
      ledger.stage(record, 'SONAR_PASSED', { ...fields(record), verificationVerdict: verdict });
      return;
    }
    if (!('feedback' in decision)) throw new Error('No SonarQube gate decision');
    if (decision.status === 'RETRY') this.retry(ledger, record, verdict, decision.feedback);
    else this.block(ledger, record, verdict, decision.feedback);
    await ledger.cleanup(attemptOf(record), tree);
  }

  private async recordQualityReview(ledger: RemediationLedger, record: IncidentRecord, verdict: VerificationVerdict): Promise<void> {
    const model = this.options.qualityGuardianModel;
    if (!model) return;
    const entry = createQualityGuardianAgent(model.id, verdict);
    const audit = await runBoundAgent(entry, model, record.incidentId, 'Read the independently recorded local and SonarQube verification evidence.');
    const reviewed = audit.output.toolResults.some(({ name, ok }) => name === 'verification_gate_evidence' && ok);
    ledger.recordAgent(audit, 'quality-guardian', reviewed ? 'succeeded' : 'failed');
    if (!reviewed) throw new Error('Quality Guardian did not read the verification evidence');
  }

  private block(ledger: RemediationLedger, record: IncidentRecord, verdict: VerificationVerdict, feedback: RepairFeedback): void {
    ledger.stage(record, 'BLOCKED', { ...fields(record), verificationVerdict: { ...verdict, verdict: 'BLOCKED', feedback } });
  }

  private async ready(ledger: RemediationLedger, record: IncidentRecord): Promise<void> {
    const { tree } = this.patch(record);
    const verdict = this.verdict(record);
    const attempt = attemptOf(record);
    try {
      if (evaluateVerificationGate({ ...verdict, sonar: verdict.sonarReport ?? { status: 'UNAVAILABLE', notes: 'Missing gate evidence' } }).status !== 'SONAR_PASSED') {
        throw new Error('No passing verification evidence for this attempt');
      }
      const pr = await this.draft(ledger, record);
      if (pr.number !== verdict.prNumber) throw new Error('Verified PR identity changed');
      await ledger.effect(attempt, 'github_pr_ready', PullRequestResultSchema, () => this.options.github.markPullRequestReadyForReview(record.repository, pr));
    } catch (error) {
      this.block(ledger, record, verdict, { kind: 'publication', messages: [message(error)] });
      await ledger.cleanup(attemptOf(record), tree);
      return;
    }
    ledger.stage(record, 'PR_READY', { ...fields(record), verificationVerdict: { ...verdict, prState: 'READY', verdict: 'VERIFIED_PR_READY' } });
    await ledger.cleanup(attemptOf(record), tree);
  }

}
