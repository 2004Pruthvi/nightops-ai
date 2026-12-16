# NightOps AI — System Architecture

> **Your engineering team clocks out. NightOps clocks in.**

NightOps AI is an autonomous, crash-resilient overnight Site Reliability Engineering (SRE) agent platform powered by **Future AGI Omega** and **Sonar Tirion + SonarQube Cloud**. It continuously monitors allowlisted GitHub repositories, diagnoses failed GitHub Actions workflows and open SonarQube findings, isolates repairs in dedicated `git worktree` branches, delegates minimal patches to **Tirion**, independently validates tests and **SonarQube Quality Gates**, opens human-reviewable pull requests (never auto-merging), records **Evidence Passports**, and compiles an evidence-backed **Morning Engineering Report**.

---

## 1. End-to-End Closed-Loop Architecture

```mermaid
flowchart TB
    subgraph Triggers["Overnight Scheduler (7h default, 10-15m cadence)"]
        SCH["Omega Durable Scheduler<br/>(node:sqlite + runs/<run-id>/)"]
    end

    subgraph Agents["5-Agent Omega Team (@future-agi/omega-core)"]
        A1["1. SENTINEL<br/>Poll GH Actions & SonarQube<br/>Dedupe + Assign Incident ID"]
        A2["2. INVESTIGATOR<br/>Inspect Failed Logs + Git Diff<br/>Recall Omega Living Memory<br/>Classify & Plan Repair"]
        A3["3. REPAIR ENGINEER<br/>Create Isolated Git Worktree<br/>Supervise Tirion CLI Subagent<br/>Capture & Validate Minimal Diff"]
        A4["4. QUALITY GUARDIAN<br/>Sandboxed Typecheck/Lint/Test/Build<br/>Create Draft PR & Poll SonarQube<br/>Enforce Quality Gate (<=2 Retries)"]
        A5["5. MORNING BRIEFING<br/>Synthesize Evidence Passports<br/>Render MD, JSON, HTML & Dashboard"]
    end

    subgraph External["External Systems (Least-Privilege Boundaries)"]
        GH["GitHub REST & Actions API<br/>(Allowlisted Repos Only)"]
        TIR["Tirion CLI + Vortex<br/>(SubagentSupervisor + LocalSandbox)"]
        SQ["SonarQube Cloud Web API<br/>(ce/task, project_status, issues)"]
    end

    subgraph Durability["Persistence & Recovery Plane"]
        SQL["SQLite (nightops.sqlite via node:sqlite)<br/>WorkflowCheckpoints, ToolJournal,<br/>BrainMemory, Incidents, Passports"]
        LOG["Append-Only Audit Logs<br/>runs/<run-id>/events.jsonl<br/>recovery.jsonl, summary.json"]
    end

    subgraph UI["SRE Command Center"]
        API["Fastify API + SSE Stream<br/>(apps/api)"]
        WEB["React + Vite + Tailwind UI<br/>(apps/dashboard)"]
    end

    SCH --> A1
    A1 -->|Incident Envelope| A2
    A2 -->|Auto-Repairable Plan| A3
    A2 -->|Uncertain / Unsafe| ESC["ESCALATED (Human Review)"]
    A3 -->|Proposed Patch + SHAs| A4
    A4 -->|Tests/Sonar Fail & Retries < 2| A3
    A4 -->|Retries Exhausted or Gate Blocked| ESC
    A4 -->|Verified Draft PR -> Ready PR| A5
    ESC --> A5

    A1 <--> GH
    A1 <--> SQ
    A3 <--> TIR
    TIR -.->|Vortex Guide/Verify/Solve| SQ
    A4 <--> GH
    A4 <--> SQ

    Agents <--> SQL
    Agents --> LOG
    SQL --> API
    LOG --> API
    API -->|SSE + REST| WEB
```

---

## 2. Tie-Break Integration Sequence (Omega ↔ Tirion ↔ SonarQube)

This loop is the centerpiece of NightOps AI and directly fulfills the 20-point Integration tie-breaker criterion:

```mermaid
sequenceDiagram
    autonumber
    participant O as Omega Orchestrator
    participant GH as GitHub Actions / REST
    participant T as Tirion (SubagentSupervisor)
    participant S as Isolated Sandbox Runner
    participant Q as SonarQube Cloud

    O->>GH: Poll failed workflow runs & job logs
    O->>Q: Query open findings (api/issues/search)
    O->>O: Sentinel & Investigator correlate root cause + checkpoint
    O->>O: Repair Engineer creates isolated git worktree & branch
    O->>T: Invoke headless `tirion --prompt -` in LocalSandbox (no GH/SQ tokens)
    Note over T,Q: When Vortex is configured, Tirion checks guidelines & runs pre-verify
    T-->>O: Minimal code diff + summary JSON + exit code
    O->>O: Validate diff size, file count, editable path allowlist + checkpoint
    O->>S: Run typecheck, lint, unit/regression tests, build (no secrets in env)
    S-->>O: Test evidence (before/after) + LCOV coverage + checkpoint
    O->>GH: Push repair branch & open DRAFT PR (idempotent key)
    O->>Q: Poll Compute Engine task (api/ce/task) -> analysisId
    O->>Q: Fetch Quality Gate (api/qualitygates/project_status?pullRequest=...)
    alt Quality Gate == OK AND Tests Passed
        O->>GH: Mark PR Ready for Review (NEVER auto-merge)
        O->>O: Finalize Evidence Passport -> COMPLETED
    else Quality Gate == ERROR/WARN AND retries < 2
        O->>T: Retry with SonarQube findings + test failure context
    else Quality Gate Unknown / Unavailable OR retries == 2
        O->>O: Keep PR Draft / Mark BLOCKED or ESCALATED for morning human review
    end
```

