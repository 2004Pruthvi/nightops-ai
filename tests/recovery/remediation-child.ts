import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { normalizeIncidentEvidence } from '@nightops/agents';
import { NightOpsDatabase, NightOpsLessonMemory, openOmegaWorkflowStores, RunLogWriter } from '@nightops/persistence';
import { createRunId } from '@nightops/shared';
import { NightOpsRecoveryCoordinator, NightOpsRemediationCoordinator, NightOpsTriageCoordinator } from '@nightops/workflows';
import { z } from 'zod';
import { briefingModel, closeShift } from './briefing-fixture.js';
import { crashPoints, git, inputAndPlan, optionsFor } from './remediation-fixture.js';

const root = process.argv[2];
if (!root) throw new Error('Missing crash fixture directory');
const { url, point, resume } = z.strictObject({ url: z.url(), point: z.enum([...crashPoints, 'investigating', 'briefing']), resume: z.boolean().optional() })
  .parse(JSON.parse(readFileSync(join(root, 'child.json'), 'utf8')));

function awaitTermination(directory: string): never {
  writeFileSync(join(directory, 'kill-ready'), 'ready');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  throw new Error('Crash barrier unexpectedly released');
}

class CrashDatabase extends NightOpsDatabase {
  override recordSideEffectOutcome(...args: Parameters<NightOpsDatabase['recordSideEffectOutcome']>) {
    if (point === 'commit' && args[0].startsWith('git_commit_patch:') && args[1].status === 'SUCCEEDED') {
      // Git has updated the real branch ref, but SQLite still has the STARTED receipt.
      awaitTermination(rootPath);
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
    const startedAtUtc = new Date().toISOString();
    const prior = resume ? database.getLatestIncompleteShiftRun() : undefined;
    if (resume && !prior) throw new Error('Expected a persisted shift to resume');
    const runId = prior?.runId ?? createRunId();
    const runsDir = join(root, 'runs');
    if (!prior) {
      database.createShiftRun({ runId, mode: 'SHIFT', status: 'RUNNING', startedAtUtc, endedAtUtc: null });
      new RunLogWriter(runsDir, runId, 'SHIFT').writeEvent({ runId, kind: 'shift.started', timestamp: startedAtUtc, details: { mode: 'SHIFT' } });
    }
    const triage = new NightOpsTriageCoordinator({ database, stores, runsDir,
      sentinelModel: scriptedModel({ id: 'sentinel-test', turns: [() => {
        appendFileSync(join(root, 'sentinel.calls'), 'call\n');
        if (prior) throw new Error('Sentinel must not rerun');
        return JSON.stringify(normalizeIncidentEvidence(input));
      }] }),
      investigatorModel: scriptedModel({ id: 'investigator-test', turns: [() => {
        appendFileSync(join(root, 'investigator.calls'), 'call\n');
        return JSON.stringify(plan);
      }] }),
      onCheckpoint: (checkpoint) => {
        if (point === 'investigating' && checkpoint.nextNodeIds.includes('investigator')) awaitTermination(rootPath);
      },
    });
    const options = optionsFor(database, root, url);
    if (point === 'sonar') {
      options.sonarTimeoutMs = 60_000;
      options.sonarPollIntervalMs = 100;
    }
    const remediation = new NightOpsRemediationCoordinator(options);
    if (prior) await new NightOpsRecoveryCoordinator(options, triage, remediation).reconcileAndResumeIncidents(runId);
    const incident = prior ? database.listIncidents(runId)[0] : await triage.run(runId, input, workspace);
    if (!incident) throw new Error('Missing incident to remediate');
    await remediation.run(incident.incidentId);
    if (point === 'briefing') {
      const memory = await NightOpsLessonMemory.open(join(root, 'lessons.sqlite'));
      try {
        await closeShift(options, stores, root, memory, briefingModel(() => awaitTermination(rootPath)));
      } finally { memory.close(); }
    }
    throw new Error(`Missed ${point} crash point`);
  } finally { stores.close(); }
} finally { database.close(); }
