# NightOps AI — Crash Recovery & Durable Workflow Specification

NightOps AI resumes interrupted work from persisted checkpoints and reconciles recorded side effects before retrying. The recovery tests exercise specific failure boundaries with real child-process termination, temporary Git repositories, and controlled integrations. They are not a guarantee against every host failure or a substitute for a recorded Live Shift recovery.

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
| Suite | Boundary and assertions |
|---|---|
| [Two-agent crash](../tests/recovery/two-agent-crash.test.ts) | Kills the worker after Sentinel checkpoints and while the Investigator is pending. Resumes investigation without re-executing Sentinel. |
| [Remediation crash](../tests/recovery/remediation-crash.test.ts) | Kills the worker during Tirion, after the patch commit, during verification, after draft PR creation, during Sonar polling, and after the PR ready mutation. Uses a local Git repository and mock APIs to check checkpoints, reconciliation, and no duplicate external mutations. |
| [Briefing crash](../tests/recovery/briefing-crash.test.ts) | Kills the worker after Morning Briefing publishes artifacts but before shift closeout. Resumes closeout, verifies one final closeout, reuses the same stored lesson ID and content, and leaves existing PR receipts unchanged. This is a shift-level event (`morning-briefing.recovered`), not an incident recovery record. |
| [Repeated crash](../tests/recovery/repeated-crash.test.ts) | Kills the same run during investigation and again after the first patch commit. Checks both recoveries against the original run and checkpoint identities, preserves the existing commit, and verifies no duplicate PR or extra completed agent calls. |
| [State machine](../tests/recovery/state-machine.test.ts) | Unit assertions for legal retries, blocked verification bypasses, and invalid checkpoint fields. This suite does not kill a process. |

**Page 4 — Recovery Timeline.** Live Shift and Demo Sandbox show saved checkpoints and recovery records from their respective stores, including side-effect journal entries when present. In **Replay Shift**, select a recorded run and scrub or use **Jump to Recovery** when a recovery event is available. The view uses original UTC timestamps and only projects recorded checkpoints and recoveries available at that point. Replay does not expose the live SQLite side-effect journal or execute recovery. Shift-level Morning Briefing recovery is visible as a run-log event, not an invented incident timeline entry.

---

## 5. Verified Live Pull-the-Plug Execution Proof (`04431c84-dbbf-48c4-814d-e924c8c1be82`)

On `2026-12-19`, NightOps executed an unmocked end-to-end crash recovery against GitHub and SonarQube Cloud:

1. **Before Interruption (`07:42:40Z`):** `shift:start` processed incident `INC-20261219-c0ea1f9342d51fab` (`5dbf9ee`), self-healed from Attempt 1 -> Attempt 2 (`nightops/fix-inc-20261219-c0ea1f9342d51fab-a2`), pushed `223cb70c29e7cbdb43fda9511bc052d19305e8f2`, opened **Draft PR #2** ([pull/2](https://github.com/2004Pruthvi/nightops-ai/pull/2)), and persisted checkpoint `remediation:INC-20261219-c0ea1f9342d51fab:a2:SONAR_PENDING` while polling SonarQube Cloud.
2. **Abrupt OS Termination (`07:43:26Z`):** Worker process `PID 13824` (and child `22928`) were forcibly killed with `taskkill /F /T /PID 13824`, leaving `shift_runs.status = 'RUNNING'` and `current_stage = 'SONAR_PENDING'` in `.nightops/nightops.sqlite`.
3. **Restart & Zero-Duplicate Reconciliation (`07:44:09Z` → `07:47:40Z`):** `npm run shift:resume` resumed from `remediation:INC-20261219-c0ea1f9342d51fab:a2:SONAR_PENDING`, skipped Sentinel/Investigator/Tirion (`duplicatesPrevented: ["sentinel", "investigator", "tirion"]`), reused **PR #2** via the `side_effect_journal` (`github_draft_pr`), verified SonarCloud PR Quality Gate `OK` (`Analysis 05745b97-0e5a-4209-ba42-847c3132ca61`, CE task `AaKNQ3QQaNQeS-asnMM5`, `100.0%` new coverage), and promoted **PR #2** to Ready for Review (unmerged) in **`97,670 ms`** recovery duration.
4. **Persisted Proof:** Recorded in [recovery.jsonl](../runs/04431c84-dbbf-48c4-814d-e924c8c1be82/recovery.jsonl), [morning-report.md](../runs/04431c84-dbbf-48c4-814d-e924c8c1be82/morning-report.md), and visible interactively on **Page 4 — Recovery Timeline** ([screenshot](screenshots/04-recovery-timeline.png)).
