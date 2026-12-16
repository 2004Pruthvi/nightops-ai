# NightOps AI — Autonomous Agent Team & Evidence Passport Specification

NightOps AI orchestrates **five distinct Omega agents** implemented with `@future-agi/omega-core` (`agent`, `tool`, `defineWorkflow`, `AgentWorkflowRunner`, `SqliteBrainMemoryBackend`, `SubagentSupervisor`). Each agent has strict Zod-validated inputs and outputs, an explicit tool allowlist (no wildcard tool access), persisted SQLite state, and traceable handoffs.

---

## 1. Agent Roster & Handoff Contracts

| # | Agent ID | Role | Allowed Tools | Output Schema (Zod) | Handoff Target |
|---|---|---|---|---|---|
| 1 | `sentinel` | Monitor allowlisted repos, detect CI failures & open SonarQube issues, group & dedupe | `github_list_failed_runs`, `github_get_run_jobs`, `github_download_job_log`, `sonar_search_issues`, `incident_dedupe_lookup` | `SentinelIncidentSchema` | `investigator` |
| 2 | `investigator` | Correlate failure logs, recent commits, source files & Omega Living Memory; classify auto-repairability | `workspace_read_file`, `git_log_diff_read`, `memory_recall_similar_incidents`, `sonar_get_rule_details` | `InvestigationPlanSchema` | `repair-engineer` or `ESCALATED` |
| 3 | `repair-engineer` | Provision isolated `git worktree`, craft untrusted-data-safe Tirion prompt, invoke Tirion via Omega `SubagentSupervisor`, validate diff scope | `git_prepare_worktree`, `tirion_run_repair`, `git_capture_diff_stats` | `RepairPatchSchema` | `quality-guardian` |
| 4 | `quality-guardian` | Run typecheck/lint/unit/regression/build in stripped sandbox, push branch & open Draft PR, verify SonarQube Quality Gate, enforce <=2 retries | `sandbox_run_verification`, `github_create_or_get_draft_pr`, `sonar_verify_pr_gate`, `github_mark_pr_ready` | `VerificationVerdictSchema` | `morning-briefing` or retry `repair-engineer` or `ESCALATED` |
| 5 | `morning-briefing` | Compile all completed, failed, escalated & recovery records into Morning Reports + Evidence Passports | `db_list_shift_records`, `memory_store_lesson`, `report_write_artifacts` | `MorningBriefingSchema` | `COMPLETED` |

---

## 2. Detailed Agent Responsibilities & Guardrails

### Agent 1 — SENTINEL (`sentinel`)
- **Inputs:** Allowlisted `{ owner, repo, defaultBranch, sonarProjectKey }` target config + last poll cursor.
- **Responsibilities:**
  1. Poll GitHub Actions failed workflow runs (`GET /actions/runs?status=completed`).
  2. Fetch failed jobs (`GET /actions/runs/{id}/jobs`) and failing log snippets.
  3. Query open SonarQube findings (`GET /api/issues/search?componentKeys=...&resolved=false`).
  4. Compute deterministic deduplication fingerprint:
     `sha256("${repo}:${failureCategory}:${commitShaOrRuleKey}:${normalizedTarget}")`
     Wait-check existing open/completed incidents in `nightops.sqlite` to prevent duplicate incidents for the same failure.
  5. Assign deterministic Incident ID (`INC-<YYYYMMDD>-<shortHash>`), severity (`CRITICAL` | `HIGH` | `MEDIUM` | `LOW`), and failure category (`CI_TEST_FAILURE` | `CI_BUILD_TYPE_FAILURE` | `SONAR_ISSUE` | `UNKNOWN_FAILURE`).
  6. Redact any credentials/tokens from collected evidence before persistence (`SentinelIncidentSchema`).
- **Output (`SentinelIncident`):**
  - `incidentId`, `dedupeKey`, `repository`, `commitSha`, `workflowRunId`, `jobId`, `failureCategory`, `severity`, `sanitizedEvidence`, `sonarIssueKeys`, `detectedAtUtc`.

