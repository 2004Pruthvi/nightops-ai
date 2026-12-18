# Hackathon Submission Guide

Use the [submission checklist and post drafts](SUBMISSION.md) to assemble the deliverables and the [judging rubric map](JUDGING.md) to connect each claim to evidence. This guide describes what to collect; it does not certify an overnight run or a current SonarQube gate.

## Assemble the pack

1. **Repository and checks.** Link the public repository, license, and the exact commit or PR submitted. Link the corresponding CI and SonarQube analysis rather than copying fixed test totals or metrics from earlier runs. Use the [test matrix](TESTING.md) to reproduce local checks.
2. **Genuine unattended shift.** Run the worker with the intended allowlist and live configuration. After closeout, validate its `runs/<run-id>` directory with `npm run validate:run -- --run runs/<run-id> --json`. Use the [audit guide](EVIDENCE.md) to review mode, timestamps, polls, redaction, and artifact identity. Link that same run and report; a simulated, shortened, or replayed shift does not satisfy the six-hour requirement.
3. **Recovery and PR proof.** If claiming a live recovery, link its original event and checkpoint and show the resumed state. If claiming a verified PR, link the real PR and its own passing SonarQube analysis; the main-branch baseline is not sufficient. If the run stayed idle or a gate blocked a repair, say so. Label mock API and Demo Sandbox evidence as such.
4. **Video and screenshots.** Follow the [demo storyboard](DEMO.md), record under three minutes, and keep mode labels visible. Add the video and only share screenshots or exports that are safe to disclose. Do not show secrets, raw private logs, or personal machine paths.
5. **Final review.** Check the feedback draft, replace placeholders only with verified links and values, and confirm artifacts are accessible to the judges before submitting or posting manually.
