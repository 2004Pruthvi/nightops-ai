import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { NightOpsDatabase, openOmegaWorkflowStores } from '@nightops/persistence';
import { resumeInterruptedTriageRuns } from '@nightops/workflows';
import { expect, it } from 'vitest';
import { escalation } from './triage-fixture.js';

it('recovers from an OS kill after Sentinel without re-executing it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightops-crash-'));
  const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./triage-child.ts', import.meta.url)), root],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  let stdout = '';
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { reject(new Error(`Child readiness timed out: ${stderr}`)); }, 25_000);
      child.once('error', (error) => { clearTimeout(timeout); reject(error); });
      child.once('close', () => { clearTimeout(timeout); reject(new Error(`Child exited before checkpoint: ${stderr}`)); });
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk;
        if (stdout.includes('NIGHTOPS_READY_FOR_KILL')) { clearTimeout(timeout); resolve(); }
      });
    });
    if (process.platform === 'win32') await promisify(execFile)('taskkill', ['/F', '/T', '/PID', String(child.pid)]);
    else expect(child.kill('SIGKILL')).toBe(true);
    await closed;
    const path = join(root, 'test.sqlite');
    const database = new NightOpsDatabase(path);
    try {
      const stores = await openOmegaWorkflowStores(path);
      try {
        const sentinel = scriptedModel({ id: 'sentinel-test', turns: [new Error('Sentinel must not run')] });
        const investigator = scriptedModel({ id: 'investigator-test', turns: [JSON.stringify(escalation)] });
        const events = await resumeInterruptedTriageRuns({ database, stores, runsDir: root, sentinelModel: sentinel, investigatorModel: investigator });
        const sentinelCalls = readFileSync(join(root, 'sentinel.calls'), 'utf8').trim().split('\n').length + sentinel.calls;
        expect(sentinelCalls).toBe(1);
        expect(investigator.calls).toBe(1);
        expect(database.listIncidents()).toMatchObject([{ currentStage: 'ESCALATED' }]);
        expect(database.listAgentRuns().map(({ agent }) => agent)).toEqual(['sentinel', 'investigator']);
        expect(database.listRecoveryEvents()).toEqual(events);
        expect(events).toHaveLength(1);
        const event = events[0];
        if (!event) throw new Error('Missing recovery event');
        expect(event.interruptedStage).toBe('INVESTIGATING');
        expect(event.resumedFromCheckpointId).toBeTruthy();
        expect(event.duplicatesPrevented).toEqual(['sentinel']);
        expect(JSON.parse(readFileSync(join(root, event.runId, 'recovery.jsonl'), 'utf8'))).toEqual(event);
      } finally { stores.close(); }
    } finally { database.close(); }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed.catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
}, 35_000);
