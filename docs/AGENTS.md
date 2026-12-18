# NightOps AI — Agent Team & Evidence Passport

Five Future AGI Omega roles exchange typed evidence. The Agent Control Room displays recorded actions, checkpoint handoffs, and sanitized summaries. It does not expose private reasoning or invent a heartbeat when no update was recorded.

## Agent roster

| Agent | Responsibilities and evidence | Next step |
|---|---|---|
| **Sentinel** (`sentinel`) | Reads allowlisted GitHub Actions failures and SonarQube findings. Normalizes evidence, assigns an incident identity, and checks deduplication. | Investigator |
| **Investigator** (`investigator`) | Reads confined workspace evidence and recalls similar lessons from Omega memory. Produces a probable cause, citations, confidence, and an eligibility decision. | Repair Engineer for eligible changes; otherwise escalate. |
| **Repair Engineer** (`repair-engineer`) | Uses Tirion in an isolated worktree with a bounded path and diff scope. Captures the patch, branch, commit SHAs, and Tirion session summary when available. | Quality Guardian |
| **Quality Guardian** (`quality-guardian`) | Runs independent local verification, opens or reuses a draft PR, and checks the PR-specific SonarQube gate. Promotion to Ready requires passing checks and an `OK` gate. | Morning Briefing, bounded retry, or human escalation/block. Never merge. |
| **Morning Briefing** (`morning-briefing`) | Compiles recorded outcomes, recovery records, and review actions into report artifacts. Stores eligible lessons in Omega memory. | Developer handoff |

```mermaid
flowchart LR
    S[Sentinel] --> I[Investigator]
    I -->|Eligible| R[Repair Engineer]
    I -->|Unsafe or uncertain| H[Human attention]
    R --> Q[Quality Guardian]
    Q -->|Within retry budget| R
    Q -->|Blocked or escalated| H
    Q -->|Verified PR ready| M[Morning Briefing]
    H --> M
```

See [agent tool definitions](../packages/agents/src/), the [shift workflow](../packages/workflows/src/full-pipeline.ts), and [security boundaries](SECURITY.md). The API's [agent DTO](../apps/api/src/agents.ts) exposes a UI-facing allowlist and public summaries; it is not a log of every tool invocation.

## Operational state vs. incident stage

The API operational states are `IDLE`, `WAITING`, `SCANNING`, `INVESTIGATING`, `REPAIRING`, `VERIFYING`, `RETRYING`, `BLOCKED`, `ESCALATED`, `COMPLETED`, `OFFLINE`, and `PAUSED`. They describe the dashboard's interpretation of the scheduler, run records, and assigned incident stage. They are not another [incident state machine](../packages/shared/src/state-machine.ts) and must not be used as proof that an agent executed.

- **Live Shift** reads persisted records and follows SSE snapshots. A waiting Sentinel can mean a healthy idle interval.
- **Replay Shift** projects recorded agent activity as playback advances; it does not run agents or query integrations.
- **Demo Sandbox** seeds an isolated temporary store with labeled simulations; the recorded activities are fixtures, not live provider calls.

## Evidence Passport and investigation

[Incident Explorer](../apps/dashboard/src/components/IncidentInvestigation.tsx) has nine tabs: **Overview**, **Root Cause**, **Agent Activity**, **Code Changes**, **Verification**, **SonarQube**, **Evidence Passport**, **Recovery**, and **Human Review**. **Code Changes** shows the same recorded diff in Unified or Split view. The flagship **Evidence Passport** answers 12 questions from SQLite records and run snapshots, labeling hypotheses, missing facts, simulations, and local decisions distinctly. Local approval never changes the GitHub PR state, and Replay does not allow approval writes.

Use the [Evidence guide](EVIDENCE.md) for the full question list and provenance rules. The source of truth for nullability and field names is [`EvidencePassportSchema`](../packages/shared/src/evidence-passport.ts), not a second handwritten schema. [Architecture](ARCHITECTURE.md#6-sre-command-center-modes--api) describes the mode and API boundaries.
