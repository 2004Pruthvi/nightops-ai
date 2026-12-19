# NightOps AI — Phase 0 Comprehensive Technical Audit

> **Audit Baseline Commit:** `c52cad790f84c1dfb5cf27b803cf9957545944d0` (`main`)
> **Audit Date (UTC):** `2026-12-19`
> **Repository:** `https://github.com/2004Pruthvi/nightops-ai`

---

## 1. Verified Baseline State (`c52cad7`)

- **Git & Cleanliness:** Clean working tree on `main` at commit `c52cad7`; controlled failure test branch `demo/controlled-regression` pushed at commit `5dbf9ee` (`feat(sandbox): add error budget helper (controlled regression demo)`), rebased on `c52cad7` with full branch coverage for `RangeError`.
- **GitHub Actions (Main):** Workflow run `50446299493` completed with conclusion `success` (`typecheck`, `lint`, `test:coverage`, `build`, `SonarSource/sonarqube-scan-action@v7`).
- **GitHub Actions (Controlled Demo Branch `demo/controlled-regression`):** Workflow run `50446664650` completed with conclusion `failure` (`sandbox/deployment-service/tests/metrics.test.ts` failing as intended).
- **SonarQube Cloud (`2004pruthvi_nightops-ai` on `main`):** Quality Gate `OK`, open issues `0`, `main` baseline only (never used to approve unverified PRs).
- **Local Test & Coverage Verification (`npx vitest run --coverage --maxWorkers=1` on `c52cad7`):**
  - **26 / 26** test files passed, **237 / 237** tests passed (including all 5 real OS-kill crash-recovery files in `tests/recovery/`).
  - **Statements:** `87.25%` · **Branches:** `75.41%` · **Functions:** `85.48%` · **Lines:** `91.10%`.
  - Lowest coverage modules identified: `apps/dashboard/src/pages/morning-report-export.ts` (`3.77%` stmts), `apps/api/src/integrations.ts` (`76.19%` stmts / `53.22%` branch), `packages/workflows/src/discovery.ts` (`84.00%` stmts / `59.70%` branch), `packages/workflows/src/scheduler.ts` (`84.37%` stmts), `packages/workflows/src/reconciliation.ts` (`70.62%` branch).
- **Previous Fixes Just Landed on `c52cad7` (via Tirion session `sess_76e39cfe57107f27`):**
  1. `createNightOpsModelProvider` (`packages/agents/src/index.ts`) now wraps cloud providers as well as `ollama:` in Omega `createRetryingModelProvider`.
  2. `createInvestigatorAgent`'s `workspace_read_file` tool prepends exact 1-based line numbers (`N: `) so LLMs corroborate `assessInvestigation` exact-line checks cleanly (live `google:gemini-3.5-flash-lite` probe on `_live_demo_repo` verified `ELIGIBLE`, confidence `0.99`, `metrics.ts:52` + `metrics.test.ts:41` in `20s`).
  3. `NightOpsTriageCoordinator.execute` (`packages/workflows/src/index.ts`) skips empty trailing `after_superstep` checkpoints (`nextNodeIds: []`) left by failed steps and resumes from the last resumable checkpoint (`nextNodeIds.length > 0`).
  4. Isolated `LocalSandbox` + `TirionRepairRunner` smoke test against a temp copy of `metrics.ts` succeeded cleanly (`exitCode: 0`, `succeeded: true`, `1m 51s`).

---

## 2. Root Cause Investigation: 7-Hour Overnight Shift (`6a6eff21-5379-421a-aa54-8021036627b6`)

Inspected artifacts in `runs/6a6eff21-5379-421a-aa54-8021036627b6/`:
- `startedAtUtc`: `2026-12-18T11:56:53.854Z` · `endedAtUtc`: `2026-12-18T18:56:53.873Z` (`25,200,019 ms` = `7.00 hours`).
- Events recorded in `events.jsonl`: `1 shift.started`, `42 IDLE_POLL`, `7 regression.checked` (`5 PASSED`, `2 FAILED` timed out), `1 shift.completed`.

### A. Why All 42 Polls Recorded Zero Agent Actions (`IDLE_POLL`)
1. **Legitimate Healthy Baseline (Primary Cause):** During the entire `11:56–18:56 UTC` window, `2004Pruthvi/nightops-ai` `main` (`8436ff8` -> `f20ca4f`) had **passing GitHub Actions workflows** and **0 open SonarQube issues**.
2. **Strict Trusted-HEAD Admission Boundary:** In `apps/worker/src/index.ts:122`, `admit` enforces `entry.repository === repo && entry.commitSha === head`, and `packages/workflows/src/discovery.ts:56-57` excludes `pull_request` events, forks, and `nightops/*` branches. Any failing workflows on non-`HEAD` commits or feature branches were intentionally excluded.
3. **Observability Gap Found (`P0`):** `scheduler.ts:183` logged only `IDLE_POLL` with `{ durationMs, epochRunId }`, and `poll.source_scanned` recorded only `{ repository, source }`. Neither `events.jsonl` nor the Morning Report recorded **how many workflow runs/jobs/Sonar issues were inspected**, **how many candidates were filtered and why** (`head_mismatch`, `pull_request_event`, `already_processed`, etc.), or `nextCycleAtUtc`.

