# NightOps AI — Architecture Decision Records (DECISIONS.md)

Every technical decision below is verified against the actual tools, OS environment, and package APIs inspected in Phase 0 (`node v26.15.0`, `tirion.exe 0.4.0.980`, `@future-agi/omega-core/sdk/memory 1.4.2`, Windows 11).

---

## ADR-001: Role Separation Between Antigravity and Tirion (Hackathon Compliance)
- **Context:** WeMakeDevs Night Shift requires the project to be built using Sonar's coding agent **Tirion**, and Sonar judges 25 points on meaningful code written by Tirion, SonarQube discovery/remediation, and passing Quality Gates.
- **Decision:** Antigravity serves strictly as Principal Architect, Planner, Coordinator, and QA Reviewer (`TASKS.md`, `DECISIONS.md`, `docs/*.md`, prompt design, test verification). **Tirion performs all substantive source code scaffolding, package implementation, test authoring, dashboard UI, and bug/SonarQube remediation**, executed either via Tirion headless CLI (`tirion --prompt`) or interactive Tirion sessions with `/config vortex` enabled.
- **Consequences:** Genuine Tirion session trails, commit history, and Vortex/SonarQube issue remediation logs remain intact and auditable.

---

## ADR-002: Package Manager & Monorepo Structure
- **Context:** Node.js `v26.15.0` and npm `11.21.3` are installed natively; `pnpm` and `docker` are not installed on this Windows 11 host.
- **Decision:** Use **npm workspaces** (`package.json` with `workspaces: ["apps/*", "packages/*", "sandbox/*"]`) and TypeScript project references / `tsx` / `tsc`. Install official Omega packages exclusively from the `@future-agi` namespace:
  - `@future-agi/omega-core@^1.4.2`
  - `@future-agi/omega-sdk@^1.4.2`
  - `@future-agi/omega-memory@^1.4.2`
  Never install `@omega/*` packages (which are internal monorepo workspace aliases in `future-agi/omega`, not the published npm scope).
- **Consequences:** Zero extra package manager friction on Windows 11 and Linux CI; clean `npm run ...` lifecycle scripts across root and workspaces.

---

## ADR-003: Durable Orchestration Engine (Omega Workflow + Tool Journal + SQLite Reconciliation)
- **Context:** Cookbook recipes `39-crash-safe-workflow` and `42-payment-saga` document that `AgentWorkflowRunner` writes `workflow.checkpointed` events *between* supersteps via awaited `onEvent`, while an abrupt kill *inside* a superstep's external side-effecting tool will re-run that in-flight step on resume unless journaled with idempotency keys.
- **Decision:** Combine three complementary Omega durability mechanisms backed by Node's built-in `node:sqlite`:
  1. **Superstep Graph & Checkpointing:** Define the incident pipeline with `defineWorkflow` (`inputStep`, `toolStep`, `agentStep`, `decisionStep`, `waitStep`/`approvalStep`, `outputStep`, `workflowEdge`) and run/resume via `AgentWorkflowRunner` + `SqliteWorkflowRunStore` + synchronous write-through `onEvent` checkpoint handler.
  2. **Step-Level Activity Idempotency Journal:** Attach `SqliteOmegaDurableTaskJournalStore` (`dtsk-...` keys) and a domain-level `side_effect_journal` table in `nightops.sqlite` for external side effects (`git_worktree_branch`, `tirion_repair`, `github_draft_pr`, `github_pr_ready`).
  3. **Startup External Reconciliation:** On `shift:resume` or unexpected restart recovery, reconcile any `STARTED` / in-flight external action against GitHub REST API, local `git worktree list` / branches, and SonarQube `api/ce/task` before resuming the workflow graph, preventing duplicate branches, commits, or PRs even when killed immediately after an external HTTP call before the checkpoint landed.
- **Consequences:** Covers both superstep-boundary crashes and intra-step crash-after-side-effect windows deterministically.

---

