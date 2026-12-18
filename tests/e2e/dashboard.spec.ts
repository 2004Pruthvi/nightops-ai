import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { NightOpsDatabase, RunLogWriter } from '@nightops/persistence';
import { buildServer } from '../../apps/api/src/index.js';
import { seedDemo } from '../../apps/worker/src/demo.js';

let root: string;
let server: ReturnType<typeof buildServer>;
let address: string;
let dbPath: string;
let runsDir: string;
let reportsDir: string;
let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${message.location().url}: ${message.text()}`);
  });
  root = mkdtempSync(join(tmpdir(), 'nightops-e2e-'));
  dbPath = join(root, 'nightops.sqlite'); runsDir = join(root, 'runs'); reportsDir = join(root, 'reports');
  server = buildServer({ dbPath, runsDir, reportsDir });
  address = await server.listen({ host: '127.0.0.1', port: 0 });
});
test.afterEach(async ({ page }) => {
  // Close the EventSource before stopping Fastify, so teardown cannot log a failed reconnect.
  await page.close();
  await server.close();
  rmSync(root, { recursive: true, force: true });
  expect(errors).toEqual([]);
});

test('navigates persisted demo evidence and saves a local review', async ({ page }) => {
  const database = new NightOpsDatabase(dbPath);
  try { seedDemo(database, runsDir, reportsDir, root); } finally { database.close(); }
  await page.goto(address);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
  await expect(page.getByText('DEMO MODE · SIMULATED SANDBOX', { exact: true })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Primary' });
  for (const name of ['Operations Overview', 'Agent Control Room', 'Incident Explorer']) {
    await nav.getByRole('link', { name }).click();
    await expect(nav.getByRole('link', { name })).toHaveAttribute('aria-current', 'page');
  }
  await page.getByLabel('Search incidents').fill('health check');
  await page.getByRole('button', { name: /^Inspect INC/ }).click();
  const first = page.getByRole('tab', { name: /^Overview/ });
  await first.focus();
  await first.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Root Cause' })).toBeFocused();
  await page.getByRole('tab', { name: 'Code Changes' }).click();
  await page.getByRole('button', { name: 'Split', exact: true }).click();
  await expect(page.getByRole('region', { name: /^Split diff:/ })).toBeVisible();
  await page.getByRole('tab', { name: 'Evidence Passport' }).click();
  await expect(page.locator('.passport-question')).toHaveCount(12);
  await page.getByRole('tab', { name: 'Human Review' }).click();
  await page.getByLabel('Review note').fill('Reviewed demo evidence');
  await page.getByRole('button', { name: 'Approve Ready for Human Merge' }).click();
  await expect(page.getByText('APPROVED', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByLabel('Search incidents').fill('health check');
  await page.getByRole('button', { name: /^Inspect INC/ }).click();
  await page.getByRole('tab', { name: 'Evidence Passport' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Evidence Passport' }).getByText('Human review note: Reviewed demo evidence')).toBeVisible();
  await nav.getByRole('link', { name: 'Recovery Timeline' }).click();
  await expect(nav.getByRole('link', { name: 'Recovery Timeline' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText(/Crash interruption:/)).toBeVisible();
  await expect(page.getByText(/Resumed stage: SONAR_PASSED/)).toBeVisible();
  await expect(page.getByText(/Duplicate PR creation prevented/)).toBeVisible();
  await nav.getByRole('link', { name: 'Morning Report' }).click();
  await expect(nav.getByRole('link', { name: 'Morning Report' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Good morning, Pruthvi. Here is what happened while you were asleep.' })).toBeVisible();
  for (const [label, extension] of [['Markdown', '.md'], ['JSON', '.json'], ['HTML', '.html']] as const) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: `Export ${label}` }).click()]);
    expect(download.suggestedFilename()).toContain(extension);
    expect(await download.failure()).toBeNull();
  }
  expect((await page.request.get(`${address}/api/morning-report/export?format=md`)).status()).toBe(200);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Shift control status' })).toHaveText('PAUSED');
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Shift control status' })).toHaveText('RUNNING');
});

test('shows honest empty and healthy running live telemetry', async ({ page }) => {
  await page.goto(address);
  await expect(page.getByText('No shift data recorded yet', { exact: true })).toBeVisible();
  await expect(page.getByText('N/A', { exact: true }).first()).toBeVisible();
  const runId = '00000000-0000-4000-8000-000000000001';
  const startedAtUtc = new Date(Date.now() - 3_600_000).toISOString();
  const database = new NightOpsDatabase(dbPath);
  try { database.createShiftRun({ runId, mode: 'SHIFT', status: 'RUNNING', startedAtUtc, endedAtUtc: null }); }
  finally { database.close(); }
  const log = new RunLogWriter(runsDir, runId, 'SHIFT');
  log.writeEvent({ runId, timestamp: startedAtUtc, kind: 'shift.started' });
  log.writeEvent({ runId, timestamp: new Date().toISOString(), kind: 'IDLE_POLL', result: 'IDLE' });
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('Shift in progress — awaiting 6h minimum')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Shift monitoring' })).toContainText(/WAITING:.*1 scans/);
  await expect(page.getByRole('list', { name: 'Recorded events' })).toContainText('IDLE_POLL');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Sanitized Logs' }).click()]);
  expect(download.suggestedFilename()).toBe('nightops-live-sanitized-events.jsonl');
  expect(await download.failure()).toBeNull();
});

async function expectNoHorizontalOverflow(page: Page, width: number, context: string) {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    if (root.scrollWidth <= root.clientWidth) return { width: root.scrollWidth, offenders: [] };
    const offenders = Array.from(document.querySelectorAll('header, nav, main, section, div, table, pre'))
      .filter((element) => element.getBoundingClientRect().right > root.clientWidth)
      .slice(0, 10).map((element) => `${element.tagName}.${element.className}`);
    return { width: root.scrollWidth, offenders };
  });
  expect(overflow.width, `${context}: ${overflow.offenders.join(', ')}`).toBeLessThanOrEqual(width);
}

for (const [width, height] of [[1920, 1080], [1366, 768], [1280, 720], [768, 1024], [390, 844]] as const) {
  test(`fits ${String(width)}x${String(height)} across guided demo scenes`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(address);
    await page.getByRole('button', { name: 'Start Guided Demo' }).click();
    const guide = page.getByRole('region', { name: 'Guided Demo' });
    for (let index = 1; index <= 8; index++) {
      await expect(guide).toContainText(`Scene ${String(index)} of 8`);
      await expectNoHorizontalOverflow(page, width, `Guided demo scene ${String(index)}`);
      if (index < 8) await guide.getByRole('button', { name: 'Next scene' }).click();
    }
    await guide.getByRole('button', { name: 'Finish Guided Demo' }).click();
    const scenario = page.getByRole('combobox', { name: 'Scenario', exact: true });
    await scenario.selectOption('crash-recovery');
    await expect(scenario).toHaveValue('crash-recovery');
    const nav = page.getByRole('navigation', { name: 'Primary' });
    await nav.getByRole('link', { name: 'Recovery Timeline' }).click();
    await expect(page.getByText(/Crash interruption:/)).toBeVisible();
    await nav.getByRole('link', { name: 'Incident Explorer' }).click();
    await page.getByRole('button', { name: /^Inspect INC/ }).click();
    await page.getByRole('tab', { name: 'Human Review' }).click();
    await page.getByLabel('Review note').fill('Sandbox review only');
    const approval = page.waitForResponse((response) => response.url().includes('/api/demo/incidents/') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Request Changes', exact: true }).click();
    expect((await approval).ok()).toBeTruthy();
    await expect(page.getByRole('tabpanel', { name: 'Human Review' }).getByText('Human review note: Sandbox review only')).toBeVisible();
    await expectNoHorizontalOverflow(page, width, 'Sandbox human review');
    await nav.getByRole('link', { name: 'Agent Control Room' }).click();
    await page.getByRole('button', { name: 'Inspect Sentinel', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { level: 1 })).toContainText('Agent Inspector');
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(page.getByRole('status', { name: 'Shift control status' })).toHaveText('PAUSED');
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(page.getByRole('status', { name: 'Shift control status' })).toHaveText('RUNNING');
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(page.getByRole('status', { name: 'Shift control status' })).toHaveText('STOPPED');
  });
}

test('plays and scrubs the original recording without write controls', async ({ page }) => {
  const database = new NightOpsDatabase(dbPath);
  try { seedDemo(database, runsDir, reportsDir, root); } finally { database.close(); }
  await page.goto(address);
  await page.getByRole('button', { name: 'Replay Shift', exact: true }).click();
  await expect(page.getByText('REPLAY SHIFT · READ-ONLY')).toBeVisible();
  await page.getByRole('button', { name: '50x', exact: true }).click();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const slider = page.getByRole('slider', { name: /Timeline scrubber/ });
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(0);
  await slider.focus();
  await slider.press('End');
  await page.getByRole('link', { name: 'Incident Explorer' }).click();
  await page.getByRole('button', { name: /^Inspect INC/ }).first().click();
  await page.getByRole('tab', { name: 'Human Review' }).click();
  await expect(page.getByRole('button', { name: 'Approve Ready for Human Merge' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
});
