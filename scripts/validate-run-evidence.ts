import { parseArgs } from 'node:util';
import { validateRunEvidence } from '@nightops/reporting';

const usage = 'Usage: npm run validate:run -- --run <dir> [--min-hours <n>] [--allow-demo] [--json]\nMinimum elapsed time defaults to 6 hours. Use --help to show usage.';

function main(args: string[]): number {
  try {
    const { values, tokens } = parseArgs({ args, tokens: true, options: { help: { type: 'boolean' }, run: { type: 'string' },
      'min-hours': { type: 'string' }, 'allow-demo': { type: 'boolean' }, json: { type: 'boolean' } } });
    if (values.help && tokens.length === 1) { console.log(usage); return 0; }
    const raw = values['min-hours'] ?? '6';
    const minHours = Number(raw);
    if (!values.help && values.run?.trim() && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw) && Number.isFinite(minHours) &&
        new Set(tokens.map((token) => token.kind === 'option' ? token.name : token.kind)).size === tokens.length) {
      const result = validateRunEvidence(values.run, { minHours, allowDemo: values['allow-demo'] ?? false });
      if (values.json) console.log(JSON.stringify(result));
      else if (result.valid) console.log(`Valid run evidence (${result.elapsedHours.toFixed(2)} hours)`);
      else console.error(result.errors.join('\n'));
      return result.valid ? 0 : 1;
    }
  } catch { /* Keep untrusted argument values out of diagnostics. */ }
  console.error(usage);
  return 2;
}

process.exitCode = main(process.argv.slice(2));
