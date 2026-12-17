import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const executablePath = process.env.PLAYWRIGHT_CHROME_PATH ?? [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome',
].find((path) => existsSync(path));

export default defineConfig({ testDir: './tests/e2e', testMatch: '**/*.spec.ts',
  use: { browserName: 'chromium', launchOptions: executablePath ? { executablePath } : {} },
});
