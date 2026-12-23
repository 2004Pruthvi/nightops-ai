# NightOps AI

> **Your engineering team clocks out. NightOps clocks in.**

[![Main CI](https://github.com/2004Pruthvi/nightops-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/2004Pruthvi/nightops-ai/actions/workflows/ci.yml)
[![SonarQube Quality Gate](https://sonarcloud.io/api/project_badges/measure?project=2004pruthvi_nightops-ai&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=2004pruthvi_nightops-ai)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=2004pruthvi_nightops-ai&metric=coverage)](https://sonarcloud.io/summary/new_code?id=2004pruthvi_nightops-ai)

Built for the **WeMakeDevs NIGHT SHIFT Hackathon** (December 17–23, 2026), sponsored by **Sonar** and **Future AGI**.

**Demo Video (`<= 3 min`):** [Watch on YouTube](https://youtu.be/PADAcvJsI2U) · **Verified Ready PR:** [PR #2 (Unmerged)](https://github.com/2004Pruthvi/nightops-ai/pull/2) · **SonarQube Cloud:** [Project Dashboard](https://sonarcloud.io/summary/new_code?id=2004pruthvi_nightops-ai)

---

## Problem Statement

Nightly test failures, flaky TypeScript builds, and newly introduced SonarQube code smells routinely queue up overnight and stall teams every morning. Most developer AI tools fail in unattended overnight operation for three practical reasons:

1. **No crash resilience:** Abrupt termination mid-run loses state or repeats external side effects (duplicate branches, duplicate commits, duplicate pull requests).
2. **Unverified fixes:** Generated patches are rarely validated end-to-end against isolated builds, tests, and independent **SonarQube Quality Gates**.
3. **Zero morning accountability:** Engineers wake up to raw terminal logs rather than traceable evidence explaining what broke, what changed, what passed, and what still needs human review.

---

## Solution

**NightOps AI** is a crash-resilient, autonomous overnight SRE agent platform powered by **Future AGI Omega**, **Sonar Tirion**, and **SonarQube Cloud**. While your engineering team sleeps, a five-agent Omega workflow continuously monitors allowlisted GitHub repositories, investigates failed GitHub Actions runs and SonarQube issues, delegates bounded patches to **Tirion** inside isolated `git worktree` sandboxes, verifies patches against local tests and **SonarQube Quality Gates**, opens human-reviewable pull requests (never auto-merging), records **12-question Evidence Passports**, and compiles a **Morning Engineering Report** backed by SQLite checkpoints and an interactive **SRE Command Center**.

---

## Why This Matters to Engineering Teams

- **Closed-loop quality verification:** Omega orchestrates discovery and reasoning, **Tirion** performs all automated source repairs, and **SonarQube Cloud** determines whether a patch actually meets the Quality Gate (`OK`) before a Draft PR is marked Ready for Review.
- **Crash-safe overnight execution:** Checkpoints after every meaningful stage (`DETECTED` -> `INVESTIGATING` -> `INVESTIGATED` -> `REPAIR_PLANNED` -> `REPAIR_STARTED` -> `PATCH_CREATED` -> `TESTING` -> `TESTS_PASSED` -> `SONAR_PENDING` -> `SONAR_PASSED` -> `PR_READY` -> `REPORTED` -> `COMPLETED`) and external GitHub/Git reconciliation survive `SIGKILL` / `taskkill` restarts without duplicate PRs.
- **Trust & least privilege:** Isolated credential-free test execution (`LocalSandbox`), protected path guardrails (`DiffGuard`), prompt-injection delimiters (`<untrusted_repository_data>`), fail-closed SonarQube gates, and zero automatic PR merges.

---

## Architecture

```mermaid
flowchart TB
    subgraph Triggers["Overnight Scheduler (7h default, 10m cadence)"]
        SCH["Omega Durable Scheduler<br/>(node:sqlite + runs/<run-id>/)"]
    end

    subgraph Agents["5-Agent Omega Team (@future-agi/omega-core)"]
        A1["1. SENTINEL<br/>Poll GH Actions & SonarQube<br/>Dedupe + Assign Incident ID"]
        A2["2. INVESTIGATOR<br/>Analyze Logs + Git Diff<br/>Recall Omega Living Memory<br/>Classify & Plan Repair"]
        A3["3. REPAIR ENGINEER<br/>Create Isolated Git Worktree<br/>Supervise Tirion CLI Subagent<br/>Validate Scoped Diff"]
        A4["4. QUALITY GUARDIAN<br/>Sandboxed Typecheck/Lint/Test/Build<br/>Create Draft PR & Poll SonarQube<br/>Enforce Quality Gate (<=2 Retries)"]
        A5["5. MORNING BRIEFING<br/>Build 12-Q Evidence Passports<br/>Render MD, JSON, HTML & Dashboard"]
    end

    subgraph External["External Systems (Least-Privilege Boundaries)"]
        GH["GitHub REST & Actions API<br/>(Allowlisted Repos Only)"]
        TIR["Tirion CLI<br/>(SubagentSupervisor + LocalSandbox)"]
        SQ["SonarQube Cloud Web API<br/>(ce/task, project_status, issues)"]
    end

    subgraph Durability["Persistence & Recovery Plane"]
        SQL["SQLite (nightops.sqlite via node:sqlite)<br/>WorkflowCheckpoints, ToolJournal,<br/>BrainMemory, Incidents, Passports"]
        LOG["Append-Only Audit Logs<br/>runs/<run-id>/events.jsonl<br/>recovery.jsonl, summary.json"]
    end

    subgraph UI["SRE Command Center (apps/api + apps/dashboard)"]
        API["Fastify REST + 10s SSE API<br/>(apps/api)"]
        WEB["React + Vite + Tailwind UI<br/>(apps/dashboard)"]
    end

    SCH --> A1
    A1 -->|Incident Envelope| A2
    A2 -->|ELIGIBLE Plan| A3
    A2 -->|Uncertain / Unsafe| ESC["ESCALATED (Human Review)"]
    A3 -->|Proposed Patch + SHAs| A4
    A4 -->|Tests/Sonar Fail & Retries < 2| A3
    A4 -->|Retries Exhausted or Gate Blocked| ESC
    A4 -->|Verified Draft PR -> Ready PR| A5
    ESC --> A5

    A1 <--> GH
    A1 <--> SQ
    A3 <--> TIR
    A4 <--> GH
    A4 <--> SQ

    Agents <--> SQL
    Agents --> LOG
    SQL --> API
    LOG --> API
    API -->|SSE + REST| WEB
```

### Agent Responsibilities

| # | Agent | Role & Key Guardrails | Primary Modules |
|---|---|---|---|
| 1 | **Sentinel** | Polls allowlisted GitHub Actions & SonarQube Cloud issues, deduplicates via deterministic SHA-256 fingerprints, assigns severity, redacts evidence, and prevents duplicate incidents. | [packages/agents/src/index.ts](packages/agents/src/index.ts), [packages/workflows/src/discovery.ts](packages/workflows/src/discovery.ts) |
| 2 | **Investigator** | Reads confined workspace files & `git diff`, queries Omega Living Memory (`SqliteBrainMemoryBackend`), scores root-cause confidence, and escalates ambiguous/protected failures. | [packages/agents/src/index.ts](packages/agents/src/index.ts), [packages/agents/src/workspace.ts](packages/agents/src/workspace.ts), [packages/agents/src/assessment.ts](packages/agents/src/assessment.ts) |
| 3 | **Repair Engineer** | Provisions an isolated `git worktree` + `nightops/fix-*` branch, wraps repo evidence in `<untrusted_repository_data>` delimiters, runs headless **Tirion**, and enforces `DiffGuard`. | [packages/agents/src/remediation.ts](packages/agents/src/remediation.ts), [packages/integrations/src/git-worktree.ts](packages/integrations/src/git-worktree.ts), [packages/integrations/src/tirion-runner.ts](packages/integrations/src/tirion-runner.ts) |
| 4 | **Quality Guardian** | Runs `typecheck`, `lint`, `test`, and `build` in credential-stripped `LocalSandbox`, opens idempotent Draft PRs, polls real SonarQube PR Quality Gates, retries up to 2x, and promotes verified PRs to Ready (never merges). | [packages/agents/src/remediation.ts](packages/agents/src/remediation.ts), [packages/integrations/src/sandbox-verifier.ts](packages/integrations/src/sandbox-verifier.ts), [packages/integrations/src/sonarqube.ts](packages/integrations/src/sonarqube.ts), [packages/integrations/src/github.ts](packages/integrations/src/github.ts) |
| 5 | **Morning Briefing** | Compiles 12-question **Evidence Passports**, persists new lessons into Omega memory, renders Markdown/JSON/HTML Morning Reports, and surfaces shift/recovery timelines. | [packages/agents/src/morning-briefing.ts](packages/agents/src/morning-briefing.ts), [packages/agents/src/evidence-passport.ts](packages/agents/src/evidence-passport.ts), [packages/reporting/src/render.ts](packages/reporting/src/render.ts) |

---

## Integrations

### Future AGI Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` `1.4.2`)

- **Agents & Typed Handoffs:** `agent`, `tool`, `defineWorkflow`, and `AgentWorkflowRunner` execute the structured five-agent Zod contract chain with `secretsCheck` guardrails across input/output/tool calls.
- **Durable Checkpoints & Scheduling:** `SqliteWorkflowRunStore`, `SqliteOmegaDurableTaskJournalStore`, `SqliteDurableRunStore`, `DurableRunController`, `DurableRunDueTaskScheduler`, and synchronous `workflow.checkpointed` listeners persist every transition to `nightops.sqlite` (via Node 22+ `node:sqlite`).
- **Living Memory:** `NightOpsLessonMemory` ([memory-store.ts](packages/persistence/src/memory-store.ts)) wraps `SqliteBrainMemoryBackend` with mode-isolated (`SHIFT` vs `DEMO`) lesson storage and case-insensitive tag associations.
- **Sandboxed Subagents:** `SubagentSupervisor`, `CommandSubagentRunner`, `FileSubagentSessionStore`, and `LocalSandbox` isolate both Tirion repairs and untrusted verification runs.

### Sonar Tirion & SonarQube Cloud

- **Built with Tirion:** All substantive application modules, remediation flows, tests, and the React dashboard were implemented and iteratively fixed via headless **Tirion CLI** (`tirion.exe`, `chatgpt` / `openai_codex` session logs tracked in [docs/TIRION_PROMPTS.md](docs/TIRION_PROMPTS.md)).
- **Runtime Code Repair:** At runtime, Omega delegates every automated fix to Tirion inside an isolated `git worktree` via `TirionRepairRunner`, stripping NightOps' `GITHUB_TOKEN`, `SONAR_TOKEN`, and Omega LLM keys (`inheritEnv: false`).
- **SonarQube Cloud Gating (`2004pruthvi_nightops-ai`):** Main-branch CI runs [`.github/workflows/ci.yml`](.github/workflows/ci.yml) + `SonarSource/sonarqube-scan-action@v7`. `Quality Guardian` queries `api/ce/task`, `api/qualitygates/project_status`, and `api/issues/search`, enforcing fail-closed behavior (`PENDING`, `WARN`, `ERROR`, `NONE`, `UNAVAILABLE` never convert to `OK`).
- **Vortex Note:** SonarCloud's Free organization plan for `2004pruthvi` has Tirion Vortex disabled (`phase: "disabled"` in `tirion vortex status --json`), so SonarQube Cloud REST Web API + CI scanning serve as the verification authority (documented in [DECISIONS.md](DECISIONS.md)).

---

## Repository Structure

```text
nightops-ai/
  apps/
    api/                   # Fastify REST + 10s SSE API + built SPA static server
    dashboard/             # 5-page industrial dark SRE Command Center (React 19 + Vite + Tailwind v4)
    worker/                # CLI entrypoint (shift:start, shift:status, shift:resume, demo)
  packages/
    agents/                # 5 Omega agents, workspace safety guard, Evidence Passport builder
    integrations/          # GitHub REST/GraphQL, SonarQube Cloud, worktrees, DiffGuard, Tirion & Sandbox runners
    persistence/           # SQLite schema, WAL database, Omega stores, RunLogWriter, ControlStore
    reporting/             # Morning Report composer, MD/JSON/HTML renderers, >=6h run-evidence validator
    shared/                # Strict Zod configs/schemas, state machine, prompt delimiters, secret redaction
    workflows/             # Durable workflows, startup reconciliation, discovery, 7h scheduler
  sandbox/
    deployment-service/    # Target TypeScript service + controlled Scenarios 1–4 fixtures
  scripts/
    validate-run-evidence.ts
  tests/
    unit/                  # Agent, integration client, API/SSE, React jsdom, workspace & scheduler tests
    integration/           # Triage, closed-loop repair, 5-agent pipeline & resilience edge-case tests
    recovery/              # Real OS SIGKILL / taskkill crash recovery across all workflow boundaries
    e2e/                   # Headless Chromium Playwright E2E tests across all 5 dashboard views
  docs/
    ARCHITECTURE.md
    AGENTS.md
    RECOVERY.md
    SECURITY.md
    JUDGING.md
    DEMO.md
    FEEDBACK.md
    SUBMISSION.md
    TIRION_PROMPTS.md
    screenshots/
  runs/                    # Timestamped overnight shift logs (populated on live >=6h shift execution)
  reports/                 # Generated morning reports (.md, .json, .html)
```

---

## Quickstart

### Prerequisites

- **Node.js `>= 22.18.0`** (uses built-in `node:sqlite`)
- **npm `>= 10`**, **Git**
- **Tirion CLI** (`tirion` authenticated for live repairs)
- Local **Ollama** (`ollama pull qwen2.5-coder:3b`) OR an API key for Gemini / OpenAI / Anthropic / OpenRouter / Future AGI

### 1. Clone, Install, and Build

```powershell
# Windows 11 PowerShell (or Linux/macOS bash)
git clone https://github.com/2004Pruthvi/nightops-ai.git
cd nightops-ai
npm ci
npm run build
```

### 2. Configure Environment (`.env`)

```powershell
# Windows 11 PowerShell
Copy-Item .env.example .env
```

```bash
# Linux / macOS
cp .env.example .env
```

Edit `.env` (never commit `.env`):

| Variable | Purpose | Default / Example |
|---|---|---|
| `NIGHTOPS_ALLOWED_REPOS` | Comma-separated allowlisted `owner/repo` targets | `2004Pruthvi/nightops-ai` |
| `SONAR_ORG` / `SONAR_PROJECT_KEY` | SonarQube Cloud org & project key | `2004pruthvi` / `2004pruthvi_nightops-ai` |
| `NIGHTOPS_OMEGA_MODEL` | Omega provider spec (`ollama:...`, `google:...`, `openai:...`, `anthropic:...`, `openrouter:...`, `futureagi:...`) | `ollama:qwen2.5-coder:3b` |
| `OLLAMA_NUM_CTX` | Context window when using local Ollama (`4096` recommended on `<= 8 GB` RAM) | `4096` (or `32768` in `.env.example`) |
| `NIGHTOPS_SHIFT_DURATION_MINUTES` | Target unattended duration in minutes | `420` (7 hours) |
| `NIGHTOPS_POLL_INTERVAL_SECONDS` | Repository polling interval in seconds | `600` (10 minutes) |
| `GITHUB_TOKEN` | Least-privilege fine-grained PAT (`Contents: RW`, `Pull requests: RW`, `Actions: RO`, `Checks: RO`) | *(required for live PRs/CI)* |
| `SONAR_TOKEN` | SonarQube Cloud user token | *(required for live Sonar checks)* |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `AGENTCC_API_KEY` | Optional cloud LLM credentials (not needed for local Ollama) | *(empty by default)* |

---

## Running NightOps AI

### Demo Mode (`DEMO`-Labeled Simulation)

Generates explicitly labeled `DEMO` sample incidents (1 verified `PR_READY`, 1 `ESCALATED`, 1 simulated crash recovery) and Morning Reports without writing to overnight `runs/night-shift.log` evidence. We recommend isolating preview directories so repo `runs/` stays reserved for genuine overnight runs:

**Windows 11 PowerShell:**

```powershell
New-Item -ItemType Directory -Force .nightops\preview | Out-Null
npm run demo -- --workspace .nightops\preview --db .nightops\preview\nightops.sqlite --runs-dir .nightops\preview\runs --reports-dir .nightops\preview\reports
$env:NIGHTOPS_DB_PATH=".nightops/preview/nightops.sqlite"
$env:NIGHTOPS_RUNS_DIR=".nightops/preview/runs"
$env:NIGHTOPS_REPORTS_DIR=".nightops/preview/reports"
npm run start --workspace @nightops/api
# Open http://127.0.0.1:4310
```

**Linux / macOS:**

```bash
mkdir -p .nightops/preview
npm run demo -- --workspace .nightops/preview --db .nightops/preview/nightops.sqlite --runs-dir .nightops/preview/runs --reports-dir .nightops/preview/reports
NIGHTOPS_DB_PATH=.nightops/preview/nightops.sqlite \
NIGHTOPS_RUNS_DIR=.nightops/preview/runs \
NIGHTOPS_REPORTS_DIR=.nightops/preview/reports \
npm run start --workspace @nightops/api
```

### Six-Hour Unattended Shift (`SHIFT` Mode)

```powershell
# Quick single-cycle connectivity & regression smoke check
npm run shift:start -- --once

# Full 7-hour unattended overnight shift (Terminal 1)
npm run shift:start

# Live SRE Command Center Dashboard with 10-second SSE sync (Terminal 2)
npm run start --workspace @nightops/api

# Check persisted shift state & checkpoints anytime
npm run shift:status

# Validate genuine >= 6-hour run logs (rejects DEMO runs, checks monotonic UTC & redaction)
npm run validate:run -- --run runs/<run-id>
```

### Crash Recovery & Automated Verification

```powershell
# Abruptly terminate Terminal 1 during an active shift, then resume without duplicating work:
npm run shift:resume -- --continue

# Run automated verification suites:
npm run typecheck
npm run lint
npm run test:recovery      # Real OS SIGKILL / taskkill crash recovery across all workflow boundaries
npm run test:coverage      # Vitest suites with V8 coverage and LCOV output
npm run test:e2e           # Headless Chromium Playwright E2E across all 5 dashboard views
```

---

## Using the SRE Command Center

Use the **Live | Replay | Demo** switcher in the top command bar to choose an evidence source:

| Mode | What you are looking at | What you can do |
|---|---|---|
| **Live Shift** | The configured SQLite database and persisted shift artifacts, with updates from the live stream. In a genuine running shift, **Shift in progress — awaiting 6h minimum** is a progress status, not a failed validation. An idle scan with no incident is a normal outcome. | Monitor repositories and integrations, inspect incidents, control the live shift, and record a human review when a Passport is available. |
| **Replay Shift** | Recorded artifacts from the selected run. Playback uses the run's original UTC timestamps; changing speed changes how quickly you move through the record, not when anything happened. | Select a run, play/pause/restart, scrub, or jump to a recorded milestone. Replay is read-only and does not call external integrations or alter the live run. A final report is available only if the run recorded one and playback has reached it. |
| **Demo Sandbox** | Clearly labeled simulations in a separate sandbox, not proof of a production repair or the six-hour shift. | Use the scenario selector or **Start Guided Demo** to follow the dashboard tour. Try a repair, a blocked verification, or crash recovery; demo controls, reviews, and resets do not affect the live shift. |

**Follow the evidence.** Start at **Operations Overview** for polling, agent activity, and the run's validation status. Open an incident in **Incident Explorer** for its 12-question **Evidence Passport**: distinguish verified checks from AI assessments, missing data, simulated evidence, and human decisions. Use **Recovery Timeline** to check the interrupted stage, resumed checkpoint, and which duplicate side effects were prevented. For a genuine completed shift, verify the saved artifacts independently with `npm run validate:run -- --run runs/<run-id>`; demo and replay playback do not count toward the minimum.

**Run the morning handoff.** In **Morning Report**, start with the executive counts and the **Critical**, **Requires Review**, and **Informational** action tiers. The charts use recorded counts and provide equivalent data tables. The time-saved calculator multiplies verified repairs by your assumed minutes per repair and divides by 60; it is an estimate, not measured savings. Copy the executive summary, export Markdown/JSON/HTML from the currently displayed report, or choose **Print to PDF** and select your browser's PDF destination. Exports keep the mode visible and do not pull in evidence from a different view.

**Nothing auto-merges.** A passing local check and an `OK` pull-request Quality Gate can make a draft PR ready for review; the main-branch Sonar baseline is not a substitute. The dashboard's approval records a human decision. A person still reviews and merges in GitHub.

---

## Verified Live Execution Evidence & Test Results

### 1. Seven-Hour Unattended Overnight Shift (`runs/25423666-6851-4847-9bab-4db2870c124f`)

- **Duration & Validation:** `2026-12-22T11:49:03.803Z` → `2026-12-22T18:49:04.015Z` (`25,200,212 ms` = `7.00 hours`), `status: "COMPLETED"`, verified exit `0` via `npm run validate:run -- --run runs/25423666-6851-4847-9bab-4db2870c124f --json` (`valid: true`, `errors: []`).
- **Observed Outcome:** `42/42` scheduled 10-minute polls completed cleanly against healthy `main` (`IDLE_POLL`, `210` workflows and `210` jobs inspected, `0` SonarQube issues, `0` poll errors); **`7/7` hourly and closeout regression checks passed (`229/229` tests, `0` failed, `0` timeouts)** under the configured `NIGHTOPS_REGRESSION_TIMEOUT_MS=240000` limit, with [morning-report.md](runs/25423666-6851-4847-9bab-4db2870c124f/morning-report.md) generated at closeout. *(An earlier Dec 18 7.00-hour baseline run, `runs/6a6eff21-5379-421a-aa54-8021036627b6`, completed `42/42` polls with `5/7` passing checks and `2` timeouts at `~121s`, driving the configurable timeout and `TIMEOUT` classification fix.)*

### 2. Live Autonomous Remediation + Real OS Crash Recovery + Verified Ready PR #2 (`runs/04431c84-dbbf-48c4-814d-e924c8c1be82`)

- **Target Controlled Failure:** Branch [`demo/controlled-regression`](https://github.com/2004Pruthvi/nightops-ai/commit/5dbf9ee06111abebad92a4a6d52dfa38c310fa12) (`5dbf9ee`, failing GitHub Actions run [`50446664650`](https://github.com/2004Pruthvi/nightops-ai/actions/runs/50446664650) on `sandbox/deployment-service/tests/metrics.test.ts:41`).
- **Detection & Investigation (`INC-20261219-c0ea1f9342d51fab`):** **Sentinel** + **Investigator** (`google:gemini-3.5-flash-lite`) corroborated exact failure line `metrics.ts:52` (`maxErrorRate + metrics.errorRate`) at `confidence: 0.99` (`ELIGIBLE`).
- **Isolated Tirion Repair & Local Verification:** Attempt 1 self-healed to Attempt 2 (`nightops/fix-inc-20261219-c0ea1f9342d51fab-a2`); headless **Tirion** (`subagent_session_979a5ed3-dd6c-454e-b754-24106737a292`) changed 1 file (`sandbox/deployment-service/src/metrics.ts`, `+1/-1`). Local verification moved tests from **`224 passed, 2 failed`** to **`238 passed, 0 failed`** (`typecheck`, `lint`, `test`, `build` exit `0`), pushed `223cb70c29e7cbdb43fda9511bc052d19305e8f2`, and opened **Draft PR #2**.
- **Real OS Termination & Checkpoint Resume:** Worker PID `13824` was forcibly killed (`taskkill /F /T /PID 13824`) mid-`SONAR_PENDING` while PR `#2` was awaiting analysis. `npm run shift:resume` resumed from checkpoint `remediation:INC-20261219-c0ea1f9342d51fab:a2:SONAR_PENDING` in **`97,670 ms`**, prevented duplicate execution (`duplicatesPrevented: ["sentinel", "investigator", "tirion"]`), and reused **PR #2** without creating a second branch or PR.
- **SonarQube Cloud PR Gate & Ready PR (Unmerged):** Polled **SonarQube Cloud PR #2** to **`OK`** (`Analysis 05745b97-0e5a-4209-ba42-847c3132ca61`, CE task `AaKNQ3QQaNQeS-asnMM5`, **`100.0%` new coverage**, `0` bugs/vulnerabilities/smells/duplications — [PR #2 SonarCloud Gate](https://sonarcloud.io/dashboard?id=2004pruthvi_nightops-ai&pullRequest=2)), promoted **[PR #2](https://github.com/2004Pruthvi/nightops-ai/pull/2) to Ready for Review (UNMERGED)**, wrote the 12-question **Evidence Passport**, persisted the `PR_READY` lesson into Omega Living Memory, and generated the [Morning Engineering Report](runs/04431c84-dbbf-48c4-814d-e924c8c1be82/morning-report.md).

### 3. Latest Local Suite & E2E Verification

- `npm run typecheck` · `npm run lint` · `npm run build` — **Passed (exit `0`)**
- `npm run test:coverage -- --maxWorkers=1` — **`27/27` test files, `278/278` tests passed** (including all OS-kill `tests/recovery/` suites); **`88.32%` stmts · `76.88%` branches · `87.55%` funcs · `91.94%` lines**
- `npm run test:e2e -- --workers=1` — **`8/8` Playwright Chromium tests passed** (5 views, responsive `1920x1080` down to `390x844`, exports, Guided Demo, Replay)
- `npm run validate:run -- --run runs/25423666-6851-4847-9bab-4db2870c124f --json` — **`valid: true` (`25,200,212 ms` = `7.00h`, `42/42` polls, `7/7` passing regression checks)**

---

## Dashboard Screenshots (`LIVE`, `REPLAY`, and `DEMO MODE` Views)

Screenshots `01`–`05` were captured live against Fastify (`http://127.0.0.1:4310`) serving persisted run `04431c84-dbbf-48c4-814d-e924c8c1be82`; screenshot `06` replays the `7.00h` overnight run `6a6eff21`; screenshot `07` shows the isolated `DEMO MODE` Guided Demo:

### 1. Operations Overview (`LIVE SHIFT` — `04431c84`)
![Operations Overview showing verified repair KPIs, 5-agent workflow pipeline, SonarQube main baseline, and live event stream](docs/screenshots/01-operations-overview.png)

### 2. Agent Control Room & Live Handoffs (`LIVE SHIFT` — `04431c84`)
![Agent Control Room showing Sentinel, Investigator, Repair Engineer, Quality Guardian, and Morning Briefing cards with chronological handoffs](docs/screenshots/02-agent-control-room.png)

### 3. Incident Explorer & 12-Question Evidence Passport (`LIVE SHIFT` — PR #2 Verified Facts)
![Incident Explorer showing INC-20261219-c0ea1f9342d51fab and all 12 structured Evidence Passport cards with provenance badges](docs/screenshots/03-incident-explorer-passport.png)

### 4. Recovery Timeline & Side-Effect Idempotency Journal (`LIVE SHIFT` — Real `taskkill` Recovery)
![Recovery Timeline showing checkpoint before interruption, real SONAR_PENDING interruption, PR_READY resume in 97s, prevented duplicates, and side-effect journal](docs/screenshots/04-recovery-timeline.png)

### 5. Morning Report (`Good morning, Pruthvi. Here is what happened while you were asleep.`)
![Morning Report dashboard view showing PR #2 ready for review, SonarCloud 100% coverage conditions, regression failure diagnostic, and prioritized action tiers](docs/screenshots/05-morning-report.png)

### 6. Replay Shift — Validated 7.00-Hour Run (`6a6eff21-5379-421a-aa54-8021036627b6`)
![Replay Shift showing read-only playback at 51/51 of the validated 7.00h 42-poll overnight run with 5/7 regression checks and 2 timeouts](docs/screenshots/06-replay-7h-shift.png)

### 7. Demo Sandbox & Interactive Guided Demo (`DEMO MODE · SIMULATED SANDBOX`)
![Demo Sandbox Guided Demo Scene 1 clearly labeled DEMO MODE with isolated synthetic repair metrics](docs/screenshots/07-demo-sandbox.png)

---

## Security Boundaries & Trust Guarantees

See [docs/SECURITY.md](docs/SECURITY.md) for full details:

- **Allowlisted Repositories Only:** Unlisted repos fail closed (`SECURITY_REJECTED`).
- **Branch & Merge Locks:** Code strictly enforces `^nightops/fix-[a-z0-9-]+-a[0-9]+$` branches, blocks pushes to `main`/`master`, and implements **zero auto-merge endpoints**.
- **Stripped Child Environment:** Quality Guardian and Tirion run under `LocalSandbox({ inheritEnv: false })` with explicitly supplied settings. Verification uses a temporary npm configuration. These controls do not provide an OS sandbox; see [isolation limitations](docs/SECURITY.md#guarantees--isolation-limitations).
- **Prompt Injection & Blast-Radius Defense:** Untrusted logs/sources are fenced in `<untrusted_repository_data>` delimiters, editable paths reject `.github/**`, `.env*`, `sonar-project.properties`, lockfiles, and secret patterns, and `DiffGuard` blocks `@ts-ignore`, `eslint-disable`, `NOSONAR`, `.skip()`, and oversized diffs.
- **Fail-Closed Verification:** Any missing, timed-out, `PENDING`, `WARN`, `ERROR`, or `UNAVAILABLE` SonarQube gate blocks PR promotion.

---

## Verification & Documentation Links

- **Verification:** [Test matrix and coverage policy](docs/TESTING.md) · [GitHub Actions CI](https://github.com/2004Pruthvi/nightops-ai/actions/workflows/ci.yml) · [SonarQube Cloud](https://sonarcloud.io/summary/new_code?id=2004pruthvi_nightops-ai). Check the exact commit or PR for current results.
- **Evidence:** [Passport and run audit](docs/EVIDENCE.md) · [Recovery](docs/RECOVERY.md). A genuine six-hour run must be validated from its recorded artifacts; demo fixtures do not qualify.
- **Architecture and trust:** [Architecture](docs/ARCHITECTURE.md) · [Agent team](docs/AGENTS.md) · [Security](docs/SECURITY.md) · [Judging rubric](docs/JUDGING.md).
- **Hackathon deliverables:** [Demo video (`<= 3 min`)](https://youtu.be/PADAcvJsI2U) · [Submission guide](docs/HACKATHON_SUBMISSION.md) · [Submission checklist](docs/SUBMISSION.md) · [Demo and judge guide](docs/DEMO.md) · [Feedback](docs/FEEDBACK.md) · [Tirion prompts](docs/TIRION_PROMPTS.md).

---

## Known Limitations & Future Improvements

- **SonarCloud Free Org Vortex Limitation:** Tirion's `vortex` integration requires org-level Vortex enablement not available on the current Free SonarCloud org plan, so live SonarQube verification is driven through SonarQube Cloud CI scans and REST Web API endpoints.
- **Single-Host Local State:** Persistence (`nightops.sqlite` + `runs/`) and isolated `git worktree` sandboxes target a single developer host or container rather than multi-node distributed scheduling.
- **Docker Optionality on Local Host:** `Dockerfile` and `docker-compose.yml` are provided for containerized deployments, while local Windows verification ran natively via stripped `LocalSandbox` processes because Docker Desktop is not installed on the development machine.
- **Future Improvements:** Interactive Slack/Discord morning digest webhooks, Vortex interactive pre-patch verification once org-enabled, multi-repository worktree pooling, and signed webhook triggers alongside scheduled polling.

---

## AI Tools Used

- **Sonar Tirion (`tirion.exe` `v0.4.0.980`):** Primary coding agent used to scaffold the monorepo, implement core packages, workers, Omega workflows, tests, and the React dashboard, remediate SonarQube Cloud findings, and generate bounded runtime patches inside isolated `git worktree` sandboxes ([docs/TIRION_PROMPTS.md](docs/TIRION_PROMPTS.md)).
- **Future AGI Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` `1.4.2`):** Runtime multi-agent framework orchestrating the five agents, durable workflow checkpoints (`node:sqlite`), Living Memory (`SqliteBrainMemoryBackend`), sandboxed subagent execution (`LocalSandbox`), and secret-redaction guardrails.
- **Google Gemini (`google:gemini-3.5-flash-lite`):** Cloud LLM provider powering Omega agents during live end-to-end remediation and crash-recovery validation (`runs/04431c84-dbbf-48c4-814d-e924c8c1be82`).
- **Ollama (`ollama:qwen2.5-coder:3b` / `qwen2.5-coder:7b`):** Local open-weights LLM runtime configured for zero-API-cost offline and 7-hour unattended overnight execution (`runs/25423666-6851-4847-9bab-4db2870c124f` and `runs/6a6eff21-5379-421a-aa54-8021036627b6`).
- **Google Antigravity:** Supplementary AI tool used for architecture design, task coordination, test/browser QA verification, and documentation auditing (while substantive codebase implementation and repairs were executed through Tirion).

---

## License

Licensed under the [Apache License 2.0](LICENSE).
