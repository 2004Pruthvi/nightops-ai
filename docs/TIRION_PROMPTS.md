# NightOps AI — Sequential Implementation Prompts for Tirion

> **Compliance Rule:** Per WeMakeDevs NIGHT SHIFT rules, **Tirion** performs all substantive code generation, implementation, tests, dashboard UI, and SonarQube issue fixes. Antigravity acts as architect, planner, coordinator, and QA reviewer.

---

## Confirmed Workspace Configuration

- **GitHub Repository:** `2004Pruthvi/nightops-ai` (public, `main` branch)
- **SonarQube Cloud Organization:** `2004pruthvi`
- **SonarQube Cloud Project Key:** `2004pruthvi_nightops-ai`
- **SonarQube Plan Note:** Free plan (`main` + PR analysis + Web API enabled; Sonar Vortex is not provisioned on Free org `2004pruthvi`, so `Use Vortex` stays off and Quality Guardian enforces CI/Web API verification directly)
- **Omega LLM Provider:** Local Ollama (`ollama:qwen2.5-coder:7b` via native Ollama provider, configurable via `NIGHTOPS_OMEGA_MODEL` to any cloud/local vendor)
- **Tirion Execution Mode:** Mode A (Headless CLI coordinated by Antigravity)

---

## Phase 2 Prompt — Scaffold Monorepo, CI, Sonar Config & Sample Target Service

Executed via `tirion.exe -C C:\Users\pruth\.gemini\antigravity\scratch\nightops-ai --mode build --access workspace --prompt-permission-mode allow-and-record --allow-network --format result-json --result-file .tirion/phase-2-result.json --timeout 900 --prompt @.tirion/prompts/phase-2.txt`:

