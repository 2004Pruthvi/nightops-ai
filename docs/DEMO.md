# NightOps AI — Demo Video Script & Recording Guide (2:55 Runtime)

**Target Duration:** `2 minutes 55 seconds` (leaves a 5-second safety margin under the 3:00 limit).
**Resolution:** `1920x1080` screen capture at 30/60 fps with crisp terminal font (`>= 14pt`) and the NightOps dashboard open at `http://127.0.0.1:4310`.

---

## Pre-Recording Preparation

1. Have **four browser tabs** pinned cleanly before pressing Record:
   - Tab 1: NightOps AI — `Operations Overview` (`http://127.0.0.1:4310`)
   - Tab 2: GitHub Repository (`2004Pruthvi/nightops-ai` — Actions failed run + verified NightOps PR)
   - Tab 3: SonarQube Cloud (`2004pruthvi_nightops-ai` — Quality Gate `OK`, `0` issues + PR analysis check)
   - Tab 4: NightOps AI — `Recovery Timeline` & `Morning Report` ready for navigation
2. Have **two PowerShell terminals** side-by-side cleanly (`git log`, `runs/<run-id>/`, and a worker terminal ready to kill & resume with `npm run shift:resume -- --continue`, or replay verified `test:recovery` / live shift crash).
3. Keep all credentials hidden — never display `.env` contents on screen.

---

## Timed Storyboard & Narration Script

### `0:00 – 0:15` (15s) — The Overnight Engineering Problem
- **Visual:** Start on `Operations Overview` (`#080C10` command center) and flash a brief slide/terminal split showing a failing GitHub Actions CI run overnight.
- **Narration:**
  > "Engineers routinely push code at 6 PM, go to sleep, and wake up to broken CI pipelines and SonarQube code smells stalling morning standup. NightOps AI is an autonomous, crash-resilient overnight SRE team built with Future AGI Omega, Sonar Tirion, and SonarQube Cloud."

### `0:15 – 0:35` (20s) — Built with Tirion & Remediated via SonarQube Cloud
- **Visual:** Show `git log --oneline` / `docs/TIRION_PROMPTS.md` highlighting Tirion sessions (`e352e66`, `96dc4a2`, `a01d80b`, `30b0079`), then switch to SonarQube Cloud showing historical fixes (e.g., `S2871`, `S6845`) and the green main Quality Gate (`OK`, `0` bugs/vulnerabilities/smells, `87.4%` coverage).
- **Narration:**
  > "The entire TypeScript platform was built and iteratively refined using Sonar's Tirion coding agent. When SonarQube Cloud caught real bugs and accessibility smells during development, Tirion remediated them cleanly—keeping main green with zero open issues."

### `0:35 – 1:00` (25s) — GitHub Actions Failure + Omega Detection & Investigation
- **Visual:** Show an actual failed GitHub Actions CI run on GitHub -> cut to `Operations Overview` and `Agent Control Room` / `Incident Explorer`, clicking into the detected incident's **12-question Evidence Passport** (`Overview 1–5`).
- **Narration:**
  > "During an unattended shift, our Omega-powered Sentinel polls allowlisted GitHub Actions and SonarQube findings, deduplicates incidents, and hands evidence to Investigator—which reads sandboxed files, queries Omega's persistent `SqliteBrainMemoryBackend`, identifies the root cause with line citations, and escalates unsafe issues automatically."

### `1:00 – 1:30` (30s) — Tirion Repair + Independent Quality Guardian Verification & SonarQube PR Gate
- **Visual:** Show the `Diff & Verification (6–10)` tab on the Evidence Passport (unified diff, `before -> after` test counts passing in stripped `LocalSandbox`, SonarQube PR Quality Gate `OK`, and the Draft -> Ready PR without merge).
- **Narration:**
  > "For eligible fixes, Repair Engineer isolates a `git worktree` branch and delegates the smallest patch to headless Tirion—with zero GitHub or Sonar tokens in its sandbox. Quality Guardian then runs typecheck, lint, tests, and build independently, opens a Draft PR, and only marks it Ready when SonarQube Cloud confirms Quality Gate OK—never auto-merging."

### `1:30 – 2:05` (35s) — Abrupt Process Termination & Crash-Safe Checkpoint Recovery
- **Visual:** In Terminal 1, abruptly kill the running worker (`Ctrl+C` / `taskkill`) mid-incident. Run `npm run shift:status`, then run `npm run shift:resume -- --continue`. Switch to **Page 4 — Recovery Timeline** in the dashboard showing the saved checkpoints, unexpected crash interruption marker, resumed stage, and **`Duplicate PR creation prevented`** chip + idempotency journal.
- **Narration:**
  > "Reliability matters most when a process crashes at 3 AM. Watch what happens when we abruptly kill the worker mid-workflow and restart with `shift:resume`. Using SQLite checkpoints, tool journals, and external GitHub reconciliation, Omega resumes from the exact saved stage without recreating branches or duplicate pull requests."

### `2:05 – 2:25` (20s) — Genuine 6+ Hour Overnight Log & Verified Pull Request
- **Visual:** Run `npm run validate:run -- --run runs/<your-shift-run-id>` in terminal (showing monotonic UTC duration `>= 6.0` hours and clean validation), then briefly show the real verified Ready Pull Request on GitHub with passing checks.
- **Narration:**
  > "Over our genuine unattended 6-plus-hour run, NightOps wrote append-only UTC event logs audited by `validate:run`, tracked idle polling windows honestly, and left verified pull requests waiting safely for human review."

### `2:25 – 2:50` (25s) — Morning Report & Human Sign-Off
- **Visual:** Switch to **Page 5 — Morning Report** (`Good morning, Pruthvi. Here is what happened while you were asleep.`), scroll cleanly through *What We Fixed*, *What We Could Not Fix*, *What Needs Your Attention*, *Recovery Events*, and *Export Markdown / HTML*. Click back briefly to local Human Review approval button.
- **Narration:**
  > "At morning standup, engineers open one clear briefing showing what NightOps fixed, what it responsibly escalated, exact SonarQube gates, crash recoveries, and direct PR links—ready for fast human approval."

### `2:50 – 2:55` (5s) — Closing Tagline
- **Visual:** Full-screen `NightOps AI` top banner on `Operations Overview`.
- **Narration:**
  > "Your engineering team clocks out. NightOps clocks in."
