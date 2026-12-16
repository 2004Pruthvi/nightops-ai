import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { mutations, planMutation, runMissingAuthScenario } from './fixtures.js';
import type { Scenario, SourceScenario } from './fixtures.js';

const sourceDir = 'sandbox/deployment-service/src';
const sourceScenarios = Object.keys(mutations) as SourceScenario[];

function editScenario(scenario: SourceScenario | 'reset'): void {
  const root = realpathSync(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  if (!git(['branch', '--show-current']).trim().startsWith('scenario/')) {
    throw new Error('Use a disposable worktree on a scenario/* branch; injection is refused on main');
  }
  const selected = scenario === 'reset' ? undefined : mutations[scenario];
  const sources = sourceScenarios.map((key) => mutations[key]);
  const paths = [...new Set(sources.map((mutation) => mutation.path))];
  const changes = paths.map((path) => {
    const relative = `${sourceDir}/${path}`;
    if (git(['diff', '--cached', '--name-only', '--', relative]).trim()) {
      throw new Error(`Unstage fixture source before injecting or resetting: ${relative}`);
    }
    const file = join(root, relative);
    if (realpathSync(file) !== file) throw new Error(`Fixture source must not be redirected: ${relative}`);
    const committed = git(['show', `HEAD:${relative}`]);
    const current = readFileSync(file, 'utf8');
    const next = planMutation(committed, current, sources.filter((item) => item.path === path),
      selected?.path === path ? selected : undefined);
    return { file, current, next };
  });
  for (const { file, current, next } of changes) {
    if (next !== current) writeFileSync(file, next);
  }
  console.log(scenario === 'reset' ? 'DEMO fixtures reset to HEAD.' : `DEMO scenario ${scenario} injected.`);
}

function main(args: string[]): number {
  const { values } = parseArgs({ args, options: { scenario: { type: 'string' }, help: { type: 'boolean' } } });
  const scenario = values.scenario;
  const choices: readonly string[] = [...sourceScenarios, '4', 'reset'] satisfies Scenario[];
  if (values.help || !scenario || !choices.includes(scenario)) {
    console.log('Usage: npm run scenario -w @nightops/deployment-service -- --scenario 1|2|3|4|reset');
    return values.help ? 0 : 1;
  }
  if (scenario === '4') {
    console.log(JSON.stringify(runMissingAuthScenario()));
    return 2;
  }
  editScenario(scenario as SourceScenario | 'reset');
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Scenario command failed');
  process.exitCode = 1;
}
