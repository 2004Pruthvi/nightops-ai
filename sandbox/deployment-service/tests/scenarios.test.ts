import { expect, it } from 'vitest';
import { applyMutation, mutations, planMutation, runMissingAuthScenario } from '../scenarios/fixtures.js';

it('injects, switches and resets fixtures without overwriting unrelated edits', () => {
  const candidates = [mutations['1'], mutations['3']];
  const baseline = candidates.map((mutation) => mutation.before).join('\n');
  const regression = planMutation(baseline, baseline, candidates, mutations['1']);
  expect(regression).toContain(mutations['1'].after);
  const smell = planMutation(baseline, regression, candidates, mutations['3']);
  expect(smell).toContain(mutations['3'].after);
  expect(smell).not.toContain(mutations['1'].after);
  expect(planMutation(baseline, smell, candidates).replaceAll('\r\n', '\n')).toBe(baseline.replaceAll('\r\n', '\n'));
  expect(() => planMutation(baseline, `${regression}\n// local changes`, candidates)).toThrow('Refusing to overwrite');
});

it('rejects missing or ambiguous anchors', () => {
  const mutation = mutations['2'];
  expect(() => applyMutation('', mutation)).toThrow('exactly one');
  expect(() => applyMutation(`${mutation.before}\n${mutation.before}`, mutation)).toThrow('exactly one');
});

it('escalates missing external authentication instead of attempting a repair', () => {
  expect(runMissingAuthScenario()).toMatchObject({
    mode: 'DEMO', status: 'ESCALATED', repairEligibility: 'ESCALATE', code: 'MISSING_RELEASE_PROVIDER_AUTH',
  });
});
