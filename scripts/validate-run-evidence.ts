import { parseArgs } from 'node:util';

const usage = 'Usage: npx tsx scripts/validate-run-evidence.ts --run <run-directory>\nPhase 2 scaffold: evidence validation is not yet implemented.';

function main(args: string[]): number {
  try {
    const { values } = parseArgs({ args, options: { help: { type: 'boolean' }, run: { type: 'string' } } });
    if (values.help) {
      console.log(usage);
      return 0;
    }
    if (values.run?.trim()) {
      console.error('No evidence was validated: the validator is not implemented in Phase 2.');
      return 1;
    }
  } catch {
    // Keep untrusted argument values out of diagnostic output.
  }
  console.error(usage);
  return 2;
}

process.exitCode = main(process.argv.slice(2));
