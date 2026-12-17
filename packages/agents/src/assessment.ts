import {
  InvestigationPlanSchema, REDACTED, redactLogValue, redactSecrets, type InvestigationPlan, type TriageInput,
} from '@nightops/shared';
import { isSafeWorkspacePath, readWorkspaceFile } from './workspace.js';

const sensitive = /\[REDACTED\]|(?:^|[^a-z\d])(?:auth(?:entication|orization)?|IAM|credentials?|secrets?|passwords?|tokens?|private[ _-]key|api[ _-]key)(?=$|[^a-z\d])|(?:^|[/\\\s"'`])(?:\.github|\.env[\w.-]*)(?=$|[^\w.-])|\.(?:pem|key)\b/i;

export function assessInvestigation(
  incidentId: string, input: TriageInput, output: unknown, workspaceRoot: string, toolFailed: boolean,
): InvestigationPlan {
  const plan = InvestigationPlanSchema.safeParse(output);
  let reason: string | undefined;
  if ([input.target, ...input.evidence].some((value) => sensitive.test(value) || redactSecrets(value) !== value)) {
    reason = 'Failure evidence involves authentication, credentials, or protected data';
  } else if (toolFailed) {
    reason = 'A workspace evidence tool failed or rejected a path';
  } else if (!plan.success || plan.data.incidentId !== incidentId) {
    reason = 'No valid investigation plan for this incident';
  } else {
    reason = assessPlan(input, plan.data, workspaceRoot);
  }
  if (reason === undefined && plan.success) {
    return InvestigationPlanSchema.parse(redactLogValue({ ...plan.data, probableRootCause: `Unverified hypothesis: ${plan.data.probableRootCause}`.slice(0, 2_048) }));
  }
  return {
    incidentId, probableRootCause: 'Root cause not established from available evidence.',
    confidence: plan.success ? plan.data.confidence : 0, repairEligibility: 'ESCALATE',
    escalationReason: reason ?? 'Insufficient evidence', evidenceCitations: [], similarMemoryIds: [],
    remediationPlan: { targetFiles: [], constraints: ['Human review required'], expectedChecks: [], doNotTouch: [] },
  };
}

function assessPlan(input: TriageInput, plan: InvestigationPlan, workspaceRoot: string): string | undefined {
  if (plan.repairEligibility === 'ESCALATE') return redactSecrets(plan.escalationReason ?? 'Investigator requested human review');
  if (plan.confidence < 0.7) return 'Investigator confidence is below 0.70';
  if (sensitive.test(plan.probableRootCause) || redactSecrets(plan.probableRootCause) !== plan.probableRootCause) {
    return 'The proposed root cause involves authentication or secret material';
  }
  const { targetFiles } = plan.remediationPlan;
  if (input.failureCategory === 'UNKNOWN_FAILURE' || !input.evidence.some((item) => item.trim() && item.trim() !== REDACTED) ||
      targetFiles.length === 0 || plan.evidenceCitations.length === 0) return 'Insufficient failure evidence, target files, or citations';
  if (![...targetFiles, ...plan.evidenceCitations.map(({ file }) => file)].every(isSafeWorkspacePath)) {
    return 'The plan references a protected or invalid path';
  }
  try {
    // Require a verifiable source citation for every proposed target, not just a plausible model answer.
    const matchingFiles = new Set(plan.evidenceCitations.map(({ file, line, excerpt }) => {
      const sourceLine = readWorkspaceFile(workspaceRoot, file).text.split(/\r?\n/)[line - 1];
      return !sensitive.test(excerpt) && excerpt === redactSecrets(excerpt) && sourceLine?.includes(excerpt) ? file : undefined;
    }));
    if (!targetFiles.every((file) => matchingFiles.has(file)) || matchingFiles.has(undefined)) {
      return 'Citations do not corroborate the proposed target files';
    }
  } catch {
    return 'A cited file is not readable inside the workspace';
  }
  return undefined;
}