### Agent 2 — INVESTIGATOR (`investigator`)
- **Inputs:** `SentinelIncident` + workspace read access (read-only).
- **Responsibilities:**
  1. Analyze sanitized build/test/Sonar logs and inspect only referenced source files (strictly confined inside workspace root, capped bytes).
  2. Inspect recent commits (`git show --stat` / `git diff HEAD~3..HEAD` read-only) to correlate regressions.
  3. Query Omega **`SqliteBrainMemoryBackend`** for past incidents, root causes, and successful remediation patterns.
  4. Produce a probable root cause with explicit **file path + line references** and confidence score (`0.0–1.0`).
  5. **Strict Epistemic Rule:** Uncertain hypotheses must be labeled `confidence: "low" | "medium"` with concrete supporting/missing evidence — never stated as confirmed fact.
  6. **Auto-Repair Classification Gate:** Classify `repairEligibility`:
     - `ELIGIBLE`: Localized bug/test/Sonar smell in editable paths, clear failing signal, confidence >= `0.70`, no protected paths touched.
     - `ESCALATE`: Ambiguous root cause, missing logs, multi-subsystem architectural refactor, auth/secret/CI-workflow/infra files involved, or low confidence.
  7. Produce a structured, bounded remediation plan (`targetFiles`, `constraints`, `expectedChecks`, `doNotTouch`).
- **Output (`InvestigationPlan`):**
  - `incidentId`, `probableRootCause`, `confidence`, `evidenceCitations[]`, `similarMemoryIds[]`, `repairEligibility`, `escalationReason?`, `remediationPlan`.

### Agent 3 — REPAIR ENGINEER (`repair-engineer`)
- **Inputs:** `SentinelIncident` + `InvestigationPlan` (`repairEligibility === "ELIGIBLE"`).
- **Responsibilities:**
  1. Create an isolated `git worktree` under `.nightops/worktrees/<incidentId>` branched from the target base commit onto `nightops/fix-<incidentId>-attempt-<n>`.
  2. Construct a focused, minimal-change prompt for **Tirion**, placing all repo-derived logs/code inside explicit untrusted-data XML/fence delimiters and instructing Tirion NOT to weaken tests, disable lint rules, modify quality gates, or touch files outside `targetFiles`.
  3. Invoke **Tirion** headlessly through Omega's `SubagentSupervisor` + `CommandSubagentRunner` + `LocalSandbox` (`inheritEnv: false`, passing only Tirion auth/home env, never NightOps `GITHUB_TOKEN`/`SONAR_TOKEN`/Omega LLM keys).
  4. Enforce wall-clock timeout (default 300s) and capture Tirion's session JSON, exit code, stdout/stderr previews, and git `beforeSha` / `afterSha` / unified diff.
  5. **Diff Guard:** Reject patches that modify protected paths (`.github/workflows/**`, `.env*`, `sonar-project.properties`, `package-lock.json` unless explicitly allowed, auth configs), exceed `maxChangedFiles` (default 5), or exceed `maxDiffLines` (default 250).
  6. Commit validated patch to the repair branch (never to `main`) and hand off to Quality Guardian.
- **Output (`RepairPatch`):**
  - `incidentId`, `attempt`, `worktreePath`, `branchName`, `baseCommitSha`, `patchCommitSha`, `changedFiles[]`, `diffStats`, `unifiedDiff`, `tirionSessionId`, `tirionExitCode`, `tirionSummary`.

### Agent 4 — QUALITY GUARDIAN (`quality-guardian`)
- **Inputs:** `SentinelIncident` + `InvestigationPlan` + `RepairPatch` + retry counter (`maxAttempts = 2`).
- **Responsibilities:**
  1. Run independent local verification inside the isolated worktree with a credential-free `LocalSandbox`:
     - `npm run typecheck`
     - `npm run lint`
     - `npm test` (before & after test counts recorded)
     - `npm run build`
  2. Re-verify modified files against protected-path and forbidden-suppression rules (fail if `@ts-ignore`, `eslint-disable`, `NOSONAR`, `.skip()`, or deleted assertions were introduced).
  3. Push the repair branch (never `main`) and idempotently create or reuse a **Draft Pull Request** on GitHub.
  4. Obtain **real SonarQube Cloud analysis** for the proposed code:
     - Poll GitHub Check Runs / SonarQube Compute Engine (`api/ce/task`) and `api/qualitygates/project_status?pullRequest={prNumber}` (or branch/analysisId).
     - Compare open findings before vs. after.
     - **Fail-Closed Rule:** Never substitute the passing `main` branch Quality Gate for the PR/proposed change! If SonarQube analysis is `PENDING`, `ERROR`, `WARN`, timed out, or unavailable on the configured SonarQube Cloud plan, keep the PR as **Draft** (or mark `SONAR_PENDING` / `BLOCKED` / `ESCALATED`).
  5. Only when **all local checks AND SonarQube Quality Gate == `OK`** pass:
     - Mark PR **Ready for Review** (never auto-merge!).
     - Transition incident to `PR_READY`.
  6. On failure: if `attempt < 2`, return structured failure feedback to `repair-engineer` (`RETRY_PENDING`); if `attempt >= 2`, escalate (`ESCALATED`) with full failure evidence.
