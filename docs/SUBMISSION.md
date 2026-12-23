# NightOps AI — Hackathon Submission Checklist & Draft Posts

> **Event:** WeMakeDevs NIGHT SHIFT Hackathon (December 17–23, 2026) — Sonar & Future AGI
> **Target Tracks:** `$1,500` Best Use of Both Tools + Best Morning Report Bonus

---

## 1. Submission Checklist

Start with the [submission guide](HACKATHON_SUBMISSION.md) and [judging rubric](JUDGING.md). Use the [test matrix](TESTING.md) and [evidence audit](EVIDENCE.md) to check the exact artifacts you plan to submit.

| # | Deliverable | Status | Link / Evidence Reference |
|---|---|---|---|
| 1 | **Public GitHub Repository** (created during Dec 17–23 window, Open Source `LICENSE`, `README.md`, zero secrets) | **Ready** | `https://github.com/2004Pruthvi/nightops-ai` (Initial commit `884ca68` on `2026-12-17`, Apache-2.0 [LICENSE](../LICENSE), [README.md](../README.md)) |
| 2 | **SonarQube Cloud Project** | **Passing (`OK`)** | [Main project dashboard](https://sonarcloud.io/summary/new_code?id=2004pruthvi_nightops-ai) (`84.1%` coverage, `0` bugs/smells/vulnerabilities/hotspots) · [PR #2 Quality Gate (`OK`, `100.0%` new coverage)](https://sonarcloud.io/dashboard?id=2004pruthvi_nightops-ai&pullRequest=2) |
| 3 | **Built with Sonar Tirion + Runs on Future AGI Omega** | **Ready** | `packages/*`, `apps/*`, [docs/TIRION_PROMPTS.md](TIRION_PROMPTS.md), [docs/JUDGING.md](JUDGING.md) (`@future-agi/omega-core`, `omega-sdk`, `omega-memory` `1.4.2`) |
| 4 | **Genuine >= 6-Hour Unattended Run Log (`runs/25423666-6851-4847-9bab-4db2870c124f`)** | **Verified (`7.00h`)** | Validated exit `0` via `npm run validate:run -- --run runs/25423666-6851-4847-9bab-4db2870c124f --json` (`42/42` polls, `210` workflows/jobs inspected, **`7/7` passing regression checks (`229/229` tests, `0` timeouts)**; supersedes Dec 18 baseline `6a6eff21`) |
| 5 | **Real Crash Recovery Proof & Verified Ready PR** | **Verified Live** | [Live Run `04431c84`](../runs/04431c84-dbbf-48c4-814d-e924c8c1be82/morning-report.md): OS `taskkill /F /T` mid-`SONAR_PENDING` -> `shift:resume` (`97,670 ms`, `duplicatesPrevented: sentinel, investigator, tirion`) -> [Verified Ready PR #2 (UNMERGED)](https://github.com/2004Pruthvi/nightops-ai/pull/2) + [`tests/recovery/`](RECOVERY.md#4-automated-crash-recovery-test-scenarios-testsrecovery) |
| 6 | **Dashboard & Evidence Screenshots** | **Verified Ready** | Live `SHIFT` (`04431c84`), `REPLAY` (`6a6eff21` `7.00h`), and `DEMO MODE` screenshots captured in [docs/screenshots/](screenshots/) |
| 7 | **<= 3-Minute Demo Video** | **Ready** | [NightOps AI Demo Video (`<= 3 min`)](https://youtu.be/PADAcvJsI2U) (recorded per [docs/DEMO.md](DEMO.md)) |
| 8 | **Honest Tirion & Omega Feedback Form** | **Ready** | Prepared in [docs/FEEDBACK.md](FEEDBACK.md) with observed 7h + live PR #2 field notes (submit via hackathon portal) |
| 9 | *(Optional Swag / Bonus Draw)* Star `future-agi/omega` + Share Morning Report / Posts | **Ready** | Starred [`future-agi/omega`](https://github.com/future-agi/omega) · [LinkedIn Post](https://lnkd.in/p/dxU6Dtar) · [X Thread](https://x.com/ds_pruthvi/status/2135745789230235843) |

---

## 2. Draft Social Posts *(Review & Replace Bracketed Placeholders Before Publishing Manually)*

> **Reminder:** Never publish with placeholder values! Fill `<INSERT_HOURS>`, `<INSERT_PR_URL>`, `<INSERT_REPO_LINK>`, and `<INSERT_VIDEO_URL>` only after your genuine >= 6-hour run and demo video are complete.

### Draft LinkedIn Post

```text
"Your engineering team clocks out. NightOps clocks in."

For the WeMakeDevs NIGHT SHIFT Hackathon with Sonar and Future AGI, I built NightOps AI — an autonomous, crash-resilient overnight SRE agent team that keeps working while you sleep and wakes you up with verifiable evidence.

Instead of blindly opening AI pull requests, 5 Future AGI Omega agents enforce a strict quality loop:

1. Sentinel — Polls allowlisted GitHub Actions workflows & SonarQube Cloud findings without duplicate triage
2. Investigator — Reads logs, diffs & Omega Living Memory (SqliteBrainMemoryBackend), escalating unsafe changes
3. Repair Engineer — Isolates a git worktree branch and delegates minimal patches to Sonar Tirion in a credential-free sandbox
4. Quality Guardian — Runs typecheck, lint, tests & build, opens a Draft PR, and only marks it Ready when SonarQube Cloud Quality Gate passes (zero auto-merges)
5. Morning Briefing — Generates a 12-question Evidence Passport & Morning Report ("Good morning, Pruthvi. Here is what happened while you were asleep.")

Hardest engineering lessons along the way:
• Proving real OS crash recovery across taskkill/SIGKILL checkpoints — including catching a Windows process-tree race where grandchildren exited milliseconds before the worker parent
• Keeping local verification and the PR-specific SonarQube gate independent; see the linked CI and analysis for current results
• Validating 7.00 hours of recorded overnight execution (`25423666-6851-4847-9bab-4db2870c124f`: 42/42 polls, 7/7 passing regression checks) from append-only UTC logs + completing live PR #2 crash recovery (`04431c84`)

Repo: https://github.com/2004Pruthvi/nightops-ai
Verified Ready PR #2: https://github.com/2004Pruthvi/nightops-ai/pull/2
SonarQube Cloud: https://sonarcloud.io/summary/new_code?id=2004pruthvi_nightops-ai
Demo (<3 min): https://youtu.be/PADAcvJsI2U

#NightShiftHackathon #WeMakeDevs #Sonar #Tirion #SonarQube #FutureAGI #Omega #SRE #DevOps #AI
```
*(Tip: Use LinkedIn's `@` autocomplete to tag official WeMakeDevs, Sonar, and Future AGI pages before posting.)*

### Draft X Thread *(280-Character Limit Safe)*

**Post 1/3 (Hook + Video / Morning Report Screenshot):**
```text
"Your engineering team clocks out. NightOps clocks in."

Built NightOps AI for the @WeMakeDevs Night Shift hackathon w/ @SonarSource & @FutureAGI_: 5 Omega agents monitor CI, fix via Tirion, verify SonarQube Gates & write a Morning Report. 🧵👇
```

**Post 2/3 (Crash Resilience + Engineering Proof):**
```text
Why most overnight agents break in production: crashes duplicate PRs or ship untested patches.

NightOps persists SQLite checkpoints & idempotency keys, runs Tirion in an isolated worktree with stripped env, and never auto-merges. Survived live taskkill mid-PR poll in 97s.
```

**Post 3/3 (Run Results + Links):**
```text
Validated a genuine 7.00h unattended run (42/42 polls, 7/7 passing regression checks) + live crash-recovery Ready PR #2 (100% SonarCloud new coverage, 0 issues).

Repo: https://github.com/2004Pruthvi/nightops-ai
PR #2: https://github.com/2004Pruthvi/nightops-ai/pull/2
Demo: https://youtu.be/PADAcvJsI2U
```
