import { GitHubClient, SonarQubeClient } from '@nightops/integrations';
import { redactSecrets, type NightOpsConfig, type RunEventRecord, type SonarMetricsSnapshot, type SonarReport } from '@nightops/shared';
import { publicSonarCloud } from './runtime-config.js';
import { lastSourceError, sourceTelemetry } from './source-health.js';

export type IntegrationId = 'github' | 'sonarqube' | 'omega' | 'tirion';
type Status = 'CONFIGURED' | 'DEGRADED' | 'MISSING_TOKEN' | 'LOCAL' | 'DISABLED';
export interface Entry<Id extends IntegrationId> { id: Id; name: string; status: Status; details: string; lastError: string | null }
export interface MainBaseline { branch: 'main'; baselineOnly: true; neverSubstitutesPrGate: true; qualityGate: SonarReport; measures: SonarMetricsSnapshot | null }
export interface IntegrationsStatus {
  github: Entry<'github'> & { rateLimit?: Awaited<ReturnType<GitHubClient['getRateLimit']>> };
  sonarqube: Entry<'sonarqube'> & { mainBaseline?: MainBaseline };
  omega: Entry<'omega'>;
  tirion: Entry<'tirion'>;
}

function modelStatus(config: NightOpsConfig): Status {
  const [provider] = config.NIGHTOPS_OMEGA_MODEL.split(':');
  switch (provider?.toLowerCase()) {
    case 'ollama': return 'LOCAL';
    case 'openai': return config.OPENAI_API_KEY ? 'CONFIGURED' : 'MISSING_TOKEN';
    case 'gemini': case 'google': return config.GEMINI_API_KEY ? 'CONFIGURED' : 'MISSING_TOKEN';
    case 'anthropic': return config.ANTHROPIC_API_KEY ? 'CONFIGURED' : 'MISSING_TOKEN';
    case 'openrouter': return config.OPENROUTER_API_KEY ? 'CONFIGURED' : 'MISSING_TOKEN';
    case 'agentcc': return config.AGENTCC_API_KEY ? 'CONFIGURED' : 'MISSING_TOKEN';
    default: return 'DISABLED';
  }
}

export function integrationStatus(config: NightOpsConfig, events: RunEventRecord[], sandbox = false): IntegrationsStatus {
  const latest = sourceTelemetry(events);
  const githubError = lastSourceError(latest.filter(({ action }) => action?.toLowerCase() === 'github'));
  const sonarError = lastSourceError(latest.filter(({ action }) => action?.toLowerCase() === 'sonarqube'));
  const vortex = Boolean(config.TIRION_VORTEX_TOKEN && config.TIRION_VORTEX_CLOUD && config.TIRION_VORTEX_ORGANIZATION && config.TIRION_VORTEX_PROJECT);
  const entry = <Id extends IntegrationId>(id: Id, name: string, status: Status, details: string, lastError: string | null = null): Entry<Id> =>
    sandbox ? { id, name, status: 'DISABLED', details: 'Demo Sandbox does not contact integrations.', lastError: null }
      : { id, name, status: lastError === null ? status : 'DEGRADED', details, lastError };
  return {
    github: entry('github', 'GitHub', config.GITHUB_TOKEN ? 'CONFIGURED' : 'MISSING_TOKEN',
      config.GITHUB_TOKEN ? 'Token configured; access not checked.' : 'No GitHub token configured.', githubError),
    sonarqube: entry('sonarqube', 'SonarQube', config.SONAR_TOKEN || publicSonarCloud(config) ? 'CONFIGURED' : 'MISSING_TOKEN',
      config.SONAR_TOKEN ? 'Token configured; access not checked.' : publicSonarCloud(config)
        ? 'Public SonarQube Cloud access configured; access not checked.' : 'No SonarQube token configured.', sonarError),
    omega: entry('omega', 'Omega', modelStatus(config), `Model: ${config.NIGHTOPS_OMEGA_MODEL}. Provider availability not checked.`),
    tirion: entry('tirion', 'Tirion', vortex ? 'CONFIGURED' : 'LOCAL', vortex
      ? 'Vortex configuration present; authorization and availability not checked.' : 'Local CLI; Vortex is not configured for this API.'),
  };
}

const timeoutMs = 2_500;
async function probeGitHub(config: NightOpsConfig, entry: IntegrationsStatus['github']): Promise<void> {
  if (!config.GITHUB_TOKEN) return;
  try {
    entry.rateLimit = await new GitHubClient({ token: config.GITHUB_TOKEN, timeoutMs }).getRateLimit();
    entry.details = 'GitHub rate limit retrieved.';
  } catch (error) {
    entry.status = 'DEGRADED';
    entry.lastError = error instanceof Error ? redactSecrets(error.message) : 'GitHub rate limit unavailable';
  }
}

async function probeSonar(config: NightOpsConfig, entry: IntegrationsStatus['sonarqube']): Promise<void> {
  if (!config.SONAR_TOKEN && !publicSonarCloud(config)) return;
  try {
    const client = new SonarQubeClient({ hostUrl: config.SONAR_HOST_URL, organization: config.SONAR_ORG,
      projectKey: config.SONAR_PROJECT_KEY, token: config.SONAR_TOKEN ?? '', timeoutMs });
    const selector = { branch: 'main' };
    const [qualityGate, measures] = await Promise.all([client.getQualityGateStatus(selector), client.getMeasures(selector)]);
    entry.mainBaseline = { ...selector, branch: 'main', baselineOnly: true, neverSubstitutesPrGate: true,
      qualityGate, measures: measures.ok ? measures.data : null };
    entry.details = 'Main branch baseline only; never authorizes PR promotion.';
    const probeError = qualityGate.status === 'UNAVAILABLE' ? qualityGate.notes : !measures.ok ? measures.report.notes : null;
    if (probeError !== null) { entry.status = 'DEGRADED'; entry.lastError = probeError; }
  } catch {
    entry.status = 'DEGRADED';
    entry.lastError = 'SonarQube main baseline unavailable';
  }
}

export async function probeIntegrations(config: NightOpsConfig, status: IntegrationsStatus): Promise<IntegrationsStatus> {
  await Promise.all([probeGitHub(config, status.github), probeSonar(config, status.sonarqube)]);
  return status;
}
