import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { NightOpsDatabase } from '@nightops/persistence';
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
test.afterEach(async () => {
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
  await expect(page.getByText('DEMO MODE', { exact: true })).toBeVisible();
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
  await expect(page.getByRole('tab', { name: /^Diff/ })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.getByLabel('Review note').fill('Reviewed demo evidence');
  await page.getByRole('button', { name: 'Approve Ready for Human Merge' }).click();
  await expect(page.getByText('APPROVED', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByLabel('Search incidents').fill('health check');
  await page.getByRole('button', { name: /^Inspect INC/ }).click();
  await page.getByRole('tab', { name: /^Recovery/ }).click();
  await expect(page.getByText('Human review note: Reviewed demo evidence')).toBeVisible();
  await nav.getByRole('link', { name: 'Recovery Timeline' }).click();
  await expect(nav.getByRole('link', { name: 'Recovery Timeline' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText(/Crash interruption:/)).toBeVisible();
  await expect(page.getByText(/Resumed stage: SONAR_PASSED/)).toBeVisible();
  await expect(page.getByText(/Duplicate PR creation prevented/)).toBeVisible();
  await nav.getByRole('link', { name: 'Morning Report' }).click();
  await expect(nav.getByRole('link', { name: 'Morning Report' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Good morning, Pruthvi. Here is what happened while you were asleep.' })).toBeVisible();
  const exportLink = page.getByRole('link', { name: 'Export Markdown' });
  await expect(exportLink).toHaveAttribute('href', '/api/morning-report/export?format=md');
  expect((await page.request.get(`${address}/api/morning-report/export?format=md`)).status()).toBe(200);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Shift control status' })).toHaveText('PAUSED');
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Shift control status' })).toHaveText('RUNNING');
});

test('shows the honest empty-shift banner', async ({ page }) => {
  await page.goto(address);
  await expect(page.getByText('No shift data recorded yet', { exact: true })).toBeVisible();
});
