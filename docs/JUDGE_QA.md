# NightOps AI — Deep Judge Q&A (42 Verified Technical Answers)

> Every answer below is grounded directly in verified codebase modules, tests, and persisted execution records (`6a6eff21-5379-421a-aa54-8021036627b6` and `04431c84-dbbf-48c4-814d-e924c8c1be82`).

---

## A. Architecture & Future AGI Omega (1–10)

1. **Why use Future AGI Omega (`@future-agi/omega-core` `1.4.2`) instead of a custom loop?**
   Omega provides typed agent contracts (`agent`, `tool`, strict JSON output schemas), workflow checkpoint graphs (`defineWorkflow`, `AgentWorkflowRunner`, `SqliteWorkflowRunStore`), durable tool journaling (`SqliteOmegaDurableTaskJournalStore`), scheduled durable execution (`DurableRunController`, `DurableRunDueTaskScheduler`), `SubagentSupervisor` / `LocalSandbox`, guardrails (`secretsCheck`), and graph memory (`SqliteBrainMemoryBackend`) in `packages/agents/src/`, `packages/workflows/src/`, and `packages/persistence/src/`.

2. **How are the 5 Omega agents separated in responsibility and schemas?**
   - **Sentinel:** Deduplicates CI/SonarQube findings into `SentinelIncidentSchema` (`packages/agents/src/index.ts`).
   - **Investigator:** Produces `InvestigationPlanSchema` (`packages/agents/src/index.ts`), corroborated deterministically against workspace source lines by `assessInvestigation` (`packages/agents/src/assessment.ts`).
   - **Repair Engineer:** Prepares repair prompt data and invokes Tirion via `TirionRepairRunner` inside a `git worktree` (`packages/agents/src/remediation.ts`, `packages/workflows/src/remediation.ts`).
   - **Quality Guardian:** Evaluates local checks and PR-specific SonarQube gate via `evaluateVerificationGate` + `createQualityGuardianAgent` (`packages/agents/src/remediation.ts`).
   - **Morning Briefing:** Compiles `MorningReport`, stores `NightOpsLessonMemory` lessons, and generates 12-question `EvidencePassport` artifacts (`packages/agents/src/morning-briefing.ts`, `packages/reporting/src/index.ts`).

3. **Can an LLM hallucinate a line citation or repair target and sneak into Tirion?**
   No. `assessInvestigation` (`packages/agents/src/assessment.ts:45-56`) reads the actual workspace file lines locally and verifies that every `evidenceCitations` `{ file, line, excerpt }` matches real 1-based line text on disk (`sourceLine?.includes(excerpt)`) and covers every `targetFiles` entry. Mismatches force `ESCALATE`.

4. **How did you solve the live TypeScript ESM `.js` import probe bug without weakening security?**
   In `packages/agents/src/index.ts`, when `readWorkspaceFile` fails with `ENOENT` on a path passing `isSafeWorkspacePath(path)` whose `.js`/`.jsx`/`.mjs`/`.cjs` extension resolves to a valid readable `.ts`/`.tsx`/`.mts`/`.cts` sibling, `workspace_read_file` returns a sanitized hint directing the LLM to read the `.ts` path instead of throwing `toolFailed`. Traversal (`../outside.ts`), `.env`, junctions into protected dirs, and genuinely missing files still throw and trigger escalation (`tests/integration/triage-workflow.test.ts`).

5. **Does NightOps use Omega Living Memory cleanly without polluting live shifts with demo data?**
   Yes. `NightOpsLessonMemory` (`packages/persistence/src/memory-store.ts`) wraps `SqliteBrainMemoryBackend` with explicit `mode: 'SHIFT' | 'DEMO'` filtering in `recallSimilarLessons`, deterministic lesson IDs (via `reinforce` for crash idempotency), case-insensitive tag associations (`assoc_edges`), and `redactSecrets` sanitization. Wait-free recall verification is covered in `tests/unit/memory-passport-reporting.test.ts` and `tests/integration/five-agent-pipeline.test.ts`, and live run `04431c84` wrote `lesson-a75f9df2...` (`Outcome: PR_READY`) into `.nightops/nightops.sqlite.lessons.sqlite`.

6. **How do cloud retries work if Gemini or OpenAI returns a transient error?**
   `createNightOpsModelProvider` (`packages/agents/src/index.ts`) wraps both cloud providers (`createProviderFromModel`) and native `ollama:` chat transports in Omega's `createRetryingModelProvider` (`isRetryingModelProvider(provider) === true` verified in `tests/integration/triage-workflow.test.ts`).

