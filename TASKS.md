# NightOps AI — Implementation Backlog & Phase Checklist

> **Tagline:** Your engineering team clocks out. NightOps clocks in.
> **Hackathon:** WeMakeDevs NIGHT SHIFT (Dec 17–23, 2026) — Sonar & Future AGI
> **Primary Chore:** Autonomous CI failure remediation and SonarQube quality verification

---

## Phase Progress Summary

| Phase | Name | Owner (Code / Docs) | Status |
|---|---|---|---|
| Phase 0 | Rules, Environment & Official Docs Verification | Pruthvi | `[x]` Completed |
| Phase 1 | Architecture, Backlog, Specs & First Tirion Prompt | Pruthvi | `[x]` Completed |
| Phase 2 | Project Scaffold, GitHub Repo & SonarQube Cloud + Sample App | **Tirion** (+ repo auth) | `[x]` Completed |
| Phase 3 | Minimal 2-Agent Omega Workflow + Durable Recovery Proof | **Tirion** | `[x]` Completed |
| Phase 4 | Full GitHub Actions + Tirion + SonarQube Closed-Loop Pipeline | **Tirion** | `[x]` Completed |
| Phase 5 | 5-Agent Team + Living Memory + Evidence Passport | **Tirion** | `[x]` Completed |
| Phase 6 | Real Process Termination (`SIGKILL` / `taskkill`) & Idempotency Tests | **Tirion** + Pruthvi QA | `[x]` Completed |
| Phase 7 | Genuine 7-Hour Unattended Shift Execution (`runs/<run-id>/`) | **NightOps Worker** | `[x]` Completed (`runs/6a6eff21-5379-421a-aa54-8021036627b6`, `7.00h`, `42` polls, `validate:run` exit `0`) |
| Phase 8 | SRE Command Center Dashboard & Morning Report | **Tirion** | `[x]` Completed (`Live / Replay / Demo`, `Guided Demo`, `8/8` Playwright E2E) |
| Phase 9 | Full Test Suite (>=85% Core Coverage) & Live E2E Remediation + Recovery | **Tirion** + Pruthvi QA | `[x]` Completed (`27/27` files / `278/278` tests, `88.32%` stmts / `91.94%` lines, live Ready PR `#2` + live `taskkill` recovery `04431c84`) |
| Phase 10 | Submission Docs, Screenshots & Verification | Pruthvi + **Tirion** | `[~]` Docs & Screenshots Ready (`<= 3m` video recording pending) |

---

## Detailed Checklist

### Phase 0 — Environment & Official Verification
- [x] Verify hackathon timeline, rubric (100 pts + tie-breaker), and rules on `wemakedevs.org`.
- [x] Verify Node.js runtime (`v26.15.0` >= `22.18.0`), npm (`11.21.3`), git (`2.51.2`).
- [x] Verify `tirion.exe` (`v0.4.0.980`) installation, `tirion doctor` (`chatgpt` / `openai_codex` auth OK), and headless `--prompt` / `--format result-json` / `--output-schema` / `vortex` CLI contracts.
- [x] Verify `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory` (`1.4.2` on npm) and inspect official `future-agi/omega` cookbook recipes 39, 40, 41, 42, 44, 45, 46, 52, 53.
- [x] Verify SonarQube Cloud Web API v1 (`api/ce/task`, `api/qualitygates/project_status`, `api/issues/search`, `api/measures/component`) and GitHub REST/Actions API endpoints.
- [x] Verify local Docker status (Docker not installed on current Windows 11 host; design local isolated execution without Docker dependency while supplying `Dockerfile` and `docker-compose.yml` for Linux/CI).

### Phase 1 — Architecture & Specifications
- [x] Create `nightops-ai/` project root under scratch workspace.
- [x] Author `DECISIONS.md` capturing ADRs for Omega primitives, Tirion supervision, SonarQube gating, Windows/Linux portability, and SQLite durability.
- [x] Author `docs/ARCHITECTURE.md` with Mermaid system & closed-loop integration diagrams, package boundaries, and exact API contracts.
- [x] Author `docs/AGENTS.md` defining the 5 Omega agents, Zod schemas, tool allowlists, handoffs, and Evidence Passport schema.
- [x] Author `docs/RECOVERY.md` defining incident lifecycle state machine, Omega checkpoint + tool journal + external reconciliation protocol, and crash-test matrix.
- [x] Author `docs/SECURITY.md` defining allowlists, least-privilege credentials, `LocalSandbox` env isolation, prompt-injection defenses, and path/diff guardrails.
- [x] Author `docs/JUDGING.md` mapping every rubric criterion to target modules, tests, and evidence artifacts.
- [x] Author `docs/TIRION_PROMPTS.md` with the exact sequential Phase 2 prompt for Tirion.