## ADR-004: Supervising Tirion via Omega `CommandSubagentRunner` & `SubagentSupervisor`
- **Context:** Recipe `52-supervise-cli-subagents` and `supervise-coding-agent.md` show `CommandSubagentRunner`, `SubagentSupervisor`, `FileSubagentSessionStore`, and `LocalSandbox({ mode: "local", root, inheritEnv: false })` supervising external coding CLIs. `tirion.exe --help` confirms first-class headless flags: `--prompt`, `-C/--cd <DIR>`, `--format result-json`, `--result-file <FILE>`, `--output-last-message <FILE>`, `--output-schema <JSON|@FILE>`, `--mode build`, `--prompt-permission-mode allow-and-record`, `--timeout <SECONDS>`, and `--ephemeral` (or named `--session-id`).
- **Decision:** Wrap `tirion` execution inside an Omega `Repair Engineer` tool powered by `SubagentSupervisor` + `FileSubagentSessionStore` + `LocalSandbox`.
  - Pass task instructions via stdin (`--prompt -`) or a temporary prompt file inside the isolated worktree (`--prompt @...`) to **eliminate shell interpolation** of untrusted repo/log content.
  - Because `omega` `known-issues.md` notes subagents are tested primarily on POSIX and `minimalProcessEnv` on Windows only retains `PATH`, `HOME`, `TMPDIR`, `TMP`, `TEMP`, `SystemRoot`, `WINDIR` when `inheritEnv: false`, explicitly pass only Tirion's required path/auth variables (`TIRION_HOME`, `LOCALAPPDATA`, `USERPROFILE`, `TIRION_VORTEX_*` when configured) via `LocalSandbox` `secretEnv`, while **explicitly omitting** `GITHUB_TOKEN`, `SONAR_TOKEN`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, and `AGENTCC_API_KEY`.
  - Wrap untrusted repository text inside structured delimiters and explicit data-only instructions before passing to Tirion and Omega agents.
- **Consequences:** Tirion runs cleanly on both Windows 11 and Linux without inheriting NightOps' GitHub/Omega secrets, and every Tirion session is durably tracked, cancellable, and timeout-bounded.

---

## ADR-005: SonarQube Cloud Verification & Plan-Aware PR Gating
- **Context:** The public repository `2004Pruthvi/nightops-ai` is connected to SonarQube Cloud organization `2004pruthvi` (project key `2004pruthvi_nightops-ai`) on the **SonarQube Cloud Free plan**. Free plan supports unlimited LOC on public repositories, `main` branch CI analysis, and Pull Request analysis + Quality Gate Web API (`api/qualitygates/project_status?pullRequest=...`), whereas **Sonar Vortex** requires a SonarQube Cloud Team/Enterprise + Sonar Agent Essentials entitlement (`Vortex is not enabled for organization '2004pruthvi'`). Also, non-PR feature branch analysis is restricted on Free plan.
- **Decision:** Implement a transparent, fail-closed `SonarQubeVerifier` in `packages/integrations` and document the Free-plan scope explicitly:
  1. Primary CI verification: Create a **Draft Pull Request** on GitHub targeting `main` so GitHub Actions CI (`SonarSource/sonarqube-scan-action@v7`) runs build + tests + LCOV coverage + SonarQube PR analysis (supported on SonarQube Cloud Free plan for public repos!) and records the exact `ceTaskId` / `analysisId` / PR URL.
  2. Fallback / Plan-aware handling: If SonarQube Cloud returns `403`, feature-unavailable, or missing analysis for a non-PR branch/plan restriction, **never** substitute the `main` branch Quality Gate! Instead, explicitly mark `sonarStatus = "UNAVAILABLE"` / `BLOCKED` and escalate to human review with local test/lint/typecheck evidence + clear plan limitation note.
  3. Any `PENDING`, `IN_PROGRESS`, `ERROR`, `WARN`, network error, or missing analysis blocks `PR_READY` promotion and keeps the PR in Draft or marks incident `SONAR_PENDING` / `BLOCKED` / `ESCALATED`.
  4. Tirion runs cleanly with `Use Vortex` disabled (`tirion vortex status` off) while supporting optional `--vortex` / `TIRION_VORTEX_*` activation if an upgraded org is connected later.
- **Consequences:** Guarantees strict compliance with "Never substitute a passing main branch quality gate for verification of an untested proposed change" and "Configure supported analysis according to the available SonarQube Cloud plan and document any limitations."

---

## ADR-006: Isolated Test Execution Without Mandatory Local Docker
- **Context:** `docker` is not installed on the local Windows 11 workstation, yet untrusted repository test execution must not receive NightOps credentials (`GITHUB_TOKEN`, `SONAR_TOKEN`, LLM keys).
- **Decision:**
  - Execute repository verification commands (`tsc`, `eslint`, `vitest`, `npm run build`) inside an isolated `git worktree` via Omega's `LocalSandbox({ inheritEnv: false })` with stripped environment variables (passing only `PATH`, `TEMP`, `TMP`, `SystemRoot`, `NODE_ENV`), strict wall-clock timeouts, and output byte caps.
  - Also ship `Dockerfile` + `docker-compose.yml` supporting containerized execution (`sandbox: "docker"` / Linux isolated runner) for environments where Docker is present.
- **Consequences:** Works immediately on Windows 11 while supporting full container isolation on Linux/Docker hosts.

---

