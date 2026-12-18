# NightOps AI — Hackathon Submission Checklist & Draft Posts

> **Event:** WeMakeDevs NIGHT SHIFT Hackathon (December 17–23, 2026) — Sonar & Future AGI
> **Target Tracks:** `$1,500` Best Use of Both Tools + Best Morning Report Bonus

---

## 1. Submission Checklist

Start with the [submission guide](HACKATHON_SUBMISSION.md) and [judging rubric](JUDGING.md). Use the [test matrix](TESTING.md) and [evidence audit](EVIDENCE.md) to check the exact artifacts you plan to submit.

| # | Deliverable | Status | Link / Evidence Reference |
|---|---|---|---|
| 1 | **Public GitHub Repository** (created during Dec 17–23 window, Open Source `LICENSE`, `README.md`, zero secrets) | **Ready** | `https://github.com/2004Pruthvi/nightops-ai` (Initial commit `884ca68` on `2026-12-17`, Apache-2.0 [LICENSE](../LICENSE), [README.md](../README.md)) |
| 2 | **SonarQube Cloud Project** | **Confirm on submission** | [Project dashboard](https://sonarcloud.io/summary/new_code?id=2004pruthvi_nightops-ai). Verify the current main baseline and link the actual PR analysis for any claimed repair. |
| 3 | **Built with Sonar Tirion + Runs on Future AGI Omega** | **Ready** | `packages/*`, `apps/*`, [docs/TIRION_PROMPTS.md](TIRION_PROMPTS.md), [docs/JUDGING.md](JUDGING.md) (`@future-agi/omega-core`, `omega-sdk`, `omega-memory` `1.4.2`) |
| 4 | **Genuine >= 6-Hour Unattended Run Log (`runs/<run-id>/`)** | **Pending User Run** | Run `npm run shift:start` (`420` min target), validate via `npm run validate:run -- --run runs/<run-id>`, commit `runs/` + `reports/` before submitting |
| 5 | **Real Crash Recovery Proof & Verified Ready PR** | **Pending User Live Shift** | See the [recovery suites](RECOVERY.md#4-automated-crash-recovery-test-scenarios-testsrecovery). For a live claim, link the recorded interruption, resumed checkpoint, and verified unmerged PR when available. |
| 6 | **Dashboard & Evidence Screenshots** | **Demo Ready / Final Pending** | Demo preview screenshots captured in [docs/screenshots/](screenshots/); capture live `SHIFT` run screenshots + SonarQube Quality Gate + PR screenshot after overnight run |
| 7 | **<= 3-Minute Demo Video** | **Pending Recording** | Record using exact timed storyboard in [docs/DEMO.md](DEMO.md) (`2:55` script + `5s` margin), paste URL here: `<INSERT_VIDEO_URL>` |
| 8 | **Honest Tirion & Omega Feedback Form** | **Drafted** | Prepared in [docs/FEEDBACK.md](FEEDBACK.md) — add final live >=6h shift notes before submitting form |
| 9 | *(Optional Swag / Bonus Draw)* Star `future-agi/omega` + Share Morning Report / Posts | **Optional Pending** | Star `https://github.com/future-agi/omega` and publish edited drafts below manually (never auto-published) |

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
• Validating <INSERT_HOURS> hours of recorded overnight execution from UTC logs

Repo: https://github.com/2004Pruthvi/nightops-ai
SonarQube Cloud: https://sonarcloud.io/summary/new_code?id=2004pruthvi_nightops-ai
Demo (<3 min): <INSERT_VIDEO_URL>

#NightShiftHackathon #WeMakeDevs #Sonar #Tirion #SonarQube #FutureAGI #Omega #SRE #DevOps #AI
```
*(Tip: Use LinkedIn's `@` autocomplete to tag official WeMakeDevs, Sonar, and Future AGI pages before posting.)*

### Draft X Thread *(280-Character Limit Safe)*

**Post 1/3 (Hook + Video / Morning Report Screenshot):**
```text
"Your engineering team clocks out. NightOps clocks in."

Built NightOps AI for the @WeMakeDevs Night Shift Hackathon w/ Sonar & Future AGI: 5 Omega agents monitor CI, delegate fixes to Tirion, verify SonarQube Quality Gates & deliver a Morning Report. 🧵👇
```

**Post 2/3 (Crash Resilience + Engineering Proof):**
```text
Why most overnight agents break in production: crashes duplicate PRs or ship untested patches.

NightOps persists SQLite checkpoints and idempotency keys, runs Tirion in a separate worktree with a stripped environment, and never auto-merges. See the linked checks for test and gate evidence.
```

**Post 3/3 (Run Results + Links):**
```text
After a real <INSERT_HOURS>h unattended run + live crash-recovery test, you wake up to one clean Evidence Passport briefing.

Repo: https://github.com/2004Pruthvi/nightops-ai
Demo: <INSERT_VIDEO_URL>
```
