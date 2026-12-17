import { routeWorkerCli } from './index.js';

const controller = new AbortController();
const stop = () => { controller.abort(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
const result = await routeWorkerCli(process.argv.slice(2), controller.signal).finally(() => {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
});
const stream = result.exitCode === 0 ? process.stdout : process.stderr;
stream.write(`${result.message}\n`);
process.exitCode = result.exitCode;
