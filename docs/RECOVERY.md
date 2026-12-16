# NightOps AI — Crash Recovery & Durable Workflow Specification

Crash resilience is NightOps AI's primary engineering guarantee. The system is designed so an abrupt OS termination (`SIGKILL` on Linux/macOS, `TerminateProcess` / `taskkill /F /T` / terminal close on Windows 11) at **any** point in an incident's lifecycle resumes cleanly from saved progress without repeating completed external actions or creating duplicate branches, commits, or pull requests.

---

## 1. Incident Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> DETECTED
    DETECTED --> INVESTIGATING
    INVESTIGATING --> INVESTIGATED
    INVESTIGATING --> ESCALATED: Insufficient evidence / unsafe
    INVESTIGATED --> REPAIR_PLANNED
    INVESTIGATED --> ESCALATED: Not auto-repairable
    REPAIR_PLANNED --> REPAIR_STARTED
    REPAIR_STARTED --> PATCH_CREATED
    REPAIR_STARTED --> RETRY_PENDING: Tirion failed / timeout (<2 retries)
    REPAIR_STARTED --> FAILED: Fatal error / retries exhausted
    PATCH_CREATED --> TESTING
    TESTING --> TESTS_PASSED
    TESTING --> RETRY_PENDING: Tests/lint/typecheck failed (<2 retries)
    TESTING --> ESCALATED: Retries exhausted
    TESTS_PASSED --> SONAR_PENDING: Push branch + Open Draft PR
    SONAR_PENDING --> SONAR_PASSED: Quality Gate == OK
    SONAR_PENDING --> BLOCKED: Sonar unavailable / plan limitation
    SONAR_PENDING --> RETRY_PENDING: Quality Gate == ERROR (<2 retries)
    SONAR_PENDING --> ESCALATED: Quality Gate failed after max retries
    SONAR_PASSED --> PR_READY: Mark Draft PR Ready (NEVER auto-merge)
    PR_READY --> REPORTED
    ESCALATED --> REPORTED
    BLOCKED --> REPORTED
    FAILED --> REPORTED
    RETRY_PENDING --> REPAIR_STARTED
    REPORTED --> COMPLETED
    COMPLETED --> [*]
