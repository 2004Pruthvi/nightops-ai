import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NightOpsDatabase } from '@nightops/persistence';
import { buildServer, type AgentsView, type IncidentDetails, type MorningReportView, type Overview, type RecoveryView } from '../../apps/api/src/index.js';
import { seedDemo } from '../../apps/worker/src/demo.js';

export async function dashboardFixture() {
  const root = mkdtempSync(join(tmpdir(), 'nightops-dashboard-unit-'));
  const dbPath = join(root, 'nightops.sqlite');
  const runsDir = join(root, 'runs');
  const reportsDir = join(root, 'reports');
  const app = buildServer({ dbPath, runsDir, reportsDir, dashboardDistDir: join(root, 'site') });
  try {
    const empty = (await app.inject('/api/overview')).json<Overview>();
    const database = new NightOpsDatabase(dbPath);
    try { seedDemo(database, runsDir, reportsDir, root); }
    finally { database.close(); }
    return {
      empty,
      overview: (await app.inject('/api/overview')).json<Overview>(),
      agents: (await app.inject('/api/agents')).json<AgentsView>(),
      incidents: (await app.inject('/api/incidents')).json<{ incidents: IncidentDetails[] }>(),
      recovery: (await app.inject('/api/recovery')).json<RecoveryView>(),
      report: (await app.inject('/api/morning-report')).json<MorningReportView>(),
    };
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
}
