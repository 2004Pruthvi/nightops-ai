import { describe, expect, it } from 'vitest';
import { loadNightOpsConfig } from '../../packages/shared/src/config.js';

describe('loadNightOpsConfig', () => {
  it('provides keyless defaults', () => {
    expect(loadNightOpsConfig({})).toMatchObject({
      NIGHTOPS_ALLOWED_REPOS: ['2004pruthvi/nightops-ai'], SONAR_ORG: '2004pruthvi',
      SONAR_PROJECT_KEY: '2004pruthvi_nightops-ai', SONAR_HOST_URL: 'https://sonarcloud.io',
      NIGHTOPS_OMEGA_MODEL: 'ollama:qwen2.5-coder:7b', OLLAMA_HOST: 'http://localhost:11434', OLLAMA_NUM_CTX: 32768,
      NIGHTOPS_DB_PATH: '.nightops/nightops.sqlite', NIGHTOPS_SHIFT_DURATION_MINUTES: 420,
      NIGHTOPS_POLL_INTERVAL_SECONDS: 600, NIGHTOPS_REGRESSION_TIMEOUT_MS: 240_000, NIGHTOPS_SONAR_TIMEOUT_MS: 480_000,
      NIGHTOPS_MAX_REPAIR_RETRIES: 2,
      NIGHTOPS_MAX_CHANGED_FILES: 5, NIGHTOPS_MAX_DIFF_LINES: 250, NIGHTOPS_API_PORT: 4310,
    });
    expect(loadNightOpsConfig({ GITHUB_TOKEN: '  ' }).GITHUB_TOKEN).toBeUndefined();
  });

  it('deduplicates allowlist entries and accepts explicit overrides', () => {
    const config = loadNightOpsConfig({
      NIGHTOPS_ALLOWED_REPOS: ' a/one, B/two, A/ONE ', NIGHTOPS_API_PORT: '8080', NIGHTOPS_MAX_REPAIR_RETRIES: '0',
    });
    expect(config.NIGHTOPS_ALLOWED_REPOS).toEqual(['a/one', 'b/two']);
    expect(config.NIGHTOPS_API_PORT).toBe(8080);
    expect(config.NIGHTOPS_MAX_REPAIR_RETRIES).toBe(0);
  });

  it.each([10_000, 900_000])('accepts regression timeouts at the inclusive bound %d', (timeout) => {
    expect(loadNightOpsConfig({ NIGHTOPS_REGRESSION_TIMEOUT_MS: String(timeout) }).NIGHTOPS_REGRESSION_TIMEOUT_MS).toBe(timeout);
  });

  it.each([5_000, 900_000])('accepts Sonar timeouts at the inclusive bound %d', (timeout) => {
    expect(loadNightOpsConfig({ NIGHTOPS_SONAR_TIMEOUT_MS: String(timeout) }).NIGHTOPS_SONAR_TIMEOUT_MS).toBe(timeout);
  });

  it.each([
    ['NIGHTOPS_REGRESSION_TIMEOUT_MS', '9999'], ['NIGHTOPS_REGRESSION_TIMEOUT_MS', '900001'],
    ['NIGHTOPS_SONAR_TIMEOUT_MS', '4999'], ['NIGHTOPS_SONAR_TIMEOUT_MS', '900001'],
    ['NIGHTOPS_ALLOWED_REPOS', ''], ['NIGHTOPS_ALLOWED_REPOS', 'owner/..'], ['NIGHTOPS_ALLOWED_REPOS', 'owner/repo,'],
    ['NIGHTOPS_API_PORT', '65536'], ['NIGHTOPS_API_PORT', ''], ['NIGHTOPS_API_PORT', '1.5'],
    ['NIGHTOPS_API_PORT', '0x1F90'], ['NIGHTOPS_MAX_REPAIR_RETRIES', '3'], ['SONAR_HOST_URL', 'not a url'],
    ['SONAR_HOST_URL', 'https://user:private-value@example.com'], ['OLLAMA_HOST', 'file:///tmp/file'],
  ])('rejects invalid %s without echoing its value', (key, value) => {
    expect(() => loadNightOpsConfig({ [key]: value })).toThrow(new Error(`Invalid NightOps configuration: ${key}`));
  });
});
