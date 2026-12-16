const commands = ['shift:start', 'shift:status', 'shift:resume', 'demo'] as const;
type ShiftCommand = (typeof commands)[number];

const help = `NightOps AI — Phase 2 scaffold
Usage: npm run <command> [-- --help]

  shift:start   Prepare the shift start command
  shift:status  Show scaffold status (no shift data)
  shift:resume  Prepare the recovery command
  demo          Show the labeled demo entrypoint
`;

const messages: Record<ShiftCommand, string> = {
  'shift:start': 'Phase 2 scaffold: no shift started. Scheduling is not implemented.',
  'shift:status': 'Phase 2 scaffold: no shift status data is available.',
  'shift:resume': 'Phase 2 scaffold: no shift resumed. Recovery is not implemented.',
  demo: 'DEMO — Phase 2 scaffold. No live workflows or evidence were created.',
};

export function routeWorkerCli(args: readonly string[]): { exitCode: number; message: string } {
  if (args.length === 0 || (args.length <= 2 && args.at(-1) === '--help')) {
    return { exitCode: 0, message: help };
  }
  const command = commands.find((choice) => choice === args[0]);
  return command && args.length === 1
    ? { exitCode: 0, message: messages[command] }
    : { exitCode: 2, message: 'Unknown command or argument. Use --help for usage.' };
}