## ADR-007: Backend API, Real-Time Streaming, and Storage Stack
- **Context:** We need a fast, typed backend with Server-Sent Events (SSE), SQLite persistence, and a React + Vite + Tailwind SRE dashboard.
- **Decision:**
  - Backend HTTP/SSE server: **Fastify** (`apps/api`) reading exclusively from the shared `nightops.sqlite` database and `runs/<run-id>/` append-only artifacts (`events.jsonl`, `recovery.jsonl`, `summary.json`).
  - Schema Validation: **Zod** (`zod`) for all config, API payloads, agent structured outputs, and Evidence Passports.
  - Database: Node.js 22.18+ built-in `node:sqlite` (`DatabaseSync` in WAL mode + busy timeout) for both Omega's `SqliteWorkflowRunStore` / `SqliteOmegaDurableTaskJournalStore` / `SqliteBrainMemoryBackend` and NightOps domain tables. Avoids native C++ `better-sqlite3` build toolchain issues on Windows 11 + Node 26!
  - Frontend: React 19 + TypeScript + Vite + Tailwind CSS + `lucide-react` + `recharts` + native `EventSource` SSE client (`apps/dashboard`).
- **Consequences:** Zero C++ node-gyp native compilation failures on Windows 11 (`node:sqlite` is built directly into Node v26.15.0!).

---

## ADR-008: Model Provider Abstraction & Keyless Testability
- **Context:** Omega's `createProviderFromModel` supports `ollama:`, `openai:`, `anthropic:`, `google:`, `openrouter:`, and Future AGI `oneKey` (`AGENTCC_API_KEY` / `futureagi:<id>`), while `@future-agi/omega-core/testing` provides `scriptedModel`, `echoModel`, and `startFakeOpenAIServer`. We verified in `packages/core/src/ollama-chat.ts` that `ollama:<model>` (via `createOllamaChatProvider`) uses Ollama's native `/api/chat` endpoint supporting `options.num_ctx` and native JSON `format` schema enforcement, avoiding the silent context truncation of `/v1` Chat Completions.
- **Decision:** Configure NightOps agent model selection via environment variable `NIGHTOPS_OMEGA_MODEL` (defaulting to free local **`ollama:qwen2.5-coder:7b`** with `OLLAMA_HOST=http://localhost:11434`, `OLLAMA_NUM_CTX=32768`, and `nativeStructuredOutput: true` for Ollama, while supporting `google:`, `openai:`, `anthropic:`, `openrouter:`, or `futureagi:` seamlessly) wrapped in `createRetryingModelProvider` for transient 429/5xx resilience. Unit, integration, and crash-recovery test suites inject deterministic `scriptedModel` / fake HTTP servers so CI runs offline and deterministically, while live overnight/demo runs use real local Ollama (or any configured cloud provider) + real GitHub + real Tirion + real SonarQube Cloud.
- **Consequences:** Zero-cost local inference for 7-hour unattended runs on Windows 11, clean switchability to cloud models, and fast deterministic CI tests.

---

## ADR-009: Honest Six-Hour Run vs. Explicitly Labeled Demo Mode
- **Context:** Hackathon rules disqualify fabricated logs or accelerated timestamps.
- **Decision:**
  - `npm run shift:start` executes a real wall-clock scheduler (default 7 hours = 420 minutes, configurable via `NIGHTOPS_SHIFT_DURATION_MINUTES` with a validation check enforcing >=360 minutes for `production-shift` mode) writing real UTC timestamps, heartbeats, active polls, and honest `IDLE_POLL` records into `runs/<run-id>/`.
  - `npm run demo` runs a separate `DEMO` mode tagged `"mode": "DEMO"` in `runs/demo-<id>/` and on every dashboard banner/report header so demo output can never be mistaken for or presented as overnight run evidence.
- **Consequences:** Complete auditability via `scripts/validate-run-evidence.ts`.

---

## ADR-009: Read-Only Dashboard API, 10-Second SSE Sync & Local Review Metadata (Phase 8)
- **Decision:** Serve the NightOps SRE Command Center static build (`apps/dashboard/dist/site`) and REST/SSE API from Fastify (`apps/api`) on `127.0.0.1:4310`, opening `nightops.sqlite` only when present and emitting redacted SSE snapshots on a configurable **10-second interval** (`NIGHTOPS_SSE_INTERVAL_MS`, default `10000`) plus instant broadcasts on local control (`RUNNING`/`PAUSED`/`STOPPED`) or human review updates (`PENDING_REVIEW`, `APPROVED`, `CHANGES_REQUESTED`, `ESCALATED`).
- **Why:** Honors honest empty/offline states without touching SQLite when uninitialized, keeps control & local human sign-off atomic without introducing PR auto-merge capability, preserves `night-shift.log` isolation for `DEMO` runs, and validates closed-run `events.jsonl` integrity even when local human review notes are appended afterward.
- **Verification:** Verified with `vitest` (`22` files / `158` tests, `88.9%` statements / `93.08%` lines across `apps/`, `packages/`, `sandbox/`), Vite production bundle (`dist/site/`), and headless Chromium Playwright E2E tests (`2/2` passing).
