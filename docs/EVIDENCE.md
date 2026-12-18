# Evidence Passport and Run Audit

Use **Incident Explorer → Evidence Passport** to inspect an incident without reading raw logs first. The [Zod schema](../packages/shared/src/evidence-passport.ts) defines the persisted shape; the [dashboard component](../apps/dashboard/src/components/Passport.tsx) decides how to label each answer.

## Twelve questions

| # | Question | Recorded fields or interpretation |
|---|---|---|
| 1 | What failed? | Summary, category, workflow/job identifiers or SonarQube issue keys when present. |
| 2 | When did it fail? | Failure and detection timestamps in UTC. A known detection time does not fill in an unknown failure time. |
| 3 | What evidence was collected? | Sanitized log excerpts, referenced files, and a before-change Sonar snapshot if available. |
| 4 | What was the likely root cause? | Investigator assessment with confidence and supporting citations. |
| 5 | Why was this repair selected? | Recorded repair-selection rationale, not evidence that the repair worked. |
| 6 | Which files changed? | Recorded paths and insertion/deletion counts. |
| 7 | What did Tirion produce? | Session, branch, commit identifiers, diff availability, and summary. Check **Code Changes** for the recorded diff. |
| 8 | What were the tests before? | Reported counts and failing test names, when captured. |
| 9 | What were the tests after? | Counts, newly passing names, local check exit codes and timeouts, and build/typecheck/lint results. |
| 10 | What did SonarQube report? | Gate status, analysis/CE task IDs, conditions, issue deltas, and a gate link when present. The main baseline is not this PR gate. |
| 11 | Was there an interruption? | Whether an interruption was recorded, checkpoint/recovery references, recovery duration, and prevented duplicates. |
| 12 | What should the developer do next? | Review checklist and PR state/link, with a local human decision when recorded. |

**Provenance:** The UI marks absent answers **Missing Evidence**; an explicit local review in the action card is a **Human Decision**; other populated demo answers are **Simulated (DEMO)**. In a non-demo passport, populated assessments are **AI Assessment**, and other populated answers are **Verified Fact**. `X/12 Verified` counts only Verified Fact cards: it is not a percentage of repair success, proof every field is present, or a new external verification. A recorded failure can be a fact. A zero count is not a stand-in for missing evidence.

The Passport offers Copy Evidence, Markdown/JSON downloads, browser print, and an opt-in raw JSON view. The standalone **Human Review** tab updates local review metadata only, never a GitHub merge. Replay is read-only.

## `runs/<run-id>` audit format

| Path relative to the run | Purpose |
|---|---|
| `events.jsonl` | Redacted append-only event records, including `shift.started`, polls (`IDLE_POLL`, `ACTIVE_POLL`, `POLL_ERROR`), agent and stage activity, and closeout. Local approval events may be appended after closeout. |
| `summary.json` | Run ID, `SHIFT` or `DEMO` mode, timestamps and status, planned duration and poll interval, poll counts, regression checks, and incident summary. |
| `recovery.jsonl` | Optional append-only incident recoveries: interrupted/resumed stages, resumed checkpoint, reconciled effects and prevented duplicates when recorded. Shift-level briefing recovery can instead be an event in `events.jsonl`. |
| `incidents/<incident-id>.json` | Recorded incident snapshot and nullable passport; snapshot and passport must match the run and incident identity. Do not assume every incident has a snapshot. |
| `morning-report.md`, `morning-report.json` | Report artifacts written by Morning Briefing; Markdown is required by the validator for a completed run. The separate reports directory also gets HTML. Replay reads the run's matching JSON report, if present. |

Run the auditor against **the actual run directory** (replace `<run-id>` with its recorded ID):

```text
npm run validate:run -- --run runs/<run-id> --json
```

The [validator](../packages/reporting/src/evidence-validator.ts) checks regular files, redaction, schemas and IDs, ordered UTC events, the matching start and applicable closeout, poll consistency, and elapsed time derived from the log. The default requires at least six hours and at least one scheduled poll for `SHIFT`. Post-closeout review events do not extend elapsed time. `--allow-demo` opts into fixture validation; a demo still does not qualify as overnight evidence. Replay speed and planned duration do not change the recording. For submission, independently check that the selected shift completed as intended, and link any claimed live PR or recovery to its actual records.

Validation checks artifact consistency, not independent attestation of every external claim. Review exports for sensitive or proprietary material before sharing, even though common secret patterns are redacted. If inputs or metrics are absent, report them as absent; an idle shift is a legitimate result.
