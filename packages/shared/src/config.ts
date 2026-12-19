import { z } from 'zod';

export const secretEnvKeys = [
  'GITHUB_TOKEN', 'SONAR_TOKEN', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY', 'AGENTCC_API_KEY', 'TIRION_VORTEX_TOKEN',
] as const;

const nonEmpty = z.string().trim().min(1);
const optionalText = z.string().trim().transform((value) => value || undefined).optional();
const repository = z.string().regex(/^[a-z\d]+(?:-[a-z\d]+)*\/[a-z\d_.-]+$/i)
  .refine((value) => !/\/(?:\.|\.\.)$/.test(value));
const webUrl = z.url({ protocol: /^https?$/ }).pipe(z.string().refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password;
}, 'URL must not include credentials'));

function integer(fallback: string, min: number, max = Number.MAX_SAFE_INTEGER) {
  return z.string().trim().regex(/^\d+$/).transform(Number).pipe(z.int().min(min).max(max)).prefault(fallback);
}

export const NightOpsConfigSchema = z.object({
  NIGHTOPS_ALLOWED_REPOS: z.string().transform((value) => value.split(',').map((entry) => entry.trim()))
    .pipe(z.array(repository).min(1)).transform((repos) => [...new Set(repos.map((repo) => repo.toLowerCase()))])
    .prefault('2004Pruthvi/nightops-ai'),
  SONAR_ORG: nonEmpty.default('2004pruthvi'),
  SONAR_PROJECT_KEY: nonEmpty.default('2004pruthvi_nightops-ai'),
  SONAR_HOST_URL: webUrl.default('https://sonarcloud.io'),
  NIGHTOPS_OMEGA_MODEL: z.string().trim().regex(/^[a-z][a-z\d-]*:\S+$/i).default('ollama:qwen2.5-coder:7b'),
  OLLAMA_HOST: webUrl.default('http://localhost:11434'),
  OLLAMA_NUM_CTX: integer('32768', 1),
  NIGHTOPS_DB_PATH: nonEmpty.default('.nightops/nightops.sqlite'),
  NIGHTOPS_SHIFT_DURATION_MINUTES: integer('420', 1),
  NIGHTOPS_POLL_INTERVAL_SECONDS: integer('600', 1),
  NIGHTOPS_REGRESSION_TIMEOUT_MS: integer('240000', 10_000, 900_000),
  NIGHTOPS_SONAR_TIMEOUT_MS: integer('480000', 5_000, 900_000),
  NIGHTOPS_MAX_REPAIR_RETRIES: integer('2', 0, 2),
  NIGHTOPS_MAX_CHANGED_FILES: integer('5', 1),
  NIGHTOPS_MAX_DIFF_LINES: integer('250', 1),
  NIGHTOPS_API_PORT: integer('4310', 1, 65535),
  NIGHTOPS_API_HOST: nonEmpty.default('127.0.0.1'),
  TIRION_VORTEX_CLOUD: optionalText,
  TIRION_VORTEX_ORGANIZATION: optionalText,
  TIRION_VORTEX_PROJECT: optionalText,
  ...Object.fromEntries(secretEnvKeys.map((key) => [key, optionalText] as const)) as Record<
    (typeof secretEnvKeys)[number], typeof optionalText
  >,
});

export type NightOpsConfig = z.infer<typeof NightOpsConfigSchema>;

export function sonarRepository(config: NightOpsConfig): string | undefined {
  const project = config.SONAR_PROJECT_KEY.toLowerCase();
  const owner = config.SONAR_ORG.toLowerCase();
  return config.NIGHTOPS_ALLOWED_REPOS.find((repo) => project === repo.replace('/', '_') || project === repo) ??
    config.NIGHTOPS_ALLOWED_REPOS.find((repo, index) => index === 0 && repo.startsWith(`${owner}/`));
}

export function loadNightOpsConfig(env: Readonly<NodeJS.ProcessEnv> = process.env): NightOpsConfig {
  const result = NightOpsConfigSchema.safeParse(env);
  if (!result.success) {
    const keys = new Set(result.error.issues.map((issue) => String(issue.path[0])));
    throw new Error(`Invalid NightOps configuration: ${[...keys].join(', ')}`);
  }
  return result.data;
}
