# NightOps AI — Demo Fallback Plan

If live external networks (GitHub API, SonarCloud, or cloud LLM quota) are slow, rate-limited, or offline during a live judge walkthrough, follow this zero-downtime fallback ladder—while remaining 100% transparent about what is recorded vs simulated.

## Tier 1 — Primary Live Server Serving Recorded Persisted Artifacts (Recommended Default)
- **Requirement:** Zero internet needed once `npm run build` + `npm run start --workspace @nightops/api` are running locally on `http://127.0.0.1:4310/`.
- **What still works offline:**
  - **LIVE SHIFT** renders `.nightops/nightops.sqlite` + `runs/04431c84-dbbf-48c4-814d-e924c8c1be82/` directly (`INC-20261219-c0ea1f9342d51fab`, diff, Tirion session output, SonarQube conditions, `recovery.jsonl`, Evidence Passport, Morning Report Markdown/JSON/HTML downloads). *(Only the optional "Integration probe" button calls external GitHub/SonarQube APIs.)*
  - **REPLAY SHIFT** replays both `04431c84` and the 7.00-hour validated run `6a6eff21-5379-421a-aa54-8021036627b6` completely from disk with original UTC timestamps.
  - **DEMO SANDBOX** & **Start Guided Demo** run all 8 scenes cleanly offline inside isolated temporary state.

## Tier 2 — Local Automated Pull-the-Plug Proof Offline
- If you want to demonstrate real OS process termination live on camera without touching GitHub:
  ```powershell
  npx vitest run tests/recovery/remediation-crash.test.ts -t "recovers from real process termination at sonar"
  ```
  This spawns a real child OS process, kills it abruptly at the exact SonarQube boundary with `taskkill` / `SIGKILL`, resumes from SQLite checkpoints, and asserts `POST /pulls` was called strictly once (`~15s`).

## Tier 3 — Static Backup Media
- All verified dashboard screens (`01`–`07`) are preserved in `docs/screenshots/`, and the raw run artifacts (`summary.json`, `events.jsonl`, `recovery.jsonl`, `morning-report.md`) are committed under `runs/` and `reports/` for offline inspection.
