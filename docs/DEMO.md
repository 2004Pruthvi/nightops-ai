# NightOps AI — Demo and Judge Guide

Start the built dashboard with `npm run build` and `npm run start --workspace @nightops/api`; open `http://127.0.0.1:4310`. The built-in **Demo Sandbox** needs no worker or live provider credentials. For **Replay Shift**, prepare a recording in the API's configured runs directory first. An offline rehearsal can use the labeled `npm run demo` CLI recording (see the [README preview commands](../README.md#demo-mode-demo-labeled-simulation)). That recording is separate from the temporary dashboard sandbox and is not overnight proof.

## 30-second elevator pitch

> A failed build at midnight shouldn't become a morning investigation from scratch. NightOps monitors allowlisted repositories with five Omega agents, hands eligible changes to Tirion in a separate worktree, and requires independent local checks and a passing SonarQube PR gate before marking a draft ready. If the worker is interrupted, checkpoints and side-effect records let it resume without starting over. In the morning, the Evidence Passport explains what happened, and a human still decides whether to merge.

## 90-second quick demo

| Time | Walkthrough |
|---|---|
| 0:00–0:15 | On **Operations Overview**, point out the evidence source. Click **Start Guided Demo**; it opens **Demo Sandbox** in **Full Suite**. Keep the simulated banner visible. |
| 0:15–0:40 | Move through detection, investigation, and repair scenes. Show the cited **Root Cause**, then switch **Code Changes** from Unified to Split. Point out that these are fixture outputs. |
| 0:40–1:05 | Show the **SonarQube** scene, then **Recovery Timeline** and the **Evidence Passport**. Explain the difference between a PR gate and the main baseline, and between a simulated recovery and an OS-kill test. |
| 1:05–1:30 | Finish at **Morning Report**. Switch to **Replay Shift**, select the prepared recording, and scrub or jump to a recorded milestone. Show the original UTC clock and read-only banner. For a CLI demo recording, call it simulated replay. |

## Three-minute storyboard (2:55 target)

| Time | Show | Say |
|---|---|---|
| 0:00–0:20 | Operations Overview, mode switcher, and **Start Guided Demo**. | “NightOps turns overnight CI failures into a reviewable handoff. This walkthrough uses the simulated sandbox.” |
| 0:20–0:45 | Sentinel and Investigator scenes; **Root Cause** and its citations and confidence. | “Omega hands deduplicated evidence to the Investigator. Memory can inform an assessment, but it doesn't make the cause a verified fact.” |
| 0:45–1:15 | **Code Changes** (Unified and Split), then **Verification**. | “Tirion proposes a bounded patch in a worktree. Quality Guardian runs its own checks. Missing counts are not shown as zero.” |
| 1:15–1:40 | **SonarQube** and then **Evidence Passport**. | “Only the proposed change's gate can support promotion. Here are the twelve answers and their provenance; these values are simulated.” |
| 1:40–2:05 | Incident **Recovery** tab, then **Recovery Timeline**. Compare with a recorded run or a short excerpt of the automated kill test if available. | “The records connect interruption, checkpoint, and reconciliation. Playback reads history; it doesn't restart a worker. The test uses a real process kill with controlled integrations.” |
| 2:05–2:30 | **Replay Shift** scrubber, UTC timestamp and recoveries. If genuine live evidence is ready, show its validator output and matching PR link; otherwise stay on labeled recording and state what's missing. | “Original timestamps belong to the run, not the playback clock. A simulated or idle run doesn't prove a production repair.” |
| 2:30–2:55 | **Morning Report**, priority tiers, exports, and the human review boundary. | “The report is the handoff: what changed, what still needs review, and why. Approval here is local; merging is still human.” |

**Morning Report** and **Recovery Timeline** are top-level pages. **Recovery** is also an investigation tab. You can select **Verification** directly in the incident tab bar during the walkthrough.

## Twenty likely judge questions

