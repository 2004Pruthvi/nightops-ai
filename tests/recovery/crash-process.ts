import { execFile, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

interface ChildClose { code: number | null; signal: NodeJS.Signals | null }
const exec = promisify(execFile);

export function watchChildClose(child: ChildProcess): Promise<ChildClose> {
  return new Promise((resolve) => {
    child.once('close', (code, signal) => { resolve({ code, signal }); });
  });
}

async function closeWithin(closed: Promise<ChildClose>, ms: number): Promise<ChildClose | undefined> {
  const timer = new AbortController();
  try { return await Promise.race([closed, delay(ms, undefined, { signal: timer.signal })]); }
  finally { timer.abort(); }
}

function isRunning(child: ChildProcess, pid: number): boolean {
  if (child.exitCode !== null || child.signalCode !== null) return false;
  try { return process.kill(pid, 0); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false;
    throw error;
  }
}

async function killWindowsTree(child: ChildProcess, pid: number, closed: Promise<ChildClose>): Promise<void> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await exec('taskkill', ['/F', '/T', '/PID', String(pid)], { timeout: 10_000, windowsHide: true });
      return;
    } catch (error) {
      // A descendant may disappear as taskkill walks the tree. Retry only if the fixture parent survived.
      if (await closeWithin(closed, 500) || !isRunning(child, pid)) return;
      if (attempt === 2) throw new Error(`taskkill failed and test child PID ${String(pid)} is still running`, { cause: error });
    }
  }
}

export async function terminateCrashChild(child: ChildProcess, closed: Promise<ChildClose>, killProcessGroup = false): Promise<ChildClose> {
  const pid = child.pid;
  if (pid !== undefined && isRunning(child, pid)) {
    if (process.platform === 'win32') await killWindowsTree(child, pid, closed);
    else {
      try { process.kill(killProcessGroup ? -pid : pid, 'SIGKILL'); }
      catch (error) { if (isRunning(child, pid)) throw error; }
    }
  }
  const result = await closeWithin(closed, 10_000);
  if (!result) throw new Error(`Test child PID ${String(pid)} did not close after termination`);
  return result;
}
