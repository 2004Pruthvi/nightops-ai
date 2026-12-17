import { routeWorkerCli } from './index.js';

const result = await routeWorkerCli(process.argv.slice(2));
const stream = result.exitCode === 0 ? process.stdout : process.stderr;
stream.write(`${result.message}\n`);
process.exitCode = result.exitCode;
