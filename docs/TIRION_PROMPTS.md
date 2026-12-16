# NightOps AI — Sequential Implementation Prompts for Tirion

> **Compliance Rule:** Per WeMakeDevs NIGHT SHIFT rules, **Tirion** must perform all substantive code generation, implementation, tests, dashboard UI, and SonarQube issue fixes. Antigravity produces architecture specs, coordinates phases, runs/verifies tests, and reviews diffs.

---

## Pre-Flight Before Running Phase 2 Prompt in Tirion

1. Create a **public GitHub repository** (e.g., `nightops-ai`) during the Dec 17–23, 2026 hackathon window.
2. Connect that GitHub repository to **SonarQube Cloud** (note your `<SONAR_ORG>` and `<SONAR_PROJECT_KEY>`).
3. Inside your local `nightops-ai` folder (`C:\Users\pruth\.gemini\antigravity\scratch\nightops-ai`), open Tirion and connect Vortex:
   ```powershell
   cd C:\Users\pruth\.gemini\antigravity\scratch\nightops-ai
   tirion
   # inside Tirion TUI run:
   /config vortex
   ```
   *(Or for headless CI/automation: `tirion vortex setup --cloud eu --organization <ORG> --project <KEY> < token.txt` — adjust `--cloud us` if your SonarQube Cloud org is on the US region).*

---

## Phase 2 Prompt — Scaffold Monorepo, CI, Sonar Config & Sample Target Service

Copy and run the following exact prompt inside **Tirion** (from `C:\Users\pruth\.gemini\antigravity\scratch\nightops-ai`):