7. **How is the 7-hour scheduler built on Omega primitives rather than plain `setInterval`?**
   `NightOpsShiftScheduler` (`packages/workflows/src/scheduler.ts`) uses `DurableRunController`, `DurableRunDueTaskScheduler`, `planOmegaDurableTaskSchedule`, and `runDueOmegaDurableTaskSchedules` persisted in `omega_durable_runs`, with 10s heartbeats and `staleMs = 30_000` stale-claim recovery.

8. **Why do deterministic Vitest tests pass without calling external LLMs?**
   `@future-agi/omega-core/testing` provides `scriptedModel`, used in `tests/integration/` and `tests/recovery/` to test exact multi-turn tool calls, malformed JSON fences, low confidence escalation, and real OS process kills deterministically.

9. **Can Morning Briefing crash after writing artifacts and corrupt memory or duplicate reports?**
   No. `tests/recovery/briefing-crash.test.ts` kills the process right after Morning Briefing writes artifacts before closeout; on resume, `NightOpsLessonMemory.rememberIncidentLesson` hits `backend.reinforce(id)` rather than duplicating memory entries, reuses existing PR state, and logs `morning-briefing.recovered`.

10. **What proves the five agents actually ran in live mode?**
    `runs/04431c84-dbbf-48c4-814d-e924c8c1be82/summary.json` records `agentActions: 5` across `agent_runs`, `events.jsonl`, and `incidents/INC-20261219-c0ea1f9342d51fab.json` with exact UTC start/end durations, checkpoints, and Passport entries.

---

## B. Sonar Tirion & SonarQube Cloud (11–20)

11. **Was Tirion genuinely used to build NightOps AI as well as to fix runtime bugs?**
    Yes. Every package, workflow, API module, dashboard screen, and test suite was implemented and debugged via headless `tirion.exe` (`docs/TIRION_PROMPTS.md`, session IDs recorded in `docs/JUDGING.md`), including resolving real SonarCloud CI findings (`S2871`, `S5852`, `Number.NaN`, `S6845`) and post-audit live fixes (`sess_ed151f21`, `sess_aa4cd3a0`, `sess_ea9688ca`, `sess_a3ffc31c`, `sess_55c9d5cb`, `sess_8e9e06e2`).

12. **How does Omega invoke Tirion at runtime during autonomous remediation?**
    `TirionRepairRunner` (`packages/integrations/src/tirion-runner.ts`) spawns `tirion.exe` through Omega `SubagentSupervisor` + `CommandSubagentRunner` + `LocalSandbox` inside the isolated repair `git worktree`, passing untrusted repo evidence inside explicit `<untrusted_repository_data>` delimiters (`buildRepairPromptData`).

13. **What credentials can Tirion access while generating a repair patch?**
    None of NightOps' host credentials. `LocalSandbox({ inheritEnv: false })` strips `GITHUB_TOKEN`, `SONAR_TOKEN`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, and `OPENROUTER_API_KEY`, injecting only Tirion's isolated `TIRION_HOME` / `LOCALAPPDATA` runtime config directory.

14. **Why is Tirion Vortex marked disabled on `2004pruthvi`, and how does SonarQube verification work instead?**
    `tirion vortex status --json` reported `"phase": "disabled"` because org-level Vortex is not enabled on SonarQube Cloud Free org `2004pruthvi`. Instead of claiming unsupported Vortex results, NightOps uses GitHub Actions `SonarSource/sonarqube-scan-action@v7` + `SonarQubeClient` (`packages/integrations/src/sonarqube.ts`) querying SonarCloud Web APIs directly (`DECISIONS.md`).

15. **What live SonarCloud API quirks did you uncover and fix during PR verification?**
    Two critical real-world behaviors absent from synthetic mocks: (a) on `sonarcloud.io`, `api/project_analyses/search?pullRequest=N` ignores `pullRequest` and returns main-branch analyses only; we updated `getAnalysisRevision` to correlate `ce/component` (`pullRequest` + `executedAt`/`submittedAt`) against `project_pull_requests/list`; (b) `api/qualitygates/project_status` includes extra condition keys (`comparator`, `periodIndex`) rejected by strict Zod schemas; `gateCondition` now parses non-strictly and strips extra keys before building `SonarReportSchema` (`packages/integrations/src/sonarqube.ts`).

16. **Can a passing `main` branch Quality Gate ever approve an untested PR?**
    Never. `getQualityGateStatus` strictly requires exactly one of `pullRequest`, `branch`, or `analysisId` (`tests/unit/sonarqube-client.test.ts`), and `pollPullRequestGate` requires a non-empty queue, `status === 'SUCCESS'`, matching commit SHA (`afterCommitSha` or PR `merge_commit_sha`), and `projectStatus.status === 'OK'`.

