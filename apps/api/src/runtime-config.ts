import { loadNightOpsConfig, NightOpsConfigSchema, type NightOpsConfig } from '@nightops/shared';

/** A malformed worker setting must not hide otherwise healthy read-only API data. */
export function apiRuntimeConfig(env: Readonly<NodeJS.ProcessEnv> = process.env): NightOpsConfig {
  const parsed = NightOpsConfigSchema.safeParse(env);
  if (parsed.success) return loadNightOpsConfig(env);
  const invalidKeys = new Set(parsed.error.issues.map(({ path }) => path[0]));
  return loadNightOpsConfig(Object.fromEntries(Object.entries(env).filter(([key]) => !invalidKeys.has(key))));
}

export function publicSonarCloud(config: NightOpsConfig): boolean {
  const { origin } = new URL(config.SONAR_HOST_URL);
  return origin === 'https://sonarcloud.io' || origin === 'https://sonarqube.us';
}
