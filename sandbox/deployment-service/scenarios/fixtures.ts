export type SourceScenario = '1' | '2' | '3';
export type Scenario = SourceScenario | '4' | 'reset';

interface Mutation {
  readonly path: 'metrics.ts' | 'release-summary.ts';
  readonly before: string;
  readonly after: string;
}

export const mutations = {
  '1': {
    path: 'metrics.ts',
    before: 'successRate: ratio(successful, total),',
    after: 'successRate: ratio(successful, successful + failed),',
  },
  '2': {
    path: 'release-summary.ts',
    before: "timeZone, calendar: 'iso8601',",
    after: "timeZone: 'UTC', calendar: 'iso8601',",
  },
  '3': {
    path: 'metrics.ts',
    before: `  values.sort((a, b) => a - b);
  return values[Math.ceil(values.length * 0.95) - 1] ?? null;`,
    after: `  const ordered: number[] = [];
  for (const latency of values) {
    if (ordered.length === 0) {
      ordered.push(latency);
    } else {
      let inserted = false;
      for (const [index, previous] of ordered.entries()) {
        if (latency <= previous) {
          if (latency === previous) {
            ordered.splice(index + 1, 0, latency);
          } else {
            ordered.splice(index, 0, latency);
          }
          inserted = true;
          break;
        }
      }
      if (!inserted) {
        ordered.push(latency);
      }
    }
  }
  return ordered[Math.ceil(ordered.length * 0.95) - 1] ?? null;`,
  },
} as const satisfies Readonly<Record<SourceScenario, Mutation>>;

export function applyMutation(source: string, mutation: Mutation): string {
  const start = source.indexOf(mutation.before);
  if (start === -1 || source.lastIndexOf(mutation.before) !== start) {
    throw new Error(`Expected exactly one clean fixture anchor in ${mutation.path}`);
  }
  return source.slice(0, start) + mutation.after + source.slice(start + mutation.before.length);
}

export function planMutation(committed: string, current: string, candidates: readonly Mutation[], selected?: Mutation): string {
  const baseline = committed.replaceAll('\r\n', '\n');
  const variants = candidates.map((mutation) => applyMutation(baseline, mutation));
  const normalizedCurrent = current.replaceAll('\r\n', '\n');
  if (normalizedCurrent !== baseline && !variants.includes(normalizedCurrent)) {
    throw new Error('Refusing to overwrite local edits outside a known demonstration fixture');
  }
  const next = selected ? applyMutation(baseline, selected) : baseline;
  return current.includes('\r\n') ? next.replaceAll('\n', '\r\n') : next;
}

class ReleaseProviderAuthError extends Error {
  readonly code = 'MISSING_RELEASE_PROVIDER_AUTH';
}

function loadExternalReleaseMetadata(auth: string | undefined): { provider: 'offline-fixture' } {
  if (!auth?.trim()) throw new ReleaseProviderAuthError('External release provider requires operator-supplied authentication');
  // The fixture never uses a real provider or reads the user's credentials.
  return { provider: 'offline-fixture' };
}

export function runMissingAuthScenario() {
  try {
    loadExternalReleaseMetadata(undefined);
  } catch (error) {
    if (!(error instanceof ReleaseProviderAuthError)) throw error;
    return { mode: 'DEMO', scenario: 4, status: 'ESCALATED', repairEligibility: 'ESCALATE', code: error.code, reason: error.message } as const;
  }
  throw new Error('Missing authentication was not rejected');
}
