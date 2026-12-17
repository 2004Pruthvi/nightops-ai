import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { normalizeIncidentEvidence } from '@nightops/agents';
import { NightOpsDatabase, openOmegaWorkflowStores } from '@nightops/persistence';
import { createRunId } from '@nightops/shared';
import { NightOpsRemediationCoordinator, NightOpsTriageCoordinator } from '@nightops/workflows';
import { z } from 'zod';
import { crashPoints, git, inputAndPlan, optionsFor } from './remediation-fixture.js';

const root = process.argv[2];
if (!root) throw new Error('Missing crash fixture directory');
const { url, point } = z.object({ url: z.url(), point: z.enum(crashPoints) })
  .parse(JSON.parse(readFileSync(join(root, 'child.json'), 'utf8')));

class CrashDatabase extends NightOpsDatabase {
  override recordSideEffectOutcome(...args: Parameters<NightOpsDatabase['recordSideEffectOutcome']>) {
    if (point === 'commit' && args[0].startsWith('git_commit_patch:') && args[1].status === 'SUCCEEDED') {
      // Git has updated the real branch ref, but SQLite still has the STARTED receipt.
      writeFileSync(join(rootPath, 'kill-ready'), 'ready');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    }
    return super.recordSideEffectOutcome(...args);
  }
}

const rootPath = root;
const path = join(root, 'test.sqlite');
const database = new CrashDatabase(path);
try {
  const stores = await openOmegaWorkflowStores(path);
  try {
    const workspace = join(root, 'repo');
    const { input, plan } = inputAndPlan(git(workspace, 'rev-parse', 'HEAD'));
    const runId = createRunId();
    database.createShiftRun({ runId, mode: 'SHIFT', status: 'RUNNING', startedAtUtc: input.detectedAtUtc, endedAtUtc: null });
    const triage = new NightOpsTriageCoordinator({ database, stores, runsDir: join(root, 'runs'),
      sentinelModel: scriptedModel({ id: 'sentinel-test', turns: [JSON.stringify(normalizeIncidentEvidence(input))] }),
      investigatorModel: scriptedModel({ id: 'investigator-test', turns: [JSON.stringify(plan)] }) });
    const incident = await triage.run(runId, input, workspace);
    await new NightOpsRemediationCoordinator(optionsFor(database, root, url)).run(incident.incidentId);
    throw new Error('Missed crash point');
  } finally { stores.close(); }
} finally { database.close(); }
