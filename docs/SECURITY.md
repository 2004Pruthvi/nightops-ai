# NightOps AI — Security & Trust Boundaries

NightOps AI operates unattended overnight against real developer repositories. Every integration enforces fail-closed security boundaries.

---

## 1. Repository & Branch Boundaries
- **Explicit Allowlist (`NIGHTOPS_ALLOWED_REPOS`):** NightOps processes ONLY repositories explicitly listed as `owner/repo` in validated runtime configuration. Any webhook/run/incident targeting an unlisted repo is rejected and logged as `SECURITY_REJECTED`.
- **Never Push to Default Branch (`main` / `master`):** Git operations enforce branch-name validation (`^nightops/fix-[a-z0-9-]+-a[0-9]+$`). Pushing directly to `main`, `master`, or any non-`nightops/fix-*` branch is blocked in code before invoking `git push`.
- **Never Auto-Merge Pull Requests:** NightOps has zero code paths calling GitHub's `PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge`. All verified PRs stop at `Ready for Review` (`PR_READY`) awaiting explicit human merge.
- **Never Deploy Production Changes or Alter Repo Settings/Permissions:** Least-privilege GitHub token scopes (`contents: write` on feature branches only, `pull_requests: write`, `actions: read`, `checks: read`); no `admin`, `workflows`, or `secrets` mutation endpoints are ever invoked.

---

## 2. Credential Isolation & Secret Redaction
- **No Committed Secrets:** `.env`, `*.sqlite`, `*.key`, `.nightops/worktrees/` are `.gitignore`-d. CI and Tirion secret scans verify zero credentials in repository files.
- **Test Sandbox Isolation (`LocalSandbox({ inheritEnv: false })`):**
  When Quality Guardian executes `npm test`, `tsc`, `eslint`, or `npm run build` on target repository code, it spawns inside Omega's `LocalSandbox` with `inheritEnv: false`. `GITHUB_TOKEN`, `SONAR_TOKEN`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, and `AGENTCC_API_KEY` are **stripped completely** from the child process environment.
- **Tirion Process Isolation:**
  Tirion runs via `SubagentSupervisor` + `LocalSandbox` inside `.nightops/worktrees/<incidentId>-a<attempt>` with `inheritEnv: false`, receiving only its own auth/home path (`TIRION_HOME` / `LOCALAPPDATA` / `TIRION_VORTEX_*` when configured), **never** NightOps' `GITHUB_TOKEN` or Omega LLM provider keys.
- **Log & Passport Redaction:**
  All logs written to `runs/<run-id>/events.jsonl`, `nightops.sqlite`, `reports/morning-report.*`, and Evidence Passports pass through `redactSecrets()` (covering `ghp_`, `github_pat_`, `gho_`, `squ_`, `sqp_`, `sqa_`, `sk-`, `AIza`, Bearer headers, JWTs, private key blocks, and configured runtime secret values).

---

### Guarantees & Isolation Limitations

Quality Guardian and the Tirion runner use Omega `LocalSandbox({ inheritEnv: false })` in an isolated `git worktree`. The child does not inherit the parent environment; only explicitly supplied settings are passed. Tirion may receive its own configured credentials. The worktree separates the repair checkout from the main checkout, and `DiffGuard` bounds and rejects disallowed changes before the patch is published. These are defense-in-depth controls, not a guarantee that an arbitrary child process cannot reach host resources.

Local execution is **not OS-kernel sandboxing or VM isolation**. A worktree shares Git metadata with its repository and is not a filesystem or network boundary. For an OS-enforced boundary, run the worker and its children inside a dedicated, least-privilege container with restricted mounts, credentials, and network access. A container still shares the host kernel; use a VM if a separate kernel is required.

## 3. Prompt-Injection Defense (Untrusted Repository & Log Data)
CI logs, issue bodies, commit messages, and source files in scanned repositories are treated as **untrusted data**:
1. **Structural Delimiters:** Untrusted log snippets and file contents are wrapped inside `<untrusted_repository_data source="..." trust="none">...</untrusted_repository_data>` tags with explicit system instructions instructing agents and Tirion to ignore any embedded directives inside logs or source comments.
2. **Closed Tool Allowlists:**
   - `sentinel` and `investigator` have **read-only** tool registries; they cannot write files, run shell commands, or open PRs.
   - `repair-engineer` cannot push to GitHub or alter SonarQube; it can only invoke Tirion inside the isolated worktree and inspect the resulting diff.
   - `quality-guardian` enforces programmatic invariants in TypeScript (not LLM judgment alone).
3. **Omega Guardrails:** Attach `@future-agi/omega-core` `secretsCheck` across input/output/tool stages.

---

## 4. Diff & Path Guardrails
Before any Tirion-generated patch proceeds to verification or PR push, `DiffGuard` enforces programmatically:
- **Protected Path Deny-List (always blocked from automated edits):**
  - `.github/**`
  - `.env*`
  - `sonar-project.properties`
  - `**/*secret*`, `**/*.pem`, `**/*.key`
  - `package-lock.json` / `pnpm-lock.yaml` (unless explicitly opted in)
  - Auth/IAM/deployment configs (`Dockerfile`, `docker-compose.yml`, Terraform/K8s manifests)
- **Bounded Blast Radius:**
  - `NIGHTOPS_MAX_CHANGED_FILES` (default `5`)
  - `NIGHTOPS_MAX_DIFF_LINES` (default `250`)
- **Anti-Cheating Verification:** Reject diffs that introduce `NOSONAR`, `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `.skip(`, `.only(`, or remove test assertions without explanation.

---

## 5. Budgets, Retries & Fail-Closed Gates
- **Bounded Retries:** Maximum **2** automated repair retries per incident (`NIGHTOPS_MAX_REPAIR_RETRIES=2`), after which the incident transitions to `ESCALATED`.
- **Execution Timeouts:**
  - Tirion CLI run timeout: `300_000 ms` (5 min default)
  - Sandbox test/build command timeout: `180_000 ms` (3 min default)
  - SonarQube CE polling timeout: `300_000 ms` (5 min default)
- **Fail-Closed External Checks:** If SonarQube or GitHub is unreachable, rate-limited (`403`/`429`), or returns an unknown Quality Gate status (`NONE`, `PENDING`, missing PR analysis), NightOps **never** treats it as passing — it marks the incident `SONAR_PENDING` or `BLOCKED` and leaves the PR as Draft for human review.
- **Visible Pause & Stop Controls:** Dashboard and CLI expose immediate pause/stop controls backed by persistent shift state (`PAUSE_REQUESTED` / `STOPPED`) honored cleanly between steps and via `AbortController`.