### Phase 2 — Project Scaffold, SonarQube Cloud & Sample Target Service (Tirion)
- [x] User creates public GitHub repository (`2004Pruthvi/nightops-ai`) during Dec 17–23, 2026 hackathon window and connects SonarQube Cloud (`2004pruthvi` / `2004pruthvi_nightops-ai`, `SONAR_TOKEN` added; note SonarQube Cloud Free plan has Vortex disabled at org tier, documented in `DECISIONS.md`).
- [x] Invoke Tirion headlessly (`tirion --prompt`) to scaffold npm workspaces monorepo (`packages/shared`, `packages/persistence`, `packages/integrations`, `packages/agents`, `packages/workflows`, `packages/reporting`, `apps/worker`, `apps/api`, `apps/dashboard`, `sandbox/deployment-service`, `tests/`, `scripts/`, `.github/workflows/`).
- [x] Configure strict TypeScript (`tsconfig.base.json`), ESLint/typecheck scripts, Vitest, `.env.example`, `.gitignore`, `LICENSE` (MIT/Apache-2.0), and `sonar-project.properties`.
- [x] Build `sandbox/deployment-service` with unit tests and controlled reproducible failure Scenarios 1–4.
- [x] Configure GitHub Actions CI workflow (`.github/workflows/ci.yml` with unit tests, coverage LCOV export, and `SonarSource/sonarqube-scan-action`).
- [x] Verify initial commit passes `npm run typecheck`, `npm test`, and SonarQube Quality Gate on `main`. (`e352e66` found 2 `CRITICAL` `typescript:S2871` bugs -> Tirion fixed in `96dc4a2` -> CI [`49978014049`](https://github.com/2004Pruthvi/nightops-ai/actions/runs/49978014049) & SonarQube Cloud Quality Gate `OK`, `0` open issues, `86.6%` coverage)

### Phase 3 — Minimal 2-Agent Omega Workflow + Durable Recovery (Tirion)
- [x] Implement SQLite application schema (`nightops.sqlite`: incidents, checkpoints, side_effect_journal, recovery_events, evidence_passports, agent_runs, shift_runs). (`packages/persistence/src/schema.ts`, `database.ts`, `run-log.ts`)
- [x] Implement Sentinel + Investigator minimal 2-agent Omega workflow using `defineWorkflow`, `AgentWorkflowRunner`, `SqliteWorkflowRunStore`, and write-through `onEvent` (`workflow.checkpointed`). (`packages/agents/src/*`, `packages/workflows/src/index.ts`)
- [x] Implement `npm run shift:start`, `npm run shift:status`, `npm run shift:resume` CLI entrypoints. (`apps/worker/src/index.ts`, `cli.ts`)
- [x] Verify process kill & resume across the 2-agent boundary without repeating completed steps. (`tests/recovery/two-agent-crash.test.ts` — real `taskkill /F /T /PID` / `SIGKILL` recovery passing)

### Phase 4 — Closed-Loop Integration: GitHub Actions + Tirion + SonarQube (Tirion)
- [x] Implement GitHub Actions client (workflow runs, failed jobs, job log download/sanitization, branch/draft PR/ready PR APIs, never auto-merge). (`packages/integrations/src/github.ts`)
- [x] Implement SonarQube Cloud Web API client (`ce/task` polling, `qualitygates/project_status`, `issues/search`, `measures/component`, unknown/unavailable -> `SONAR_PENDING` / `BLOCKED`). (`packages/integrations/src/sonarqube.ts`)
- [x] Implement isolated `git worktree` manager and Repair Engineer Tirion supervisor (`CommandSubagentRunner` + `SubagentSupervisor` + `LocalSandbox` with Windows `TIRION_HOME`/`LOCALAPPDATA` scoping and parent key isolation). (`packages/integrations/src/git-worktree.ts`, `tirion-runner.ts`)
- [x] Implement Quality Guardian local verification (`typecheck`, `lint`, `test`, `build`, diff path/size guard) + draft PR + SonarQube PR/branch analysis verification + max 2 retries -> `ESCALATED`. (`packages/integrations/src/diff-guard.ts`, `sandbox-verifier.ts`, `packages/agents/src/remediation.ts`, `packages/workflows/src/remediation.ts`)

### Phase 5 — 5-Agent Team, Living Memory & Evidence Passports (Tirion)
- [x] Implement all 5 specialized Omega agents (`Sentinel`, `Investigator`, `Repair Engineer`, `Quality Guardian`, `Morning Briefing`) with Zod contracts and explicit handoffs (`packages/agents/src/{index,remediation,evidence-passport,morning-briefing}.ts`, `packages/workflows/src/{full-pipeline,agent-run}.ts`).
- [x] Wire Omega `SqliteBrainMemoryBackend` for recurring CI/SonarQube pattern recall across runs (`packages/persistence/src/memory-store.ts` `NightOpsLessonMemory`, mode-scoped recall & case-insensitive tag associations).
- [x] Implement Evidence Passport builder answering all 12 required questions with raw links to commits, diffs, tests, SonarQube analysis IDs, PR URLs, handoff timeline, and recovery history (`packages/shared/src/evidence-passport.ts`, `packages/agents/src/evidence-passport.ts`).
- [x] Implement Morning Briefing outputs (`reports/morning-report.md`, `reports/morning-report.json`, standalone HTML export, plus `runs/<run-id>/morning-report.md`) (`packages/reporting/src/{index,render}.ts`).

### Phase 6 — Crash Recovery & Idempotency Verification (Tirion + QA)
- [x] Implement external reconciliation on startup (`DETECTED`..`PR_READY`) for crashes between an external side effect (Git branch, Tirion patch, GitHub draft PR, Ready promotion) and checkpoint write (`packages/persistence/src/database.ts`, `packages/integrations/src/git-worktree.ts`, `packages/workflows/src/{reconciliation,remediation-ledger,full-pipeline}.ts`).
- [x] Implement `npm run test:recovery` with real OS process termination (`SIGKILL` / `taskkill /F /T /PID`) mid-stage across Sentinel/Investigator (`two-agent-crash.test.ts`) and Repair, Commit Patch, Testing, Draft PR, and Ready promotion (`remediation-crash.test.ts` + `remediation-child.ts`).
- [x] Implement duplicate incident, duplicate branch, duplicate PR, rate-limit, invalid-credential, Tirion-timeout, and unknown/malformed quality-gate tests (`tests/integration/resilience-edge-cases.test.ts`, `tests/unit/sonarqube-client.test.ts`).

### Phase 7 — Genuine 6+ Hour Unattended Overnight Run
- [x] Implement overnight scheduler (`NightOpsShiftScheduler` via Omega `DurableRunDueTaskScheduler` / `DurableRunController` + `SqliteDurableRunStore`, default 7h target / 10 min polling cadence) + live GitHub/Sonar discovery (`discoverRepositoryFailures`) + append-only `runs/<run-id>/{events.jsonl,recovery.jsonl,summary.json,incidents/*.json,morning-report.md}` and `runs/night-shift.log` (`packages/workflows/src/{scheduler,discovery}.ts`, `apps/worker/src/{index,cli}.ts`, `packages/persistence/src/run-log.ts`).
- [x] Implement `scripts/validate-run-evidence.ts` & `packages/reporting/src/evidence-validator.ts` (`npm run validate:run`) to audit monotonic UTC timestamps, elapsed duration (>=6h), `DEMO` exclusion, credential redaction, and work summary.
- [x] Launch genuine >= 6-hour (7h target) unattended run and preserve complete evidence in `runs/` (`runs/6a6eff21-5379-421a-aa54-8021036627b6`, `7.00h`, `42` polls, validated exit `0`).

### Phase 8 — SRE Command Center Dashboard & Demo Mode (Tirion)
- [x] Implement Fastify API + SSE live event stream backed strictly by SQLite + `runs/` records (plus pause/stop control & human approval status actions).
- [x] Build React + Vite + Tailwind + Lucide + Recharts dashboard with exact industrial dark SRE palette (`#080C10`, `#10161D`, `#40E59A`, `#38BDF8`, `#F5B942`, `#F87171`, Inter + JetBrains Mono).
- [x] Build all 5 views: Operations Overview, Agent Control Room, Incident Explorer (with interactive Evidence Passport timeline), Recovery Timeline, and Morning Report ("Good morning, Pruthvi. Here is what happened while you were asleep.").
- [x] Implement `npm run demo` clearly labeled `DEMO` mode (never written to overnight `runs/` evidence without `DEMO` label).
- [x] Verify Playwright end-to-end tests across all 5 dashboard views.

### Phase 9 — Comprehensive Testing, Coverage & SonarQube Remediation
- [x] Run full Vitest unit, integration, recovery, and Playwright E2E suites; verify >=85% core coverage without artificial exclusions (`24` files / `217` tests + `3/3` recovery + `2/2` E2E; `90.33%` statements / `94.45%` lines).
- [x] Inspect SonarQube Cloud findings on `nightops-ai` and delegate fixes to Tirion (resolved 3 `typescript:S6845` code smells in `DiffViewer.tsx`, `ui.tsx`, and `OperationsOverviewPage.tsx`).
- [x] Verify passing Quality Gate on `main` branch (`2004pruthvi_nightops-ai`).

### Phase 10 — Documentation, Demo Video & Final Submission
- [x] Finalize `README.md`, `docs/DEMO.md` (<=3-minute timed script), `docs/FEEDBACK.md` (honest observed behavior vs improvements for Tirion & Omega), and `docs/SUBMISSION.md`, plus update `docs/JUDGING.md`.
- [x] Capture screenshots of working dashboard (`docs/screenshots/01..07.png` across Live `04431c84`, 7h Replay `6a6eff21`, and Demo Sandbox).
- [x] Draft optional LinkedIn & X posts in `docs/SUBMISSION.md` (do NOT publish automatically).
- [x] Final judge clone-and-run clean verification (`npm ci`, `typecheck`, `lint`, `test:coverage`, `test:recovery`, `build`, `test:e2e`, `validate:run --help`, isolated `demo`).