```text
Read TASKS.md, DECISIONS.md, docs/ARCHITECTURE.md, docs/AGENTS.md, docs/RECOVERY.md, docs/SECURITY.md, and docs/JUDGING.md completely before editing anything.

Implement PHASE 2 only: scaffold the NightOps AI npm-workspaces TypeScript monorepo, CI/SonarQube configuration, and the sandbox target application (`sandbox/deployment-service`).

Strict technical requirements:
1. Root configuration:
   - `package.json`: `"name": "nightops-ai"`, `"private": true`, `"type": "module"`, `"engines": { "node": ">=22.18.0" }`, npm workspaces `["apps/*", "packages/*", "sandbox/*"]`.
   - Install official Future AGI Omega packages under the `@future-agi` namespace ONLY (`@future-agi/omega-core@^1.4.2`, `@future-agi/omega-sdk@^1.4.2`, `@future-agi/omega-memory@^1.4.2`) — NEVER install or import `@omega/*`.
   - Include monorepo dependencies/devDependencies: `zod`, `fastify`, `typescript`, `tsx`, `vitest`, `@vitest/coverage-v8`, `eslint`, `@eslint/js`, `typescript-eslint`, `@types/node`.
   - Root npm scripts (working cleanly across workspaces): `build` (`tsc -b`), `typecheck` (`tsc -b --noEmit` or workspace typecheck), `lint` (`eslint .`), `test`, `test:coverage`, `test:recovery`, `shift:start`, `shift:status`, `shift:resume`, `demo`.
   - `tsconfig.base.json` and root `tsconfig.json` (composite project references) with strict TypeScript (`"strict": true`, `"noUncheckedIndexedAccess": true`, `"exactOptionalPropertyTypes": true`, `"target": "ES2023"`, `"module": "NodeNext"`, `"moduleResolution": "NodeNext"`, `"composite": true`, `"declaration": true`).
   - `eslint.config.mjs` using flat config (`@eslint/js` + `typescript-eslint`) with strict TypeScript lint rules and ignoring `dist/`, `coverage/`, `node_modules/`, `.nightops/`, `.tirion/`.
   - `.gitignore` (ignoring `node_modules/`, `dist/`, `.env`, `.env.*` except `.env.example`, `*.sqlite*`, `coverage/`, `.nightops/`, `.scannerwork/`, `.tirion/`).
   - `.env.example` documenting all required/optional variables with confirmed non-secret defaults: `NIGHTOPS_ALLOWED_REPOS=2004Pruthvi/nightops-ai`, `SONAR_ORG=2004pruthvi`, `SONAR_PROJECT_KEY=2004pruthvi_nightops-ai`, `SONAR_HOST_URL=https://sonarcloud.io`, `NIGHTOPS_OMEGA_MODEL=ollama:qwen2.5-coder:7b`, `OLLAMA_HOST=http://localhost:11434`, `OLLAMA_NUM_CTX=32768`, `NIGHTOPS_DB_PATH=.nightops/nightops.sqlite`, `NIGHTOPS_SHIFT_DURATION_MINUTES=420`, `NIGHTOPS_POLL_INTERVAL_SECONDS=600`, `NIGHTOPS_MAX_REPAIR_RETRIES=2`, `NIGHTOPS_MAX_CHANGED_FILES=5`, `NIGHTOPS_MAX_DIFF_LINES=250`, `NIGHTOPS_API_PORT=4310`, plus optional `GITHUB_TOKEN`, `SONAR_TOKEN`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `AGENTCC_API_KEY`, `TIRION_VORTEX_CLOUD`, `TIRION_VORTEX_ORGANIZATION`, `TIRION_VORTEX_PROJECT`.
   - `LICENSE` (Apache-2.0).
   - `sonar-project.properties`:
     - `sonar.organization=2004pruthvi`
     - `sonar.projectKey=2004pruthvi_nightops-ai`
     - `sonar.sources=packages,apps,sandbox/deployment-service/src`
     - `sonar.tests=tests,sandbox/deployment-service/tests`
     - `sonar.test.inclusions=**/*.test.ts,**/*.test.tsx`
     - `sonar.javascript.lcov.reportPaths=coverage/lcov.info`
     - `sonar.exclusions=**/dist/**,**/node_modules/**,**/coverage/**`

2. Workspace package & app skeletons (clean typed TypeScript ESM packages using `@nightops/*` package names, `"type": "module"`, `"exports"` pointing to `./dist/index.js` + `./dist/index.d.ts`, composite `tsconfig.json`):
   - `packages/shared` (`@nightops/shared`): Zod config loader (`loadNightOpsConfig`), `redactSecrets()` utility, core incident/passport/state-machine Zod schemas matching `docs/AGENTS.md` and `docs/RECOVERY.md`, and structured JSON logger helper. Add unit tests in `tests/unit/redaction.test.ts` and `tests/unit/config.test.ts`.
   - `packages/persistence` (`@nightops/persistence`), `packages/integrations` (`@nightops/integrations`), `packages/agents` (`@nightops/agents`), `packages/workflows` (`@nightops/workflows`), `packages/reporting` (`@nightops/reporting`): minimal typed `src/index.ts` verifying clean compilation and `@future-agi/omega-core` / `@future-agi/omega-sdk` / `@future-agi/omega-memory` imports.
   - `apps/worker` (`@nightops/worker`): CLI entrypoint `src/cli.ts` supporting `--help`, `shift:start`, `shift:status`, `shift:resume`, `demo` routing.
   - `apps/api` (`@nightops/api`): Fastify server scaffold (`src/server.ts`) exposing `GET /health`.
   - `apps/dashboard` (`@nightops/dashboard`): React + Vite + Tailwind + TypeScript + `lucide-react` + `recharts` app shell configured with exact SRE dark color tokens (`#080C10`, `#10161D`, `#151E27`, `#263340`, `#40E59A`, `#38BDF8`, `#F5B942`, `#F87171`) and `Inter` / `JetBrains Mono` typography.
   - `scripts/validate-run-evidence.ts`: typed CLI scaffold.

3. Sample Target Application (`sandbox/deployment-service`, `@nightops/deployment-service`):
   - Implement a genuine TypeScript deployment reliability service (`src/types.ts`, `src/metrics.ts`, `src/health.ts`, `src/release-summary.ts`, `src/index.ts`) that processes `DeploymentEvent`s, calculates deployment success rates, evaluates service health (success rate, rollback ratio, p95 latency, error budget), and generates UTC/timezone-aware release summaries.
   - Write thorough Vitest unit tests in `sandbox/deployment-service/tests/` that ALL PASS cleanly on `main`.
   - Add controlled, reproducible demonstration scenario fixtures in `sandbox/deployment-service/scenarios/README.md` and `sandbox/deployment-service/scenarios/inject.ts` (`--scenario 1|2|3|4|reset`, clearly documented as controlled demonstration scenarios, leaving `main` completely green by default):
     - Scenario 1: Deployment success rate calculation regression (causes unit test failure)
     - Scenario 2: Timezone/UTC day-boundary defect in release summary
     - Scenario 3: Genuine SonarQube maintainability code smell (high cognitive complexity / duplicated conditional branches)
     - Scenario 4: Unrepairable external dependency / missing auth config defect (must escalate instead of auto-patching)

4. GitHub Actions CI & Container Parity:
   - `.github/workflows/ci.yml`: triggers on `push` to `main` and `pull_request` to `main`; runs `npm ci`, `npm run typecheck`, `npm run lint`, `npm run test:coverage`, `npm run build`, and runs `SonarSource/sonarqube-scan-action@v7` (`fetch-depth: 0`, `SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}`) on `push` or same-repo `pull_request` (`if: github.event_name == 'push' || github.event.pull_request.head.repo.fork == false`).
   - `Dockerfile` and `docker-compose.yml` for Linux containerized execution parity.

After writing all files:
- Run `npm install`
- Run `npm run build`
- Run `npm run typecheck`
- Run `npm run lint`
- Run `npm run test:coverage`
- Fix any failures cleanly before finishing, and verify `main` stays completely green and free of secrets.
```

---

## Phase 3 Prompt — Minimal 2-Agent Omega Workflow & Durable SQLite Recovery Proof

Executed via `tirion.exe --cd C:\Users\pruth\.gemini\antigravity\scratch\nightops-ai --session-id nightops-phase3 --mode build --access auto --shell-sandbox off --prompt "@.tirion/prompts/phase-3.txt" --timeout 600 --format result-json --result-file .tirion/phase-3-result.json`:

```text
Read DECISIONS.md, docs/ARCHITECTURE.md, docs/AGENTS.md, docs/RECOVERY.md, docs/SECURITY.md, packages/shared/src/*, and inspect the exact TypeScript definitions in node_modules/@future-agi/omega-core/dist/{index,framework,workflow,workflow-runs,sqlite,durable-task-journal-store,ollama-chat}.d.ts before writing code.

Implement PHASE 3 ONLY: the SQLite persistence layer, minimal 2-agent Omega workflow (Sentinel -> Investigator), append-only run event/recovery logging, CLI shift commands (`shift:start`, `shift:status`, `shift:resume`), and real child-process crash recovery tests across the 2-agent superstep boundary.

Note: TypeScript is configured with `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, and `composite`, and ESLint enforces `strictTypeChecked`. Do NOT weaken lint/TS rules, do NOT run `npm install`, and ALWAYS inspect `.d.ts` before importing any `@future-agi/omega-core` / `@future-agi/omega-memory` symbol.

Requirements:

1. `packages/shared`:
   - Add Zod schemas (`InvestigationPlanSchema`, `TriageInputSchema`, `ShiftRunSchema`, `RecoveryEventSchema`, `RunEventRecordSchema`, `SideEffectRecordSchema`) in `packages/shared/src/incident.ts` (or dedicated modules re-exported from `packages/shared/src/index.ts`), plus `createRunId()` helper and `sanitizeForPrompt(label, untrustedText)` wrapper (`<untrusted_repository_data ...>` delimiters + `redactSecrets`).

2. `packages/persistence` (`node:sqlite` + Omega Stores):
   - Implement `NightOpsDatabase` using built-in `node:sqlite` (`DatabaseSync`) with WAL mode, `busy_timeout = 5000`, foreign keys ON, and idempotent schema creation for tables:
     `shift_runs`, `incidents`, `incident_checkpoints`, `side_effect_journal`, `recovery_events`, `agent_runs`, `evidence_passports`.
   - Implement clean repository/DAO methods:
     - `createShiftRun`, `updateShiftHeartbeat`, `finishShiftRun`, `getLatestShiftRun`, `listShiftRuns`
     - `findIncidentByDedupeKey`, `upsertIncident`, `updateIncidentStage`, `getIncident`, `listIncidents`
     - `saveIncidentCheckpoint`, `getLatestIncidentCheckpoint`
     - `recordSideEffectStart`, `recordSideEffectResult`, `listPendingSideEffects`, `getSideEffect`
     - `recordRecoveryEvent`, `listRecoveryEvents`
     - `recordAgentRun`, `listAgentRuns`
     - Always call `.close()` safely in lifecycle/test cleanup (no leaked file handles on Windows).
   - Provide `createOmegaStores(dbPath)` opening `@future-agi/omega-core`'s `SqliteWorkflowRunStore.open(dbPath)` and `SqliteOmegaDurableTaskJournalStore.open(dbPath)` against the same `nightops.sqlite` path.
   - Implement append-only run log writer (`RunLogWriter`) writing secret-redacted JSON lines to `runs/<run-id>/events.jsonl`, `runs/<run-id>/recovery.jsonl`, and atomic tmp+rename `runs/<run-id>/summary.json`.

3. `packages/agents`:
   - Export `createNightOpsModelProvider(config, overrideProvider?)` from `@future-agi/omega-core`:
     - When `NIGHTOPS_OMEGA_MODEL` starts with `ollama:`, construct `createOllamaChatProvider({ model, baseUrl: config.OLLAMA_HOST, numCtx: config.OLLAMA_NUM_CTX, nativeStructuredOutput: true })` and wrap with `createRetryingModelProvider`.
     - Otherwise delegate to `createProviderFromModel`.
   - Implement Agent 1 (`createSentinelAgent`) and Agent 2 (`createInvestigatorAgent`) using `@future-agi/omega-core`'s `agent(...)` and `tool(...)` with explicit narrow tool allowlists (no wildcards):
     - `Sentinel` tools: `incident_dedupe_lookup` (checks `NightOpsDatabase`), `normalize_incident_evidence` (redacts & classifies deterministic `INC-YYYYMMDD-<hash>`).
     - `Investigator` tools: `workspace_read_file` (strict path containment inside configured workspace root, max byte cap, rejects `..` escape and `.env`/secret files) and `git_diff_summary` (safe `execFile` / argument-array `git status` & `git log -n 3 --stat`, never shell-interpolated).
     - Investigator enforces epistemic discipline and auto-repair gate: marks low-confidence, protected-path, auth/secret, or insufficient-evidence failures as `repairEligibility: "ESCALATE"` with clear `escalationReason`.
   - Ensure Zod output validation and `runJson` / structured parsing cleanly for both agents.

4. `packages/workflows`:
   - Define the 2-agent Omega workflow (`buildTriageWorkflow`) using `@future-agi/omega-core` (`defineWorkflow`, `inputStep`, `agentStep`, `toolStep`, `outputStep`, `workflowEdge`) connecting:
     `input` -> `sentinel` -> `investigator` -> `output`.
   - Implement `NightOpsWorkflowCoordinator` orchestrating `AgentWorkflowRunner` with `SqliteWorkflowRunStore`, `SqliteOmegaDurableTaskJournalStore`, `durability: "sync"`, and awaited `onEvent` listener capturing `workflow.checkpointed` synchronously into `NightOpsDatabase` (`incident_checkpoints` + `incidents.currentStage`), `agent_runs`, and `runs/<run-id>/events.jsonl`.
   - Prevent duplicate incidents deterministically via `dedupeKey` (`sha256` over normalized repo + category + commit/rule + target).
   - Implement `resumeInterruptedTriageRuns({ db, workflowStore, runner, logWriter, runId })`: loads non-terminal `incidents` + saved Omega `WorkflowRunRecord` (`workflowRunCheckpoint(record, "latest")`), reconciles stage state, invokes `runner.resume(workflow, { input: ... }, { checkpoint })`, avoids re-executing completed `sentinel` work, and records `recovery_events` + `runs/<run-id>/recovery.jsonl` (`duplicatesPrevented`, `interruptedStage`, `resumedFromCheckpointId`, `recoveryDurationMs`).

5. `apps/worker`:
   - Wire `shift:start`, `shift:status`, `shift:resume`, and `demo` in `apps/worker/src/index.ts` and `cli.ts`:
     - `shift:status` opens `NightOpsDatabase` (read/init cleanly), outputs real shift + incident + checkpoint + recovery summary (supporting `--json` and human-readable text).
     - `shift:start` supports `--once` (run a single deterministic poll/triage cycle and exit cleanly, or dry-run with fixture/repo args for local verification), `--db <path>`, `--runs-dir <path>`, `--json`, plus recording genuine `shift_runs` + `runs/<run-id>/events.jsonl`.
     - `shift:resume` discovers unfinished shift/incident checkpoints from SQLite, executes real `resumeInterruptedTriageRuns`, and outputs recovery results (with `--json` option).
     - `demo` runs an explicitly `DEMO`-labeled 2-agent local showcase workflow into `runs/demo-<id>/` using a clear `DEMO` tag (or scripted offline fallback only inside `DEMO` mode if Ollama is stopped/unrequested, never written without `"mode": "DEMO"`).

6. Tests (All using `@future-agi/omega-core/testing` `scriptedModel` — zero live API keys or network required):
   - Update `tests/unit/apps.test.ts` for the wired CLI behavior (`--help`, `shift:status`, `demo`, error exit codes).
   - Add `tests/unit/persistence.test.ts`: schema creation, `dedupeKey` duplicate incident rejection, stage transitions, side-effect journal transitions, WAL persistence across close/reopen.
   - Add `tests/integration/triage-workflow.test.ts`: 2-agent Sentinel -> Investigator Omega workflow verifying `ELIGIBLE` path (`INVESTIGATED`), `ESCALATED` path (insufficient/unsafe evidence), and workspace read confinement rejecting traversal/`..`/`.env`.
   - Add `tests/recovery/two-agent-crash.test.ts`: **real child-process abrupt termination test** (`child.kill('SIGKILL')` on POSIX / `taskkill /F /T /PID` on Windows, or Node child kill via helper worker fixture):
     - Spawn a child Node process running the 2-agent Omega workflow in SQLite where `sentinel` succeeds and checkpoints synchronously, and `investigator` blocks on a readiness signal after signaling `"CHECKPOINT_SENTINEL_READY"` on stdout.
     - Abruptly terminate the child OS process!
     - Spawn/run resume in a fresh process/coordinator using the same `nightops.sqlite` -> assert `sentinel` invocation count stays 1 (checkpointed step NOT re-run), `investigator` completes cleanly on resume, `recovery_events` and `runs/<run-id>/recovery.jsonl` contain a genuine recovery record with `duplicatesPrevented`, and final incident state reaches `INVESTIGATED` / `ESCALATED`.

After implementing and adding tsconfig references (`packages/persistence`, `packages/agents`, `packages/workflows`, `apps/worker`, `tests` as needed):
- Run `npm run typecheck`
- Run `npm run lint`
- Run `npm run test:coverage`
- Run `npm run build`
Confirm ALL FOUR exit 0 with zero errors or warnings. Do NOT run `npm install` or `git commit`.
```

---

## Phase 4 Prompt — Closed-Loop Integration: GitHub Actions + Tirion + SonarQube

Executed via `tirion.exe --cd C:\Users\pruth\.gemini\antigravity\scratch\nightops-ai --session-id nightops-phase4 --mode build --access auto --shell-sandbox off --prompt "@.tirion/prompts/phase-4.txt" --timeout 900 --format result-json --result-file .tirion/phase-4-result.json` implementing:
- `packages/shared` remediation/PR/SonarQube schemas
- `packages/persistence` incident remediation fields & SQLite additive migration
- `packages/integrations` (`GitHubClient`, `SonarQubeClient`, `git-worktree.ts`, `DiffGuard`, `TirionRepairRunner` via Omega `SubagentSupervisor` + `CommandSubagentRunner` + `LocalSandbox`, `SandboxVerificationRunner`)
- `packages/agents` Repair Engineer + Quality Guardian definitions & deterministic verification gate
- `packages/workflows` closed-loop remediation & retry-bounded (`<= 2` retries -> `ESCALATED`, unknown/unavailable Sonar -> `BLOCKED`) orchestrator
- Offline unit & integration tests (`github-client.test.ts`, `sonarqube-client.test.ts`, `diff-guard.test.ts`, `repair-loop.test.ts`).

---

## Phase 5 Prompt — 5-Agent Team, Living Memory (`SqliteBrainMemoryBackend`), Evidence Passports & Morning Briefing

Executed via `tirion.exe --cd C:\Users\pruth\.gemini\antigravity\scratch\nightops-ai --session-id nightops-phase5 --mode build --access auto --shell-sandbox off --prompt "@.tirion/prompts/phase-5.txt" --timeout 900 --format result-json --result-file .tirion/phase-5-result.json` implementing:
- SonarQube `MINOR` remediation (`Number.NaN` in `packages/integrations/src/github.ts:32`) + expanded GitHub client tests
- `NightOpsLessonMemory` wrapping `@future-agi/omega-core`'s `SqliteBrainMemoryBackend` + `evidence_passports` DAO in `packages/persistence`
- Investigator `memory_recall_similar_incidents` tool + 5th agent (`morning-briefing`) + 12-question `buildEvidencePassport` in `packages/agents`
- `@nightops/reporting` generating `reports/morning-report.{md,json,html}` and `runs/<run-id>/morning-report.md`
- Unified 5-agent `NightOpsPipelineCoordinator` (`DETECTED -> ... -> REPORTED -> COMPLETED`) + `memory-passport-reporting.test.ts` and `five-agent-pipeline.test.ts`.

---

## Phase 6 Prompt — Startup External Reconciliation, Multi-Stage OS Kill Recovery & Resilience Suite

Executed via Tirion session `sess_bd7c455718db7a0a` (`--prompt` from `.tirion/prompts/phase-6.txt`, `--shell-sandbox off`) implementing:
- `packages/persistence`: `listPendingSideEffects(incidentId?)` & `recordSideEffectInterruption(...)` with restartable vs non-restartable side-effect handling in `packages/workflows/src/remediation-ledger.ts`.
- `packages/integrations`: `inspectRepairBranchState`, `restoreRepairWorktree`, `resetWorktreeToBase` in `git-worktree.ts`; `findPullRequestByBranch(..., expectedBase)` in `github.ts`; expanded `sonarqube.ts` gate checks.
- `packages/workflows`: `NightOpsRecoveryCoordinator` (`reconcileAndResumeIncidents` in `reconciliation.ts`) reconciling worktree/branch commits, dirty checkouts, verification state, pushed branches, Draft PRs, and Ready PR promotions across `DETECTED..PR_READY` and recording `recovery_events` + `recovery.jsonl`.
- `tests/recovery` & `tests/integration`: 5 real OS-kill remediation crash scenarios (`remediation-crash.test.ts`, `remediation-child.ts`, `remediation-fixture.ts`) + `resilience-edge-cases.test.ts` (duplicate PR/branch/incident, 401/403/429 rate-limit, Sonar UNKNOWN/WARN/NONE/MALFORMED/ABORT, bounded Tirion timeout retries, secret redaction).

---

## Phase 7 Prompt — 7-Hour Overnight Scheduler, Live Failure Discovery, `runs/night-shift.log` & Evidence Validator

Executed via Tirion session `sess_4c0f096df3173ff4` (`--prompt` from `.tirion/prompts/phase-7.txt`, `--shell-sandbox off`) implementing:
- `packages/shared`: structured observability fields on `RunEventRecordSchema`, `ShiftSummarySchema`, `RegressionCheckRecordSchema`, `GitHubFailedRunSchema` fork/event fields.
- `packages/persistence`: `openOmegaWorkflowStores` extended with Omega `SqliteDurableRunStore`, `RunLogWriter.writeIncidentSnapshot` & `SHIFT`-only `night-shift.log` mirror, `NightOpsDatabase` helpers.
- `packages/integrations`: `readCheckoutIdentity` (`git-worktree.ts`) and expanded GitHub/Sonar metadata handling.
- `packages/workflows`: `NightOpsShiftScheduler` (`scheduler.ts`) using `@future-agi/omega-core` `DurableRunController`, `DurableRunDueTaskScheduler`, and `runDueOmegaDurableTaskSchedules` + `discoverRepositoryFailures` (`discovery.ts`) + `NightOpsPipelineCoordinator.runCycle`.
- `packages/reporting` & `scripts`: `validateRunEvidence` (`evidence-validator.ts`) and `scripts/validate-run-evidence.ts` CLI (`npm run validate:run`).
- `apps/worker` & `tests`: wired `shift:start` / `shift:resume` / `shift:status` / `demo` CLI flags (`--once`, `--duration-minutes`, `--poll-seconds`, `--continue`, `--offline`, `--no-recover`) + `tests/unit/scheduler-evidence.test.ts` & updated `tests/unit/apps.test.ts`.

---

## Phase 8 — SRE Command Center Dashboard, Fastify SSE API & Playwright E2E (Implemented via Tirion `sess_88bbea8cf18ce75b`)
- **Prompt file:** `.tirion/prompts/phase-8.txt`
- **Artifacts delivered by Tirion:**
  - `apps/api/src/`: `index.ts`, `server.ts`, `data-service.ts`, `agents.ts`, `approval.ts`, `read-artifacts.ts`, `reports.ts`, `sse.ts`, `static-assets.ts`
  - `apps/dashboard/src/`: `index.tsx`, `styles.css`, `api/{client,types,use-resource}.ts`, `components/{DiffViewer,LayoutShell,Passport,StatusBadge,ui}.tsx`, `pages/{OperationsOverviewPage,AgentControlRoomPage,IncidentExplorerPage,RecoveryTimelinePage,MorningReportPage}.tsx`
  - `packages/persistence/src/control-store.ts`, `apps/worker/src/demo.ts`, `playwright.config.ts`
  - Tests: `tests/unit/api-server.test.ts`, `tests/unit/dashboard.test.tsx`, `tests/unit/dashboard-fixture.ts`, `tests/e2e/dashboard.spec.ts`

---

## Phase 9 — SonarQube Remediation, Reliability Hardening & Core Coverage (Implemented via Tirion `sess_7d66cf65ce821e7d`)
- **Prompt file:** `.tirion/prompts/phase-9.txt`
- **Artifacts updated/added by Tirion:**
  - SonarQube `typescript:S6845` remediation: `apps/dashboard/src/components/DiffViewer.tsx`, `apps/dashboard/src/components/ui.tsx`, `apps/dashboard/src/pages/OperationsOverviewPage.tsx`
  - Isolated preview configuration & test parsing safety: `apps/api/src/server.ts` (`NIGHTOPS_RUNS_DIR` / `NIGHTOPS_REPORTS_DIR`), `.env.example`, `packages/integrations/src/sandbox-verifier.ts`
  - Core edge-case & Windows crash-test hardening: `tests/unit/sandbox-verifier-tirion.test.ts` (23 tests), `tests/unit/workspace.test.ts` (28 tests), `tests/unit/apps.test.ts` (8 tests), `tests/unit/api-server.test.ts` (11 tests), `tests/recovery/crash-process.ts`, `tests/recovery/{remediation-crash,two-agent-crash}.test.ts`, `tests/integration/resilience-edge-cases.test.ts`, `tests/unit/scheduler-evidence.test.ts`
