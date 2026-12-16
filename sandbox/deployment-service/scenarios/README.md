# Controlled demonstration scenarios

The committed deployment service is healthy. None of the fixtures runs in ordinary builds or CI. Use scenarios **only** in a disposable Git worktree, after the scaffold is committed:

```sh
git worktree add -b scenario/deployment-demo ../nightops-demo HEAD
cd ../nightops-demo
npm ci
npm run scenario -w @nightops/deployment-service -- --scenario 1
npm test -- sandbox/deployment-service/tests/metrics.test.ts
npm run scenario -w @nightops/deployment-service -- --scenario reset
```

| Scenario | Change or probe | Expected signal |
| --- | --- | --- |
| `1` | Omits rollbacks from the success-rate denominator. | The mixed outcomes regression test fails. |
| `2` | Buckets release activity by UTC even when a different zone is requested. | Local midnight and daylight-saving regression checks fail. |
| `3` | Replaces p95 sorting with deeply nested insertion control flow. | Tests still pass. A SonarQube analysis with TypeScript rule `S3776` enabled can report the cognitive complexity; local tests do not prove a Sonar finding. |
| `4` | Runs an offline release-provider auth guard without its required credential. | JSON reports `ESCALATED`, `ESCALATE`, and `MISSING_RELEASE_PROVIDER_AUTH`; the command exits `2`. No credentials are read, no source is patched, and no network call occurs. Operator action is required for a real provider; automated repair must not invent credentials or bypass auth. |

Scenarios 1–3 require a `scenario/*` branch, refuse staged fixture files or unrelated local modifications in those files, and do not create commits. Selecting another source scenario resets the previous source mutation. `reset` undoes only uncommitted, recognized mutations relative to a clean `HEAD`; discard the disposable worktree after any demonstration that commits a fixture for external analysis. Do not merge fixture changes into `main`. Scenario 4 does not mutate or reset files and can be run without a demo branch.
