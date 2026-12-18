# Testing and Coverage

Use Node.js 22.18.0 or later, npm, and Git. Install dependencies with `npm ci`. Playwright uses Chromium: install it with `npx playwright install chromium` if no supported system browser is present, or set `PLAYWRIGHT_CHROME_PATH` to a compatible executable.

## Test matrix

| Layer | Command | What it checks |
|---|---|---|
| Type and lint | `npm run typecheck` and `npm run lint` | Strict TypeScript project references and type-aware ESLint. |
| Unit and fixture integration | `npm test` | Shared schemas and redaction, scheduler, storage, integration clients, API/SSE, the React dashboard, and the deployment-service fixture. Integration tests exercise handoffs, repair/verification, and failure paths with controlled dependencies. |
| Focused dashboard unit tests | `npx vitest run tests/unit/dashboard.test.tsx` | Live/replay/demo state, replay controls, Guided Demo, incident navigation, diff and Passport, Agent Inspector, report, and SSE resilience. jsdom tests semantics and behavior, not browser layout. |
| Recovery | `npm run test:recovery` | Real child-process termination at controlled boundaries and state-machine validation. See [the five recovery suites](RECOVERY.md#4-automated-crash-recovery-test-scenarios-testsrecovery). |
| Production build | `npm run build` | Builds TypeScript packages and bundles the Vite dashboard served by Fastify. Run this before E2E. |
| Browser E2E | `npm run test:e2e -- --workers=1` | Built dashboard against an isolated Fastify server: Live telemetry, read-only replay, simulated guidance, local human review, and exports. Responsive assertions cover 1920×1080, 1366×768, 1280×720, 768×1024, and 390×844; tests check page-level horizontal overflow and collect console/page errors. |

## Coverage policy

`npm run test:coverage` runs the Vitest suites with V8 and emits a text summary plus `coverage/lcov.info`. The [Vitest configuration](../vitest.config.mts) includes source under `packages/`, `apps/`, and `sandbox/deployment-service/src/`. Playwright is separate and does not contribute to this LCOV file. There is no local Vitest percentage threshold configured; do not present a target or a historical result as a current measurement.

[CI](../.github/workflows/ci.yml) runs install, typecheck, lint, coverage, and build. Its SonarQube scan consumes LCOV on `main` pushes and same-repository PRs. Report counts and coverage from the actual run; use the correct branch or PR analysis for a Quality Gate claim. A local green build is not proof that a SonarQube finding has cleared.

Fixture output and automated recovery are useful engineering evidence, not a replacement for a genuine unattended `SHIFT` run. Validate submission artifacts using the [run audit guide](EVIDENCE.md#runsrun-id-audit-format).
