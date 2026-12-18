import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJsonLogger, loadNightOpsConfig } from '@nightops/shared';
import { buildServer } from './index.js';

const log = createJsonLogger();

try {
  const config = loadNightOpsConfig();
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const server = buildServer({
    dbPath: resolve(root, config.NIGHTOPS_DB_PATH),
    runsDir: resolve(root, process.env.NIGHTOPS_RUNS_DIR?.trim() || 'runs'),
    reportsDir: resolve(root, process.env.NIGHTOPS_REPORTS_DIR?.trim() || 'reports'),
  });
  const address = await server.listen({ host: config.NIGHTOPS_API_HOST, port: config.NIGHTOPS_API_PORT });
  log('info', 'NightOps API listening', { address });
} catch (error) {
  log('error', error instanceof Error ? error.message : 'NightOps API startup failed');
  process.exitCode = 1;
}
