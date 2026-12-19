# NightOps AI — Live Demo & Verification Runbook

## 1. Launching the Command Center Locally (`http://127.0.0.1:4310`)

```powershell
cd C:\Users\pruth\.gemini\antigravity\scratch\nightops-ai
npm ci
npm run build
npm run start --workspace @nightops/api
```

Open `http://127.0.0.1:4310/`.

## 2. Inspecting the Live Recorded Artifacts

1. **LIVE SHIFT (`04431c84-dbbf-48c4-814d-e924c8c1be82`):**
   - Already persisted in `.nightops/nightops.sqlite` and `runs/04431c84-dbbf-48c4-814d-e924c8c1be82/`.
   - Explore **Operations Overview** (`1` incident, `1` verified repair, `1` ready PR, `1` recovery, `100.0%`), **Agent Control Room** (Chronological handoffs & durations), **Incident Explorer** (`INC-20261219-c0ea1f9342d51fab` Diff + SonarQube + 12-Question Evidence Passport), **Recovery Timeline** (`taskkill` mid-`SONAR_PENDING` -> `shift:resume` in `97.67s`), and **Morning Report**.
2. **REPLAY SHIFT (`6a6eff21-5379-421a-aa54-8021036627b6` — 7.00h Run):**
   - Click **Replay Shift** -> select `6a6eff21-5379-421a-aa54-8021036627b6` -> drag Timeline Scrubber to `51/51` (or click **Play** at `50x`).
   - Confirm independent CLI validation in a shell:
     ```powershell
     npm run validate:run -- --run runs/6a6eff21-5379-421a-aa54-8021036627b6 --json
     ```
     Expected: `"valid": true`, `"elapsedHours": 7.000005...`, `"pollCount": 42`.
3. **DEMO SANDBOX & Guided Demo:**
   - Click **Demo Sandbox** -> click **Start Guided Demo** -> step through Scenes 1–8 (`full-suite`, `ts-compile`, `sonar-smell`, `crash-recovery`, `verification-blocked`, etc.). Completely isolated in memory/temp store; zero mutations to live DB or GitHub.

## 3. Running an Independent Pull-the-Plug Test Without Affecting Live Data

```powershell
# Runs 6 automated real OS termination crash-recovery scenarios against isolated temp repos + local mock servers:
npm run test:recovery
```

To inspect real CLI status anytime without modifying state:

```powershell
npm run shift:status -- --json
```