---

## 3. Repository & Package Layout

```text
nightops-ai/
  apps/
    worker/                # CLI & daemon runner (`shift:start`, `shift:status`, `shift:resume`, `demo`)
    api/                   # Fastify REST + SSE server reading SQLite + runs/ artifacts
    dashboard/             # React + Vite + Tailwind + Lucide + Recharts SRE Command Center
  packages/
    shared/                # Zod schemas, incident lifecycle types, secret redaction, config loader
    persistence/           # node:sqlite database, Omega WorkflowRunStore/ToolJournal/BrainMemory adapters
    integrations/          # GitHub REST/Actions client, SonarQube Web API client, Git worktree & Tirion runner
    agents/                # 5 Omega agents, strict tool registries, prompt-injection sanitizer, Evidence Passport builder
    workflows/             # Omega defineWorkflow incident graph, crash recovery, external reconciler, 7h scheduler
    reporting/             # Morning Report generator (MD, JSON, standalone HTML)
  sandbox/
    deployment-service/    # Target TypeScript application with meaningful tests & Scenarios 1–4
  tests/
    unit/                  # Agent decision, schema, redaction, state machine, error-handling tests
    integration/           # Multi-agent Omega handoff & mocked GitHub/Sonar/Tirion closed-loop tests
    recovery/              # Real child-process SIGKILL / taskkill crash recovery & duplicate-prevention tests
    e2e/                   # Playwright dashboard verification tests
  scripts/
    validate-run-evidence.ts  # Audits runs/<run-id>/ timestamps, duration, redaction, and work summary
  runs/                    # Timestamped overnight shift logs (`events.jsonl`, `recovery.jsonl`, `summary.json`, etc.)
  reports/                 # Generated `morning-report.md`, `morning-report.json`, `morning-report.html`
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
  .github/
    workflows/             # CI build, test, coverage, and SonarQube Cloud analysis
  TASKS.md
  DECISIONS.md
```

---

## 4. External API Contracts Verified in Phase 0

### 4.1 GitHub REST & Actions API (`apiVersion: 2022-11-28`)
- `GET /repos/{owner}/{repo}/actions/runs` — list workflow runs (`status=completed`, `conclusion=failure` filtering)
- `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs` — inspect failed jobs & failing step names
- `GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs` — download job failure logs (followed through GitHub's 302 redirect, sanitized and bounded before LLM exposure)
- `GET /repos/{owner}/{repo}/pulls?head={owner}:{branch}&state=all` — idempotent PR existence check before creating a PR
- `POST /repos/{owner}/{repo}/pulls` — create Draft Pull Request (`draft: true`)
- `PATCH /repos/{owner}/{repo}/pulls/{pull_number}` or GraphQL `markPullRequestReadyForReview` — promote from Draft to Ready only after tests + SonarQube Quality Gate pass (Note: GitHub REST `PATCH /pulls/{id}` updates title/body/state; marking a draft PR ready uses GitHub GraphQL `markPullRequestReadyForReview` mutation! Verify and implement both cleanly in `packages/integrations`).

### 4.2 SonarQube Cloud Web API (`https://sonarcloud.io`)
- `GET /api/ce/task?id={ceTaskId}` — poll Compute Engine task until `status === "SUCCESS"` (or fail/block on `FAILED`/`CANCELED`/timeout), capturing `analysisId`.
- `GET /api/ce/component?component={projectKey}` — inspect recent CE activity for a project/branch/PR when `ceTaskId` is discovered asynchronously via GitHub Actions check runs.
- `GET /api/qualitygates/project_status?projectKey={key}&pullRequest={pr}` (or `branch={branch}` / `analysisId={id}`) — retrieve `projectStatus.status` (`OK`, `ERROR`, `WARN`, `NONE`) and condition metrics.
- `GET /api/issues/search?componentKeys={key}&resolved=false` (optionally scoped by `branch` or `pullRequest`) — list open bugs, vulnerabilities, code smells, severity, file, and line.
- `GET /api/measures/component?component={key}&metricKeys=bugs,vulnerabilities,code_smells,coverage,duplicated_lines_density` — collect before/after quality metrics for Evidence Passports.

### 4.3 Tirion CLI Headless Interface (`v0.4.0.980`)
- Invoked non-interactively in an isolated git worktree via:
  ```text
  tirion --cd <worktree> --prompt - --mode build --format result-json --prompt-permission-mode allow-and-record --timeout <seconds> --result-file <path> --output-last-message <path> --output-schema @<schema.json>
  ```
- Prompt delivered via `stdin` (never interpolated through a shell string), supervised by Omega's `SubagentSupervisor` + `CommandSubagentRunner` + `LocalSandbox`.
- Vortex status checked via `tirion vortex status --json`; headless Vortex env vars (`TIRION_VORTEX_TOKEN`, `TIRION_VORTEX_CLOUD`, `TIRION_VORTEX_ORGANIZATION`, `TIRION_VORTEX_PROJECT`) supported optionally when authorized.

---

## 5. Cross-Platform Compatibility (Windows 11 + Linux)
- Built-in `node:sqlite` (`DatabaseSync`) works identically on Windows 11 and Linux with zero native addon compilation.
- All process execution (`git`, `npm`, `npx`, `tirion`) uses argument arrays (`spawn` with `shell: false` where supported or direct executable resolution without concatenating shell commands).
- Process termination recovery tests support both POSIX `SIGKILL` and Windows process termination (`child.kill("SIGKILL")` / `taskkill /F /T /PID`).
- Local execution uses isolated `git worktree` + stripped-env `LocalSandbox`; `Dockerfile` and `docker-compose.yml` provide Linux container deployment parity.
