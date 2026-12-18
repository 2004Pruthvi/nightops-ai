# NightOps AI — Judge-Ready Upgrade Checklist (`IMPROVEMENTS.md`)

> Developed inside an isolated worktree (`feat/judge-ready-v2`) to preserve the active overnight shift (`runs/6a6eff21-5379-421a-aa54-8021036627b6`) completely untouched.
> Core code upgrades are delegated to Sonar **Tirion** cleanly across scoped sprints, followed by independent Vitest, crash-recovery, Playwright E2E, Chromium screenshot, and static/Sonar checks.

---

## Phase 0 — Codebase Audit & Baseline Verification
- [x] Read `README.md`, `TASKS.md`, `DECISIONS.md`, `docs/*.md`, `package.json`, `.github/workflows/ci.yml`, `sonar-project.properties`, `eslint.config.mjs`.
- [x] Inspect active runtime state: worker `PID 21152` actively running genuine unattended overnight shift `6a6eff21-5379-421a-aa54-8021036627b6` (`20` idle polls, `3` passing regression checks, `0` failures); Fastify API `PID 17504` serving `http://127.0.0.1:4310/`.
- [x] Diagnose why `127.0.0.1:4310/` appears mostly empty (`0/5`, `Quality gate: No data`, `Last checkpoint: Not recorded`) during an active healthy idle shift: `overview()` hides `pollsCompleted`, `idleCycles`, `lastCycleAtUtc`, `regressionChecks`, repository list, scheduler epoch IDs, integration health, and staged `6h` progress telemetry.
- [x] Create isolated git worktree (`../nightops-ai-v2`) on branch `feat/judge-ready-v2` with clean `npm ci` and separate test storage.
- [x] Run full baseline suite (`typecheck`, `lint`, `test:coverage`: 24/24 files, 218/218 tests, `90.32%` stmts / `94.42%` lines; `test:recovery`: 3/3 files, 8/8 tests; `build`: OK; `test:e2e`: 2/2).

---

## Sprint 1 (P0) — Honest Runtime Telemetry, Three Dashboard Modes & Full Recovery Coverage
- [x] **P0.1 Genuine Monitoring & Integration Telemetry (`apps/api`, `packages/shared`, `packages/reporting`):**
  - Exposed `repositoriesMonitored`, `scansCompleted`, `successfulScans`, `failedScans`, `pollErrorsCount`, `lastCycleAtUtc`, `nextCycleAtUtc`, `regressionChecks`, `schedulerStatus`, `healthySummary`, `verifiedSuccessRate` (`null` when denominator `0`), `averageRepairDurationMs` (`null` when `0` repairs), `lastSchedulerCheckpointId`, and staged `evidenceValidation` status (`IN_PROGRESS_BELOW_MIN`, `MIN_HOURS_REACHED`, `VALIDATED`, `INVALID`) without altering strict `>= 6h` validation rules.
  - Added safe non-secret `GET /api/integrations` (+ lightweight `integrationsSummary` in `/api/overview`) reporting `GitHub`, `SonarQube Cloud` (with opt-in `probe=1` main baseline clearly marked `neverSubstitutesPrGate`), `Future AGI Omega`, and `Sonar Tirion`.
  - Added operational per-agent states (`IDLE`, `WAITING`, `SCANNING`, `INVESTIGATING`, `REPAIRING`, `VERIFYING`, `RETRYING`, `BLOCKED`, `ESCALATED`, `COMPLETED`, `OFFLINE`, `PAUSED`), tool allowlists, retry counts, evidence refs, memory hit counts, and `GET /api/logs/export` sanitized `.jsonl` export.
- [x] **P0.2 Three Strictly Isolated Dashboard Modes (`LIVE SHIFT`, `REPLAY SHIFT`, `DEMO SANDBOX`):**
  - **LIVE SHIFT:** Default mode reading strictly persisted live SQLite & `runs/<run-id>/` artifacts + 10s SSE updates.
  - **REPLAY SHIFT (`GET /api/replay/runs`, `GET /api/replay/runs/:runId`):** Strictly read-only reconstruction of persisted `events.jsonl`, `recovery.jsonl`, `summary.json`, `incidents/*.json`, and `morning-report.json` with zero external calls or DB writes.
  - **DEMO SANDBOX (`GET/POST /api/demo/*`):** Completely isolated sandbox store (never touches live `nightops.sqlite`, repo `runs/`, or repo `reports/`) supporting 9 interactive scenarios (`full-suite`, `end-to-end-repair`, `ts-compile`, `unit-test`, `sonar-smell`, `retry-success`, `low-confidence-escalation`, `crash-recovery`, `verification-blocked`), pause/resume/stop, human approval state, and reset.
- [x] **P0.3 Isolated Crash Recovery Coverage (`tests/recovery/`):**
  - Verified real OS kills for SonarQube CE polling (`sonar`), Morning Briefing/reporting closeout (`briefing-crash.test.ts` + fixed idempotent `NightOpsLessonMemory.reinforce`), and consecutive multi-crash restarts (`repeated-crash.test.ts`) — **5/5 recovery files, 11/11 tests passed**; full suite **26/26 files, 225/225 tests passed (`91.38%` stmts / `95.29%` lines)**; Playwright E2E **2/2 passed**.

---