1. **What problem does this solve?** It turns unattended CI/SonarQube monitoring and repair attempts into an auditable morning handoff instead of undifferentiated logs.
2. **Why five agents?** Sentinel detects, Investigator decides eligibility, Repair Engineer proposes, Quality Guardian verifies independently, and Morning Briefing reports and stores lessons. Each stage has a different evidence responsibility.
3. **What does Omega actually run?** The workflow and runners orchestrate typed handoffs and durable checkpoints. The memory adapter uses Omega's SQLite brain-memory backend for reusable lessons. See [Agents](AGENTS.md) and [Architecture](ARCHITECTURE.md).
4. **Where is Tirion used?** Repair Engineer invokes the Tirion CLI in the repair worktree via Omega's subagent runner. Its recorded session and resulting diff can appear in the Passport. Demo Sandbox uses fixtures instead.
5. **Can it patch any repository or file?** No. Discovery uses a configured allowlist, and `DiffGuard` rejects disallowed paths, oversized diffs, and specified suppression patterns.
6. **Is the sandbox a virtual machine?** No. The local sandbox strips inherited environment variables, and worktrees separate checkouts. OS-level isolation requires a separately configured boundary; see [limitations](SECURITY.md#guarantees--isolation-limitations).
7. **How are logs and diffs handled safely?** Repository evidence is untrusted, redaction runs at persistence/API boundaries, and the dashboard renders excerpts and diffs as text. Redaction is not a reason to publish private data wholesale.
8. **What qualifies a PR as Ready?** Required local checks and a passing PR-specific SonarQube gate. Promotion to Ready is not a merge.
9. **Can a green main branch substitute for a missing PR analysis?** No. The optional integration probe's main baseline is labeled as baseline-only. An unavailable or failing PR gate does not authorize promotion.
10. **Does it auto-merge after local approval?** No. **Human Review** records an approval, change request, or escalation in the active writable store. A human merges separately in GitHub.
11. **What if there are no incidents?** Idle polls are a valid outcome. The dashboard reports the observed activity and displays `N/A` for success rates without a denominator.
12. **What happens on crash after an external mutation?** On resume, the worker reconciles persisted side-effect receipts and external state, such as an existing draft PR, before repeating work.
13. **Did you test a real OS kill?** The [recovery suites](RECOVERY.md#4-automated-crash-recovery-test-scenarios-testsrecovery) kill real child processes at controlled boundaries, including repeated interruption. The services used in these tests are controlled fixtures, not production.
14. **Does briefing recover too?** A test kills after artifact publication, then resumes the closeout without duplicating the stored lesson or opening another PR. This recovery is logged at shift level.
15. **What is the flagship Evidence Passport?** Twelve structured answers on the incident, repair, checks, recovery, and next decision. The verified count excludes AI assessments, missing evidence, simulations, and human decisions. See [Evidence](EVIDENCE.md).
16. **What is different about the three modes?** Live reads the configured shift store and SSE; Replay projects a recorded run without writes; Demo Sandbox uses an isolated temporary fixture store.
17. **Does Replay prove a run lasted six hours?** No. Replay follows original UTC records; use the independent validator on a genuine `SHIFT` artifact directory to substantiate duration and poll consistency.
18. **What is the time-saved number in the report?** An estimate using verified repairs and a user-supplied minutes-per-repair assumption, not measured labor savings.
19. **What can the reviewer take away?** The Passport offers copy, Markdown/JSON, and print; Morning Report offers executive-summary copy, Markdown/JSON/HTML, and browser print/PDF. Exports identify the displayed evidence source.
20. **How can I reproduce or validate the claims?** Start with the [test matrix](TESTING.md), [run audit format](EVIDENCE.md#runsrun-id-audit-format), and [judging rubric map](JUDGING.md). Compare claimed live outcomes with the actual run, its PR, and the matching SonarQube analysis.

## Demo-day checklist

- Build and run the dashboard. Rehearse all eight Guided Demo scenes; check scenario selection and confirm the simulated banner stays visible.
- Prepare one replayable recording and verify that its expected incident, report, and any recovery records are available. Keep a local backup capture in case integrations are unavailable.
- If showing live proof, validate the exact `SHIFT` directory and confirm links to any real PR and its PR-specific analysis. Use only measured values from that run; say when evidence is pending or absent.
- Run the [verification commands](TESTING.md), close credential-bearing tabs, and check screenshots, terminals, and exports for private material or machine-specific paths.
- Check audio, capture framing, readable font size, and the 2:55 target. Review the [submission guide](HACKATHON_SUBMISSION.md) before posting.