### B. Why Two Hourly Regression Checks Timed Out After ~121 Seconds
- Exact recorded checks in `runs/6a6eff21-5379-421a-aa54-8021036627b6/summary.json` and `events.jsonl`:
  1. `12:48:15Z`: `53,506 ms` — `PASSED` (`180 passed, 0 failed`)
  2. `13:48:30Z`: `41,964 ms` — `PASSED` (`180 passed, 0 failed`)
  3. `14:49:15Z`: `54,691 ms` — `PASSED` (`180 passed, 0 failed`)
  4. `15:50:53Z`: `121,664 ms` — `FAILED` (`timedOut: true`, `exitCode: 1`, `counts: null`)
  5. `16:51:30Z`: `120,987 ms` — `FAILED` (`timedOut: true`, `exitCode: 1`, `counts: null`)
  6. `17:51:39Z`: `98,456 ms` — `PASSED` (`180 passed, 0 failed`)
  7. `18:51:59Z`: `88,690 ms` — `PASSED` (`180 passed, 0 failed`)
- **Proven Root Cause:** `apps/worker/src/index.ts:133` hard-coded `timeoutMs: 120_000` for `SandboxVerificationRunner` running 180 tests across 14 Vitest files (`tests/unit`, `tests/recovery/state-machine.test.ts`, `sandbox/deployment-service/tests`) including heavy `jsdom` + JSX/TSX compilation transforms (`maxWorkers: 2` in `vitest.config.mts`). Under idle host CPU/disk conditions, the suite took `42–55s`; under concurrent host activity later in the run (`15:50–18:51 UTC`), execution stretched to `89–98s` and twice crossed the brittle `120,000 ms` limit (`~121s` = `120s` kill + Windows process tree cleanup).
- **Reporting Gap Found (`P0`):** `packages/reporting/src/index.ts` and `render.ts` completely ignored polling totals, monitored repositories, and `regressionChecks`, so `runs/6a6eff21-5379-421a-aa54-8021036627b6/morning-report.md` showed `_None recorded._` across every section and **failed to alert the human to the 2 regression timeouts**!

---

## 3. Codebase & Rubric Gap Summary (Strict P0 / P1 / P2 / P3)

| Priority | Finding | Location(s) | Impact |
|---|---|---|---|
| **P0-1** | **No completed live E2E remediation + Ready PR + live crash-recovery artifact yet** (`6a6eff21` stayed idle) | `runs/`, GitHub PRs, `.nightops/nightops.sqlite` | Directly limits Tirion+Omega Tie-Breaker (`13 -> 19-20/20`) and Omega/Tirion runtime proof |
| **P0-2** | **Sparse polling & regression diagnostics in logs + hardcoded `120s` regression timeout** | `packages/workflows/src/{discovery,scheduler}.ts`, `apps/worker/src/index.ts` | Cannot tell *why* polls were idle/skipped; `120s` ceiling caused 2 avoidable timeouts on Windows |
| **P0-3** | **Morning Report omits monitoring health, poll metrics, and regression timeouts** | `packages/shared/src/reporting.ts`, `packages/reporting/src/{index,render}.ts`, `apps/dashboard/src/pages/MorningReportPage.tsx` | Idle shifts (like `6a6eff21`) look empty (`_None recorded._`) and hide `2` regression timeouts |
| **P1-1** | **Surface measured stage timings, repair rationale, attempt comparison, & memory reuse cleanly in UI & Passport tabs** | `apps/dashboard/src/components/IncidentInvestigation.tsx`, `apps/dashboard/src/pages/RecoveryTimelinePage.tsx`, `apps/api/src/poll-telemetry.ts` | Strengthens differentiators, judge clarity, and Recovery before/interruption/restart/result narrative |
| **P1-2** | **Clarify `MorningReportPage` measured outcomes vs configurable time calculator + print CSS** | `apps/dashboard/src/pages/MorningReportPage.tsx`, CSS / `render.ts` | Ensures Best Morning Report bonus readiness with honest measured durations & PDF export |
| **P1-3** | **Coverage gaps on `morning-report-export.ts` (`3.77%`), `discovery.ts` (`59.7%` branch), `integrations.ts` (`76.2%`)** | `tests/unit/`, `tests/integration/` | Lifts core & UI coverage rigorously without manipulating exclusions |
| **P2-1** | **Stale documentation & missing judge/demo/Q&A/review pack** | `README.md`, `TASKS.md`, `docs/*` | Brings repository presentation to submission standard (`FINAL_DEMO_SCRIPT.md`, `JUDGE_QA.md`, `FINAL_JUDGES_REVIEW.md`, etc.) |
| **P3-1** | Multi-repo parallel queue sharding & Docker cloud deployment guides | Future roadmap in `README.md` | Explicitly scoped out of hackathon MVP to preserve simplicity |
