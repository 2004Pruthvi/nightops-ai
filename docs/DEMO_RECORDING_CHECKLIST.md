# NightOps AI — Pre-Recording Demo Checklist (`<= 3:00` Video)

## 1. Environment & Clean Screen Setup
- [ ] Run `npm run build` in `C:\Users\pruth\.gemini\antigravity\scratch\nightops-ai` so `apps/dashboard/dist/site` matches the latest code.
- [ ] Start local dashboard server cleanly in Terminal 1: `npm run start --workspace @nightops/api` -> confirm `NightOps API listening` at `http://127.0.0.1:4310`.
- [ ] Open Chrome/Edge at **`1920x1080`** (or `1440x900` crisp 100% scale, dark mode, bookmarks bar hidden, notifications Do-Not-Disturb ON).
- [ ] Prepare 4 clean browser tabs in order:
  1. `http://127.0.0.1:4310/` (NightOps Dashboard on **Operations Overview** in **LIVE SHIFT** mode showing run `04431c84`)
  2. `https://github.com/2004Pruthvi/nightops-ai/pull/2` (Verified Ready-for-Review **PR #2**, unmerged, showing 1 file changed `+1/-1` and green checks)
  3. `https://sonarcloud.io/dashboard?id=2004pruthvi_nightops-ai&pullRequest=2` (**SonarCloud PR #2 Quality Gate `OK`**, `100.0%` new coverage, `0` issues)
  4. `https://sonarcloud.io/summary/new_code?id=2004pruthvi_nightops-ai` (**SonarCloud Main Baseline Quality Gate `OK`**)
- [ ] Prepare Terminal 2 (large `16pt` JetBrains Mono font, `.env` CLOSED and NEVER printed) ready with ONE command to flash if helpful:
  ```powershell
  npm run validate:run -- --run runs/6a6eff21-5379-421a-aa54-8021036627b6 --json
  ```

## 2. Privacy & Security Sweep Before Hitting Record
- [ ] Confirm `.env` is NOT open in any editor tab or terminal scrollback.
- [ ] Confirm no tokens (`GITHUB_TOKEN`, `SONAR_TOKEN`, `GEMINI_API_KEY`, `TIRION_VORTEX_TOKEN`) appear anywhere on screen.
- [ ] Confirm browser extensions / personal notifications are muted.

## 3. Recording Verification
- [ ] Microphone levels crisp, zero fan/background echo, mouse pointer slightly enlarged or steady pacing.
- [ ] Record end-to-end run targeting **`2:45 – 2:55`** (`< 3:00` hard cap).
- [ ] Watch back once cleanly to confirm:
  - No clipped panels or unreadably small font.
  - Genuine **LIVE SHIFT** (`04431c84`), **REPLAY SHIFT** (`6a6eff21` `7.00h`), and **PR #2** / **SonarCloud PR #2** clearly visible.
  - Explicitly clear framing that PR #2 was NOT auto-merged (`OPEN`, `Ready for review`).
- [ ] Upload unlisted/public video URL and paste it into `docs/SUBMISSION.md` + `docs/FINAL_JUDGES_REVIEW.md`.