17. **What happens if SonarQube returns `PENDING`, `WARN`, `ERROR`, `NONE`, HTTP 401/403, or malformed JSON?**
    It fails closed (`BLOCKED` or bounded `RETRY_PENDING` <= 2 retries -> `ESCALATED`), never promotes Draft PRs (`tests/integration/resilience-edge-cases.test.ts`), and preserves the Draft PR / feedback inside the Evidence Passport.

18. **What anti-cheat guards prevent Tirion from weakening tests or disabling lint to pass checks?**
    `DiffGuard` (`packages/integrations/src/diff-guard.ts`) inspects diffs and rejects additions containing `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable`, `NOSONAR`, `.skip(`, `.only(`, protected paths (`.github/**`, `.env*`, lockfiles, `sonar-project.properties`, credential patterns), or diffs exceeding configurable file/line budgets.

19. **Show real proof of Tirion + SonarQube working together end-to-end.**
    In live run `04431c84-dbbf-48c4-814d-e924c8c1be82`, Omega detected CI run `50446664650` (`demo/controlled-regression`), Tirion (`subagent_session_979a5ed3-dd6c-454e-b754-24106737a292`) patched `sandbox/deployment-service/src/metrics.ts:52` (`+1/-1`), tests went from `224 passed, 2 failed` -> `238 passed, 0 failed`, and **SonarCloud PR #2** passed with `Analysis 05745b97-0e5a-4209-ba42-847c3132ca61`, `100.0%` new coverage, and `0` issues before marking PR #2 Ready for Review.

