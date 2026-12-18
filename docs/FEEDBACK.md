# NightOps AI — Honest Feedback for Sonar (Tirion & SonarQube) & Future AGI (Omega)

This document separates **directly observed behavior** during NightOps AI development (Phases 0–9) from **actionable product improvement suggestions**, plus a placeholder section reserved strictly for genuine observations from the `>= 6`-hour live unattended overnight shift.

---

## 1. Sonar — Tirion (`tirion.exe` `v0.4.0.980`) & SonarQube Cloud

### Directly Observed Behavior (What Worked Well)
- **Headless Session Continuity (`--prompt` & `--resume`):** When large implementation passes (`Phase 8`, `Phase 9`) exceeded single `--timeout` windows, `tirion.exe --resume <sessionId>` preserved workspace context and picked up cleanly from the interrupted step without restarting from scratch.
- **Multi-Package Architectural Adherence:** Given strict prompts with explicit repository boundaries, Tirion generated idiomatic strict-TypeScript code across npm workspaces, maintained shallow modular file splits (`apps/api/src/*.ts` under ~115 lines), preserved existing public contracts (`GET /health`), and diagnosed real Linux CI vs Windows differences when fed exact error logs.
- **Real Issue Discovery & Fix Cycle with SonarQube Cloud:** Across Phases 2, 3, 4, and 9, SonarQube Cloud caught real defects and code smells (`typescript:S2871` unsafe `Array.prototype.sort` comparators in `release-summary.ts` and `packages/agents/src/index.ts`, ReDoS regex smell `S5852` in `workflows/src/index.ts`, `Number.NaN` in `github.ts`, and `typescript:S6845` non-interactive `tabIndex` in Dashboard components), and Tirion resolved every single finding without suppression hacks (`0` `NOSONAR`, `0` `@ts-ignore`, `0` open issues on `main`).

### Observed Friction & Constraints
- **Organization Vortex Plan Requirement (`tirion vortex setup`):** On our SonarQube Cloud Free organization (`2004pruthvi`), interactive setup failed with `Vortex is not enabled for organization '2004pruthvi'`, keeping `tirion vortex status --json` at `"phase": "disabled"`. NightOps worked around this cleanly by querying SonarQube Cloud Web API (`ce/task`, `qualitygates/project_status`, `issues/search`) alongside CI scans.
- **Windows Headless Sandbox Handling:** Running compound npm/Vitest verification inside headless `tirion.exe` on Windows required `--shell-sandbox off` cleanly scoped at invocation so Node child processes (`git worktree`, `npm`, Playwright Chromium) could resolve paths normally.
- **Timeout Cancellation Telemetry:** When a headless build run hit `--timeout` while waiting on a long `vitest` background command, child test logs were summarized compactly rather than streaming the last 20 failing lines inline in the final timeout exit message.

### Suggested Improvements for Sonar
1. **Free / Hackathon Org Support for Vortex Diagnostics:** Expose read-only Vortex rule guidance / quality-gate status checks for open-source and hackathon projects on SonarCloud Free orgs so agentic tools can run pre-PR Vortex verification seamlessly.
2. **Timeout Summary Tail:** On CLI timeout cancellation, emit the last ~30 lines of any still-running background shell command alongside the `--resume <sessionId>` hint so automated orchestrators know immediately whether it was building or stuck.

---

## 2. Future AGI — Omega (`@future-agi/omega-core`, `omega-sdk`, `omega-memory` `1.4.2`)

### Directly Observed Behavior (What Worked Well)
- **Real Crash-Resilient Workflow Primitives:** `defineWorkflow`, `AgentWorkflowRunner`, `SqliteWorkflowRunStore`, `SqliteOmegaDurableTaskJournalStore`, `DurableRunController`, and `DurableRunDueTaskScheduler` persisted checkpoints atomically into SQLite (via Node 22+ `node:sqlite`) and enabled true OS process termination (`SIGKILL` / `taskkill /F /T`) recovery across 6 distinct crash boundaries (`INVESTIGATING`, `tirion`, `commit`, `verification`, `draft`, `ready`).
- **Deterministic Offline Testing (`scriptedModel`):** Having `@future-agi/omega-core/testing` `scriptedModel` allowed us to test all 5 agents, retry exhaustion, Escalation rules, and multi-process OS crash recovery deterministically in Vitest with zero token burn.
- **Credential-Isolated Process Execution (`LocalSandbox` + `SubagentSupervisor`):** Wrapping both untrusted repo checks and Tirion CLI repairs inside `LocalSandbox({ inheritEnv: false })` cleanly prevented `GITHUB_TOKEN`, `SONAR_TOKEN`, and LLM keys from leaking into test/agent child processes.
- **Built-in Living Memory (`SqliteBrainMemoryBackend`) & Guardrails (`secretsCheck`):** Memory entries, tag associations, and input/output secret redaction integrated directly into agent flows without needing external databases.

### Observed Friction & Subtle Edge Cases Encountered
- **Windows `npm 11` Config Isolation Gotcha in `LocalSandbox`:** Passing `NPM_CONFIG_USERCONFIG: 'NUL'` and `NPM_CONFIG_GLOBALCONFIG: 'NUL'` inside `LocalSandbox({ inheritEnv: false })` caused npm 11 on Windows to crash in ~1s with `double-loading config "<cwd>\NUL" as "global", previously loaded as "user"`. Workaround: create two distinct 0-byte temp `.npmrc` files (`user.npmrc` and `global.npmrc`) per run.
- **Case Sensitivity in Memory Tag Associations:** Stored tag lookups in `SqliteBrainMemoryBackend` needed an explicit case-normalized wrapper in [memory-store.ts](file:///C:/Users/pruth/.gemini/antigravity/scratch/nightops-ai/packages/persistence/src/memory-store.ts) so mixed-case CI failure tags match past lessons reliably (`assoc_edges` weight `2` verified).
- **Vitest `jsdom` + `node:sqlite` Client Bundling Trap:** When client UI tests (`// @vitest-environment jsdom`) imported shared test fixtures that transitively loaded `NightOpsDatabase` (`node:sqlite`), Vite's browser resolver rejected `node:sqlite` on clean checkouts prior to `tsc -b`. Resolved cleanly by separating pure TypeScript DTO fixtures (`dashboard-fixture.ts`) from SQLite integration tests (`api-server.test.ts`).

### Suggested Improvements for Future AGI
1. **Windows-Safe `LocalSandbox` Recipe/Defaults:** Document or provide a helper in `@future-agi/omega-core` for isolating `npm`/`git` config environment variables cleanly across Windows (`win32`) and POSIX without `NUL` path collisions.
2. **Built-in Case-Insensitive Tag Normalization in `SqliteBrainMemoryBackend`:** Add an optional flag (or default normalization) for lesson/entity tag matching.
3. **Separate Client Type Exports from `node:sqlite` Persistence Bundles:** Ship browser-safe schema/DTO type entrypoints alongside Node persistence stores for monorepo UI test ergonomic support.

---

## 3. Genuine >= 6-Hour Overnight Shift Field Notes *(To Be Filled After Live Run)*

- **Shift Run ID:** `<pending — fill after npm run shift:start completes>`
- **Actual Duration & Model Used:** `<pending — e.g. 7h 0m with ollama:qwen2.5-coder:3b (OLLAMA_NUM_CTX=4096) or gemini-2.5-flash>`
- **Observed Live Behavior (polling, memory usage, LLM JSON compliance, Tirion repair duration, crash resume):** `<fill honestly with observed timings and issues after run>`
