import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { normalizeIncidentEvidence } from '@nightops/agents';
import { NightOpsDatabase, openOmegaWorkflowStores } from '@nightops/persistence';
import { createRunId } from '@nightops/shared';
import { NightOpsTriageCoordinator } from '@nightops/workflows';
import { failure, escalation } from './triage-fixture.js';

const root = process.argv[2];
if (!root) throw new Error('Missing test directory');
const dbPath = join(root, 'test.sqlite');
const database = new NightOpsDatabase(dbPath);
try {
  const stores = await openOmegaWorkflowStores(dbPath);
  try {
    const runId = createRunId();
    const incident = normalizeIncidentEvidence(failure);
    database.createShiftRun({ runId, mode: 'SHIFT', status: 'RUNNING', startedAtUtc: failure.detectedAtUtc, endedAtUtc: null });
    await new NightOpsTriageCoordinator({ database, stores, runsDir: root,
      sentinelModel: scriptedModel({ id: 'sentinel-test', turns: [() => {
        appendFileSync(join(root, 'sentinel.calls'), 'call\n');
        return JSON.stringify(incident);
      }] }),
      investigatorModel: scriptedModel({ id: 'investigator-test', turns: [JSON.stringify(escalation)] }),
      onCheckpoint: async (checkpoint) => {
        if (!checkpoint.nextNodeIds.includes('investigator')) return;
        const keepAlive = setInterval(() => undefined, 1_000);
        try {
          process.stdout.write('NIGHTOPS_READY_FOR_KILL\n');
          await new Promise<never>(() => undefined);
        } finally { clearInterval(keepAlive); }
      },
    }).run(runId, failure, root);
  } finally { stores.close(); }
} finally { database.close(); }
