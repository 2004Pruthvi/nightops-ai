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

function pidExists(pid: number): boolean {
  try { return process.kill(pid, 0); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false;
    throw error;
  }
}

function isRunning(child: ChildProcess, pid: number): boolean {
  return child.exitCode === null && child.signalCode === null && pidExists(pid);
}

async function windowsDescendants(pid: number): Promise<number[]> {
  const script = `
$ErrorActionPreference = 'Stop'
$processes = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate)
$pending = [Collections.Generic.Queue[uint32]]::new()
$seen = [Collections.Generic.HashSet[uint32]]::new()
$pending.Enqueue(${String(pid)})
[void]$seen.Add(${String(pid)})
while ($pending.Count -gt 0) {
  $parent = $pending.Dequeue()
  $owner = $processes | Where-Object ProcessId -eq $parent | Select-Object -First 1
  if ($null -eq $owner) { continue }
  foreach ($child in $processes) {
    if ($child.ParentProcessId -eq $parent -and $child.CreationDate -ge $owner.CreationDate -and $seen.Add($child.ProcessId)) {
      $child.ProcessId
      $pending.Enqueue($child.ProcessId)
    }
  }
}`;
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15_000, windowsHide: true });
  return stdout.split(/\r?\n/).map(Number).filter((entry) => Number.isSafeInteger(entry) && entry > 0);
}

async function killWindowsPid(pid: number): Promise<void> {
  try { await exec('taskkill', ['/F', '/PID', String(pid)], { timeout: 10_000, windowsHide: true }); }
  catch (error) {
    // taskkill may report an error for a process that exited after the snapshot.
    if (pidExists(pid)) throw new Error(`taskkill failed and test process PID ${String(pid)} is still running`, { cause: error });
  }
}

async function killWindowsTree(child: ChildProcess, pid: number, closed: Promise<ChildClose>): Promise<void> {
  const descendants = await windowsDescendants(pid);
  if (isRunning(child, pid)) {
    // Kill the coordinator before its subprocesses so their exits cannot update its crash receipt.
    const exited = new Promise<ChildClose>((resolve) => {
      child.once('exit', (code, signal) => { resolve({ code, signal }); });
    });
    await killWindowsPid(pid);
    // A descendant may hold a pipe open. In that case, exit proves the parent is gone before close arrives.
    if (!(await closeWithin(Promise.race([closed, exited]), 10_000))) {
      throw new Error(`Test child PID ${String(pid)} did not exit after taskkill`);
    }
  }
  const results = await Promise.allSettled(descendants.map(killWindowsPid));
  const errors: unknown[] = [];
  for (const result of results) if (result.status === 'rejected') errors.push(result.reason);
  if (errors.length) throw new AggregateError(errors, 'Could not terminate all test descendants');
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