20. **Does NightOps ever automatically merge PR #2 or push directly to `main`?**
    No. `GitHubClient` (`packages/integrations/src/github.ts`) has zero merge endpoints (`git-worktree.ts` rejects repair branches outside `nightops/fix-*` and refuses to push or run when primary checkout is on a repair branch). [PR #2](https://github.com/2004Pruthvi/nightops-ai/pull/2) remains `open` and unmerged awaiting human review.

---

## C. Crash Recovery & Six-Hour Execution (21–32)

21. **How did you prove crash recovery works in real life, not just simulated exceptions?**
    Both automatically and live: (a) `tests/recovery/` (`two-agent-crash.test.ts`, `remediation-crash.test.ts`, `briefing-crash.test.ts`, `repeated-crash.test.ts`) spawn real Node child processes and terminate them via OS `taskkill /F /T` (Windows) / `SIGKILL` (Linux) across every crash point (`INVESTIGATING`, `tirion`, `commit`, `verification`, `draft`, `sonar`, `ready`, `briefing`), and (b) in live run `04431c84`, we terminated worker PID `13824` via `taskkill /F /T /PID 13824` mid-`SONAR_PENDING` with Draft PR #2 open, then ran `npm run shift:resume`.

22. **What happens if a crash occurs *immediately after* `POST /repos/.../pulls` creates a Draft PR on GitHub, *before* the checkpoint commits to SQLite?**
    `NightOpsRemediationCoordinator.draft` writes a `STARTED` row in `side_effect_journal` BEFORE calling `github.createOrReuseDraftPullRequest`, embeds an idempotency marker in the PR body, and on resume `findPullRequestByBranch` adopts the existing PR number/URL rather than calling `POST /pulls` twice (`tests/integration/resilience-edge-cases.test.ts:1` & `tests/recovery/remediation-crash.test.ts`).

23. **What exact recovery telemetry came from live crash `04431c84`?**
    Captured in `runs/04431c84-dbbf-48c4-814d-e924c8c1be82/recovery.jsonl`: interrupted at `SONAR_PENDING` (`07:43:26Z`), resumed checkpoint `remediation:INC-20261219-c0ea1f9342d51fab:a2:SONAR_PENDING`, `resumedStage: "PR_READY"`, `duplicatesPrevented: ["sentinel", "investigator", "tirion"]`, `recoveryDurationMs: 97670`, reusing PR `#2`.

24. **Why did live run `04431c84` show Attempt 1 failing and Attempt 2 succeeding?**
    Because a prior closed test run left local branch `nightops/fix-inc-20261219-c0ea1f9342d51fab-a1` in the scratch clone's git refs. Attempt 1 failed `git_worktree_branch` cleanly without mutating the repo, automatically transitioned `REPAIR_STARTED -> RETRY_PENDING -> REPAIR_STARTED (Attempt 2)`, created `...-a2`, and succeeded—demonstrating bounded automatic retry live.

25. **Why did all 42 polls in the 7-hour run (`6a6eff21`) stay `IDLE_POLL`?**
    Forensic audit (`docs/FINAL_AUDIT.md`) proved two legitimate reasons: (a) `2004Pruthvi/nightops-ai` `main` remained 100% green (`0` open SonarQube issues, passing CI runs) throughout `11:56–18:56 UTC` on Dec 18; (b) strict admission (`entry.repository === repo && entry.commitSha === head`) ignores PR/branch runs. To eliminate ambiguity between healthy idleness and blind monitoring, Pass 1 added `DiscoveryTelemetry` (`workflowsInspected`, `jobsInspected`, `sonarIssuesExamined`, `ignoredReasons`).

26. **What caused the two `~121s` regression timeouts in `6a6eff21`, and how did you fix them?**
    The earlier worker hardcoded `timeoutMs: 120_000 ms` on a 14-file Vitest subset (`180` tests including `jsdom` React suite). Under Windows CPU/RAM contention (`7.7 GB` host), two hourly checks crossed `120s` (`121,664 ms` and `120,987 ms`). We made the deadline configurable (`NIGHTOPS_REGRESSION_TIMEOUT_MS=240000`, `packages/shared/src/config.ts`), classified `TIMEOUT` vs `TEST_FAILURE` (`failureKind` + redacted `diagnosticTail`), and surfaced timeouts cleanly in Morning Reports instead of silently showing empty sections.

27. **Why do the closeout regression checks on `04431c84` show `TEST_FAILURE` on `metrics.test.ts` while PR #2 shows `238 passed, 0 failed`?**
    Because the live shift intentionally monitored a primary checkout positioned on the controlled broken branch `demo/controlled-regression` (`5dbf9ee`), while Tirion applied and tested the fix inside an isolated worktree (`...-a2`) pushed to PR `#2` (leaving `demo/controlled-regression` intact and unmerged!). The closeout regression check ran on the untouched primary checkout and honestly reported the remaining unmerged bug there (`193 passed, 1 failed`).

28. **How does `npm run validate:run` verify that a 6-hour log wasn't forged or accelerated?**
    `validateRunEvidence` (`packages/reporting/src/evidence-validator.ts`) rejects symlinks/non-regular files, rejects `DEMO` runs by default, checks monotonic non-decreasing UTC timestamps across `events.jsonl`, verifies matching `shift.started` and closeout records, validates secret redaction, checks poll consistency, and computes true elapsed duration directly from log boundaries (`6a6eff21` = `25,200,019 ms` = `7.00h`).

29. **What happened when `shift:status` ran immediately after `taskkill`?**
    Because `taskkill /F /T` killed PID `13824` before cleanup handlers could run, `latestShift.status` remained `'RUNNING'` in SQLite and `current_stage` remained `'SONAR_PENDING'` with `pr_number: 2`. `shift:resume` automatically detected the incomplete shift run and expired durable poll claim (`staleMs = 30_000`) and recovered cleanly.

30. **Why did `04431c84` show `0.40 / 6 hours` in Live Mode rather than claiming 6 hours?**
    Because `04431c84` was a ~24-minute live E2E remediation + crash-recovery shift (`07:23:37Z`–`07:47:40Z`), whereas `6a6eff21` is the separate 7.00-hour unattended endurance run. NightOps never merges durations or relaxes the 6-hour validator rule; Replay Shift validates `6a6eff21` (`7.00 / 6 hours · Evidence validated`) separately.

31. **What prevents a user or agent from deleting/editing `runs/6a6eff21...` logs for UI enrichment?**
    For legacy runs lacking `DiscoveryTelemetry`, `apps/api/src/poll-telemetry.ts` & `reports.ts` enrich display metrics **read-only in memory** without mutating `runs/6a6eff21-5379-421a-aa54-8021036627b6/*` on disk, preserving its SHA/timestamp audit trail (`npm run validate:run` still returns exit `0`).

32. **Can a paused shift be stopped cleanly without losing checkpoints?**
    Yes. Writing `PAUSED` or `STOPPED` via `/api/control` triggers clean checkpoint flushing in `NightOpsShiftScheduler` (`scheduler.ts:129-135`, verified in `tests/unit/scheduler-evidence.test.ts`).

---

## D. Security, UI, Testing & Hackathon Compliance (33–42)

33. **Is `LocalSandbox` a container or OS VM sandbox?**
    No, and `docs/SECURITY.md` explicitly avoids overclaiming that. `LocalSandbox` strips inherited credentials (`inheritEnv: false`), isolates working directories via Git worktrees + temporary `.npmrc` configs, enforces execution timeouts (`480_000 ms`), and applies bounded output caps, while host OS kernel isolation relies on running NightOps inside Docker (`docker-compose.yml` provided) or a dedicated least-privilege VM/user.

34. **How do you defend against prompt injection hidden inside repository code or CI logs?**
    Untrusted inputs, log snippets, file reads, git diffs, and recalled memories are sanitized (`redactSecrets`) and wrapped in `<untrusted_repository_data ... trust="none">` delimiters via `sanitizeForPrompt` (`packages/shared/src/redaction.ts`), while deterministic TypeScript guards (`isSafeWorkspacePath`, `assessInvestigation`, `DiffGuard`, `evaluateVerificationGate`) enforce all path, citation, test, and SonarQube decisions outside the LLM.

35. **How does the Evidence Passport avoid fake "98% AI confidence" scores?**
    Look at `docs/screenshots/03-incident-explorer-passport.png`: the header displays `9/12 Verified Facts` (strictly counting verified non-AI fields backed by logs/commits/tests/SonarQube) and tags Q4 root cause & Q5 selection rationale explicitly as `AI Assessment`, Q12 pending decision as `Human Decision` / `AI Assessment`, and missing fields as `Missing Evidence` (`docs/EVIDENCE.md`).

36. **Why does the Morning Report show an "Optional What-If Calculator" for time saved?**
    NightOps refuses to invent synthetic productivity or ROI numbers (`docs/TESTING.md`). The optional calculator lets a user adjust an explicit assumption (`minutes per verified repair`, default 60) with the formula visibly printed next to `"Assumption Only — Not Measured Savings"`.

37. **Does clicking "Approve Ready for Human Merge" in Incident Explorer merge the GitHub PR?**
    No. `apps/api/src/approval.ts` records a local human decision (`APPROVED`, `CHANGES_REQUESTED`, `ESCALATED`) inside SQLite + `events.jsonl` only. Merging remains strictly manual in GitHub.

38. **What happens on the dashboard if `Mode = Replay Shift` or `Demo Sandbox`?**
    - **Replay Shift** projects persisted files read-only (`Play`, `Pause`, `1x–50x`, `Jump to` milestones, scrubber) using original UTC timestamps; all write/control actions (`Pause`, `Stop`, human approval) are disabled/rejected (`tests/e2e/dashboard.spec.ts`).
    - **Demo Sandbox** operates inside isolated temporary stores (`apps/api/src/demo-sandbox.ts`) labeled `DEMO MODE · SIMULATED SANDBOX` and never touches `.nightops/nightops.sqlite` or `runs/`.

39. **Why do local Vitest coverage numbers (`88.32%` stmts / `91.94%` lines) differ slightly from SonarCloud (`82.7%` new coverage / `82.9%` overall coverage)?**
    SonarCloud analyzes source files included by `sonar-project.properties` under CI Linux execution (`ubuntu-latest`, using `coverage/lcov.info` where lines without executable hits or different branch lines are calculated via Sonar's coverage formula), whereas Vitest V8 measures all non-test TS/TSX workspace modules directly (`vitest.config.mts`). Both exceed 82% cleanly without excluded core logic.

40. **Were all dashboard responsive layouts and console/network checks actually verified in a browser?**
    Yes. `npm run test:e2e -- --workers=1` passed all **8/8 Playwright Chromium tests** (`1920x1080`, `1366x768`, `1280x720`, `768x1024`, `390x844`), and live Playwright capture against `http://127.0.0.1:4310` verified **0 console errors**, **0 HTTP >=400 responses**, **0px overflow** (`1440/1440` desktop, `390/390` mobile), and updated all 7 screenshots (`docs/screenshots/01..07.png`).

41. **Why wasn't a fresh live screenshot captured via Chrome DevTools MCP directly?**
    `chrome://inspect/#remote-debugging` (`DevToolsActivePort`) was not open on the host desktop during the run, so per safety guidelines we did not modify Chrome startup flags and instead performed automated visual verification and screenshot capture via Playwright Chromium and inspected every rendered PNG directly.

42. **What single item remains before submitting NightOps AI on the hackathon portal?**
    Recording and uploading the `<= 3`-minute demo video following `docs/FINAL_DEMO_SCRIPT.md` + pasting its URL into `docs/SUBMISSION.md`, pushing local `main` updates (after explicit authorization), and submitting the Sonar/Omega feedback form (`docs/FEEDBACK.md`).