## Sprint 2 (P1) — Premium SRE Command Center Dashboard & Interactive Workflows (`apps/dashboard`)
- [x] **P1.1 Design Token & Top Command Bar (`LayoutShell.tsx`, `styles.css`):**
  - Dark industrial theme tokens (`#080C10`, `#10161D`, `#151E27`, `#263340`, `#40E59A` emerald, `#38BDF8` cyan, `#F5B942` amber, `#F87171` critical, `#A78BFA` purple AI activity).
  - Compact top bar with NightOps logo, `Live | Replay | Demo` mode switcher, shift status & clock, integration health pill, last sync indicator, Pause/Resume/Stop controls, and **"Start Guided Demo"** button.
  - Interactive Replay Transport Bar (`Play/Pause/Restart`, `1x/2x/5x/10x/50x`, scrubber, jump-to Incident/Repair/Recovery/Final Report, original UTC timestamps) and isolated Demo Scenario Selector.
- [x] **P1.2 Operations Overview (`OperationsOverviewPage.tsx`):**
  - Immediate 5-second clarity status banner + 8 meaningful KPI cards in a symmetric 4×2 desktop grid (`N/A` on `0` denominator).
  - Actual `6h` execution progress bar with calm non-alarming live status text.
  - Interactive 5-agent workflow diagram, Repository & Integration Health cards (Omega, Tirion, SonarQube, GitHub), Latest Verified Repair summary, CI/Stage BarChart with readable X-axis labels + fallback table, and Searchable/Filterable/Downloadable Live Log Stream with auto-scroll toggle & bounded history.
- [x] **P1.3 Five-Agent Control Room (`AgentControlRoomPage.tsx`):**
  - Interactive 5-agent pipeline with retry (`Quality Guardian -> Repair Engineer`) and escalation (`Investigator -> Escalation`) arcs, single-incident tracer, and clickable native `<dialog>` Agent Inspector (showing tools, retries, last recorded update, sanitized inputs/outputs, and evidence refs — never private CoT or secrets).
- [x] **P1.4 Incident Explorer, DiffViewer & 12-Question Evidence Passport (`IncidentExplorerPage.tsx`, `DiffViewer.tsx`, `Passport.tsx`):**
  - Search + repo/severity/agent/outcome/date filters + sorting + pagination + URL deep linking (`/incidents/:id`).
  - 9-tab incident investigation workspace (`Overview`, `Root Cause`, `Agent Activity`, `Code Changes`, `Verification`, `SonarQube`, `Evidence Passport`, `Recovery`, `Human Review`).
  - Upgraded GitHub-style `DiffViewer` (Unified vs Side-by-Side split toggle, line numbers, multi-file jump nav, syntax token highlighting via React nodes, expandable context).
  - Flagship human-readable **Evidence Passport** cards replacing raw JSON dumps, complete with Completeness indicator, Provenance labels (`Verified Fact` vs `AI Assessment` vs `Missing` vs `Simulated` vs `Human Decision`), Copy Evidence, Download JSON/MD, Printable view, and Raw JSON toggle.
- [x] **P1.5 Recovery Timeline, Morning Report & Guided 8-Scene Demo (`RecoveryTimelinePage.tsx`, `MorningReportPage.tsx`, `GuidedDemo.tsx`):**
  - Visual Recovery Timeline highlighting crash stage, saved checkpoints, prevented duplicates, reconciled side effects, and recovery latency.
  - Morning Report with prioritized action tiers (`Critical`, `Requires Review`, `Informational`), real Recharts charts when incidents exist + accessible table fallback, configurable estimated engineering hours saved formula, MD/JSON/HTML/Print-PDF export, and Copy Executive Summary.
  - Interactive 8-scene **Start Guided Demo** tour navigating real views in ~60–90s.

---

## Sprint 3 (P1/P2) — Comprehensive Verification, Docs & Judge Audit
- [x] **P1.6 Quality, Accessibility & Responsive Verification:**
  - Removed explicit `tabIndex={0}` from non-interactive scroll/evidence containers (`ui.tsx`, `DiffViewer.tsx`, `IncidentInvestigation.tsx` `<pre>`, `Passport.tsx`) for `typescript:S6845` compliance, replaced bare `NaN` with `Number.NaN` in `MorningReportPage.tsx`, and fixed visual layout issues caught during Chromium inspection (offscreen `.skip` clip-path, 4×2/3×2 KPI grids, readable chart X-axis ticks, unwrapped table headers, stacked agent card facts, and non-clipping Split Diff wrapping).
  - Verified clean execution of `npm run typecheck`, `npm run lint`, `npm run build`, `npm run test:recovery`, `npm run test:coverage`, and Playwright E2E across `1920x1080`, `1366x768`, `1280x720`, `768x1024`, and `390x844` with zero horizontal overflow or console errors.
- [x] **P2.1 Documentation & Submission Pack (`README.md`, `docs/*`):**
  - Updated `README.md`, `docs/ARCHITECTURE.md`, `docs/AGENTS.md`, `docs/RECOVERY.md`, `docs/SECURITY.md` (explicit local worktree/sandbox isolation guarantees & limitations), `docs/DEMO.md` (30s/90s/3m scripts + 20 judge Q&As + demo-day checklist), `docs/SUBMISSION.md`; created `docs/TESTING.md`, `docs/EVIDENCE.md`, and `docs/HACKATHON_SUBMISSION.md`.
  - Refreshed `docs/screenshots/01..05.png` from genuine upgraded Chromium UI renders (`DEMO MODE`).
