import { normalizeIncidentEvidence } from '@nightops/agents';
import type { InvestigationPlan, TriageInput } from '@nightops/shared';

export const failure: TriageInput = { repository: 'test/repo', commitSha: 'a'.repeat(40), workflowRunId: null,
  jobId: null, severity: 'LOW', failureCategory: 'CI_TEST_FAILURE', sonarIssueKeys: [],
  detectedAtUtc: '2026-01-01T00:00:00.000Z', target: 'src/file.ts', evidence: ['The test expected 2 and received 1.'] };
export const escalation: InvestigationPlan = {
  incidentId: normalizeIncidentEvidence(failure).incidentId, probableRootCause: 'Unknown', confidence: 0.2,
  evidenceCitations: [], similarMemoryIds: [], repairEligibility: 'ESCALATE', escalationReason: 'Missing source evidence',
  remediationPlan: { targetFiles: [], constraints: [], expectedChecks: [], doNotTouch: [] },
};