- **Output (`VerificationVerdict`):**
  - `incidentId`, `attempt`, `checks{typecheck,lint,unitTests,regressionTests,build}`, `testsBefore`, `testsAfter`, `sonarStatus`, `sonarAnalysisId`, `sonarGateUrl`, `sonarFindingsDelta`, `prNumber`, `prUrl`, `prState` (`DRAFT` | `READY` | `NONE`), `verdict` (`VERIFIED_PR_READY` | `RETRY_NEEDED` | `BLOCKED` | `ESCALATED`).

### Agent 5 — MORNING BRIEFING (`morning-briefing`)
- **Inputs:** Shift run summary + all incident records + Evidence Passports + recovery log events (`runs/<run-id>/recovery.jsonl`).
- **Responsibilities:**
  1. Read persisted SQLite incident rows, checkpoints, and recovery events (never invent metrics).
  2. Summarize overnight accomplishments, verified PRs ready for human review, failed/blocked/escalated incidents requiring developer attention, SonarQube metrics, crash recoveries, and exact elapsed shift duration (including honest idle polling windows).
  3. Persist durable lessons into Omega's `SqliteBrainMemoryBackend` (e.g., recurring root causes and verified fix strategies).
  4. Generate:
     - `reports/morning-report.md`
     - `reports/morning-report.json`
     - `reports/morning-report.html` (self-contained dark SRE HTML export)
     - `runs/<run-id>/morning-report.md`

---

## 3. Signature Feature — Evidence Passport Schema (`EvidencePassport`)

Every incident that enters repair/verification produces a deterministic JSON & UI **Evidence Passport** answering all 12 judge/developer questions:

```typescript
export interface EvidencePassport {
  incidentId: string;
  repository: string;
  severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  // 1. What failed?
  whatFailed: {
    category: string;
    workflowName: string;
    workflowRunId: number;
    failedJobName: string;
    sonarIssueKeys: string[];
    summary: string;
  };
  // 2. When did it fail?
  failedAtUtc: string;
  detectedAtUtc: string;
  // 3. What evidence was collected?
  evidenceCollected: {
    logExcerpts: string[];
    referencedFiles: string[];
    sonarSnapshotBefore: { bugs: number; vulnerabilities: number; codeSmells: number; qualityGate: string };
  };
  // 4. What was the probable root cause?
  rootCause: {
    summary: string;
    confidence: "low" | "medium" | "high";
    score: number;
    citations: Array<{ file: string; line?: number; excerpt: string }>;
  };
  // 5. Why was this repair selected?
  repairSelectionRationale: string;
  // 6. What files changed?
  changedFiles: Array<{ path: string; insertions: number; deletions: number }>;
  // 7. What did Tirion generate?
  tirionOutput: {
    sessionId: string;
    beforeCommitSha: string;
    afterCommitSha: string;
    branchName: string;
    unifiedDiff: string;
    summary: string;
  };
  // 8. Which tests failed before the repair?
  testsBefore: { passed: number; failed: number; failedNames: string[] };
  // 9. Which tests passed after the repair?
  testsAfter: { passed: number; failed: number; newlyPassingNames: string[]; buildPassed: boolean; typecheckPassed: boolean; lintPassed: boolean };
  // 10. What did SonarQube report?
  sonarReport: {
    status: "OK" | "ERROR" | "WARN" | "PENDING" | "UNAVAILABLE";
    analysisId: string | null;
    ceTaskId: string | null;
    gateUrl: string | null;
    newIssuesCount: number;
    resolvedIssuesCount: number;
    notes: string;
  };
  // 11. Was the workflow interrupted?
  interruptionHistory: {
    wasInterrupted: boolean;
    recoveryCount: number;
    events: Array<{
      detectedAtUtc: string;
      interruptedStage: string;
      resumedFromCheckpointId: string;
      duplicatesPrevented: string[];
      recoveryDurationMs: number;
    }>;
  };
  // 12. What should the developer review next?
  nextDeveloperAction: {
    humanApprovalStatus: "PENDING_REVIEW" | "APPROVED" | "CHANGES_REQUESTED" | "ESCALATED";
    prNumber: number | null;
    prUrl: string | null;
    prState: "DRAFT" | "READY" | "NONE";
    checklist: string[];
  };
  agentHandoffTimeline: Array<{
    agent: string;
    stage: string;
    startedAtUtc: string;
    endedAtUtc: string;
    checkpointId: string;
    status: string;
  }>;
}
```