```

---

## 2. Three-Layer Durability Architecture (Omega + SQLite + External Reconciliation)

### Layer 1: Omega Superstep Checkpointing (`SqliteWorkflowRunStore` + `onEvent`)
Following Omega Cookbook `39-crash-safe-workflow`:
- Every workflow step runs inside `AgentWorkflowRunner` with `SqliteWorkflowRunStore.open(dbPath)`.
- `onEvent` listens synchronously (`await`-ed by the runner **before** starting the next superstep!) for `workflow.checkpointed` events and persists `{ workflowRunId, checkpoint, currentStage, completedStages, attempt }` transactionally into `nightops.sqlite` (`incidents` + `incident_checkpoints` tables).
- On restart (`npm run shift:resume`), `AgentWorkflowRunner.resume(workflow, { input: checkpoint.state.input }, { checkpoint })` skips all completed supersteps and resumes from `checkpoint.nextNodeIds`.

### Layer 2: Step-Level Idempotency Keys & Side-Effect Journal (`SqliteOmegaDurableTaskJournalStore` + `side_effect_journal`)
Because a hard crash can happen **after** an external side effect succeeds (e.g., `git push` or `POST /pulls`) and **before** Omega's `after_superstep` checkpoint is written:
- Every external mutation uses a deterministic idempotency key derived from `incidentId + attempt + operation`:
  - `branch:<incidentId>:a<attempt>` -> `nightops/fix-<incidentId>-a<attempt>`
  - `tirion:<incidentId>:a<attempt>` -> Tirion `--session-id nightops-<incidentId>-a<attempt>`
  - `pr:<incidentId>:a<attempt>` -> PR head branch `nightops/fix-<incidentId>-a<attempt>` + marker `<!-- nightops-idempotency-key: ... -->` in PR body
- Immediately **before** invoking an external side effect, NightOps writes a `STARTED` row in `side_effect_journal` (inside `nightops.sqlite` WAL transaction).
- Immediately **after** the side effect returns, NightOps writes `SUCCEEDED` with the resulting resource identifier (`branchName`, `commitSha`, `prNumber`, `prUrl`, `ceTaskId`).

### Layer 3: Startup External Reconciliation (Closing the Crash Window)
When `shift:resume` (or `shift:start --recover`) detects any incident in a non-terminal state or a `side_effect_journal` entry stuck in `STARTED`:
1. **Reconcile Worktree & Branch (`REPAIR_STARTED` / `PATCH_CREATED`):**
   - Check `git worktree list` and `git rev-parse --verify <branchName>`.
   - If the branch has a committed patch from Tirion (`afterSha !== baseSha`), record `PATCH_CREATED` and skip re-invoking Tirion!
   - If Tirion left uncommitted clean changes or a partial/corrupt worktree, reset uncommitted worktree state cleanly before re-running Tirion for that attempt.
2. **Reconcile GitHub Draft PR (`TESTS_PASSED` / `SONAR_PENDING` / `PR_READY`):**
   - Query `GET /repos/{owner}/{repo}/pulls?head={owner}:{branchName}&state=all`.
   - If a PR already exists for `branchName`, adopt its `prNumber` and `prUrl` into `side_effect_journal` (`SUCCEEDED`) and **do NOT call `POST /pulls` again**! Record `duplicatesPrevented.push("github_create_pr:" + branchName)`.
3. **Reconcile SonarQube Analysis (`SONAR_PENDING`):**
   - Query `GET /api/ce/task?id={ceTaskId}` (or GitHub check runs / `api/qualitygates/project_status?pullRequest={prNumber}`).
   - Resume polling rather than triggering redundant pushes or duplicate PRs.
4. **Record Recovery Event:**
   - Append structured recovery event to SQLite `recovery_events` table and `runs/<run-id>/recovery.jsonl` with `{ interruptedStage, lastCheckpointId, reconciledEffects, duplicatesPrevented, resumedStage, recoveryDurationMs }`.

---

## 3. CLI Commands & Crash-Test Contract

| Command | Behavior |
|---|---|
| `npm run shift:start` | Starts an overnight shift (default 7h / 420m, configurable); automatically checks for unfinished prior shifts/incidents and reconciles before polling. |
| `npm run shift:status` | Prints current/latest shift status, active/pending incidents, last checkpoint per incident, and recovery count from `nightops.sqlite`. |
| `npm run shift:resume` | Loads the latest interrupted shift & non-terminal incident checkpoints, runs external reconciliation, resumes Omega `AgentWorkflowRunner` from saved checkpoints, and records recovery events. |
| `npm run test:recovery` | Executes automated real child-process termination (`SIGKILL` / `taskkill`) tests across multiple workflow stages and verifies zero duplicate PRs/branches, preserved checkpoints, and correct final outcomes. |
| `npm run demo` | Executes an explicitly labeled `DEMO` scenario run (never mixed with `production-shift` 6h+ evidence). |

---

## 4. Automated Crash-Recovery Test Scenarios (`tests/recovery/`)
1. **Kill during `INVESTIGATING`:** Sentinel finished and checkpointed; child killed mid-investigation -> restart resumes at `investigator` without re-polling or duplicating incident ID.
2. **Kill during `REPAIR_STARTED`:** Investigation checkpointed; child killed while Tirion/worktree step runs -> restart reconciles worktree cleanly and resumes repair without recreating incident or re-running Sentinel/Investigator.
3. **Kill immediately after Draft PR creation (`SONAR_PENDING` pre-checkpoint crash):** Child hits fake GitHub `POST /pulls` (which succeeds on server) and is killed *before* saving the post-PR checkpoint -> restart reconciles via `GET /pulls?head=...`, detects the existing PR, adopts `prNumber`, logs `duplicatesPrevented`, and proceeds to SonarQube polling with **exactly 1 PR created**.
4. **Kill during `SONAR_PENDING`:** Draft PR exists; child killed while polling SonarQube -> restart resumes polling SonarQube and promotes PR to Ready without recreating PR or re-running Tirion.