```text
Read TASKS.md, DECISIONS.md, docs/ARCHITECTURE.md, docs/AGENTS.md, docs/RECOVERY.md, docs/SECURITY.md, and docs/JUDGING.md completely before editing anything.

Implement PHASE 2 only: scaffold the NightOps AI npm-workspaces TypeScript monorepo, CI/SonarQube configuration, and the sandbox target application (`sandbox/deployment-service`).

Strict technical requirements:
1. Root configuration:
   - `package.json`: `"name": "nightops-ai"`, `"private": true`, `"type": "module"`, `"engines": { "node": ">=22.18.0" }`, npm workspaces `["apps/*", "packages/*", "sandbox/*"]`.
   - Install official Future AGI Omega packages under the `@future-agi` namespace ONLY (`@future-agi/omega-core@^1.4.2`, `@future-agi/omega-sdk@^1.4.2`, `@future-agi/omega-memory@^1.4.2`) — NEVER use `@omega/*`.
   - Include shared dependencies/devDependencies appropriate for the monorepo: `zod`, `fastify`, `typescript`, `tsx`, `vitest`, `@vitest/coverage-v8`, `eslint`, `@eslint/js`, `typescript-eslint`, `@types/node`.
   - Root npm scripts (implement working workspace wiring or clear entrypoints so every script executes cleanly): `build`, `typecheck`, `lint`, `test`, `test:coverage`, `test:recovery`, `shift:start`, `shift:status`, `shift:resume`, `demo`.
   - `tsconfig.base.json` with strict TypeScript (`"strict": true`, `"noUncheckedIndexedAccess": true`, `"exactOptionalPropertyTypes": true`, `"target": "ES2023"`, `"module": "NodeNext"`, `"moduleResolution": "NodeNext"`).
   - `eslint.config.mjs` with strict TypeScript lint rules (disallowing unused vars, `any` without reason, etc.).
   - `.gitignore` (ignoring `node_modules/`, `dist/`, `.env`, `.env.*` except `.env.example`, `*.sqlite*`, `coverage/`, `.nightops/`, `.scannerwork/`).
   - `.env.example` documenting all required and optional variables (`GITHUB_TOKEN`, `NIGHTOPS_ALLOWED_REPOS`, `SONAR_TOKEN`, `SONAR_ORG`, `SONAR_PROJECT_KEY`, `SONAR_HOST_URL`, `NIGHTOPS_OMEGA_MODEL`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `AGENTCC_API_KEY`, `NIGHTOPS_DB_PATH`, `NIGHTOPS_SHIFT_DURATION_MINUTES`, `NIGHTOPS_POLL_INTERVAL_SECONDS`, `NIGHTOPS_MAX_REPAIR_RETRIES`, `NIGHTOPS_MAX_CHANGED_FILES`, `NIGHTOPS_MAX_DIFF_LINES`, `NIGHTOPS_API_PORT`, `TIRION_VORTEX_CLOUD`, `TIRION_VORTEX_ORGANIZATION`, `TIRION_VORTEX_PROJECT`).
   - `LICENSE` (Apache-2.0).
   - `sonar-project.properties` configured cleanly for TypeScript sources (`packages/`, `apps/`, `sandbox/deployment-service/src/`), Vitest LCOV coverage path (`coverage/lcov.info`), and test directories.

2. Workspace package & app skeletons (clean typed TypeScript modules exporting initial placeholders/types so workspace builds & typechecks pass):
   - `packages/shared`: initial config loader (`loadConfig` using Zod), `redactSecrets()` utility + unit tests in `tests/unit/redaction.test.ts`, and core incident/passport Zod types matching `docs/AGENTS.md` and `docs/RECOVERY.md`.
   - `packages/persistence`, `packages/integrations`, `packages/agents`, `packages/workflows`, `packages/reporting`: initial `package.json`, `tsconfig.json`, and minimal typed `src/index.ts`.
   - `apps/worker`: initial CLI entrypoint supporting `--help`, `shift:start`, `shift:status`, `shift:resume`, `demo` command routing (clearly returning not-yet-implemented or Phase 2 scaffold status where Phase 3+ handlers will attach).
   - `apps/api`: initial Fastify server scaffold (`health` endpoint).
   - `apps/dashboard`: React + Vite + Tailwind + TypeScript minimal app shell with the SRE dark color tokens (`#080C10`, `#10161D`, `#151E27`, `#263340`, `#40E59A`, `#38BDF8`, `#F5B942`, `#F87171`).
   - `scripts/validate-run-evidence.ts`: initial placeholder or CLI scaffold.

3. Sample Target Application (`sandbox/deployment-service`):
   - Build a genuine, clean TypeScript deployment reliability service with:
     - `DeploymentEvent` processing & validation
     - Deployment success rate calculation (`calculateDeploymentSuccessRate`)
     - Service health evaluator (`evaluateServiceHealth` based on success rate, rollback rate, p95 latency, error budget)
     - UTC/timezone-aware release summary generator (`generateReleaseSummary`)
   - Comprehensive unit tests (`sandbox/deployment-service/src/*.test.ts`) passing on `main`.
   - Controlled, reproducible scenario definitions in `sandbox/deployment-service/scenarios/README.md` and helper injector scripts (`sandbox/deployment-service/scenarios/inject.ts`) clearly labeled as controlled demo scenarios:
     - Scenario 1: Success rate calculation regression (fails unit test)
     - Scenario 2: Timezone/date boundary defect in release summary
     - Scenario 3: Genuine SonarQube maintainability code smell (high cognitive complexity)
     - Scenario 4: Unrepairable external dependency / missing auth config defect (must escalate)

4. GitHub Actions CI & Container Parity:
   - `.github/workflows/ci.yml`: runs `npm ci`, `npm run typecheck`, `npm run lint`, `npm run test:coverage`, `npm run build`, and `SonarSource/sonarqube-scan-action@v7` with `fetch-depth: 0` (using `SONAR_TOKEN` secret cleanly; skips Sonar scan safely if `SONAR_TOKEN` is absent on forks).
   - `Dockerfile` and `docker-compose.yml` for Linux containerized execution parity.

After writing all files:
- Run `npm install` (outside sandbox only if registry requires), `npm run typecheck`, `npm run lint`, `npm run test:coverage`, and `npm run build`.
- Fix any errors or SonarQube/Vortex findings before finishing.
- Do NOT fabricate any test output; report exact files created and exact command results.
```

---

## Upcoming Sequential Prompts (To Be Generated & Verified After Each Phase)
- **Phase 3 Prompt:** SQLite schema (`node:sqlite`), Omega `SqliteWorkflowRunStore` + `AgentWorkflowRunner` 2-agent pipeline (`Sentinel` + `Investigator`), `shift:start` / `shift:status` / `shift:resume`, and first process crash-recovery proof.
- **Phase 4 Prompt:** GitHub Actions client, SonarQube Cloud Web API client, isolated `git worktree` + `SubagentSupervisor` Tirion runner, Quality Guardian local + Sonar verification loop.
- **Phase 5 Prompt:** Full 5-agent Omega pipeline, `SqliteBrainMemoryBackend` integration, 12-question Evidence Passport builder, Morning Report generators (`md`, `json`, `html`).
- **Phase 6 Prompt:** External crash-window reconciler + automated real `SIGKILL`/`taskkill` recovery & idempotency tests (`npm run test:recovery`).
- **Phase 7 Prompt:** 7-hour overnight scheduler + `runs/<run-id>/` logger + `scripts/validate-run-evidence.ts`.
- **Phase 8 Prompt:** Fastify SSE API + 5-page SRE Command Center React Dashboard + Playwright E2E + `DEMO` mode.
- **Phase 9 Prompt:** >=85% coverage completion, edge-case hardening, and SonarQube Quality Gate remediation.
- **Phase 10 Prompt:** Final README, Demo Video script, Honest Feedback, and Submission checklist.
