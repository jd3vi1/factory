/** Route one command line. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { findRoot, parseConfig } from '../config/load.ts';
import { createContext, openProject, type Context } from '../context.ts';
import { runGate } from '../gate/run.ts';
import { releaseMerged } from '../release/after-merge.ts';
import { mergeFinished } from '../release/merge-finished.ts';
import { releasesInRun } from '../release/when.ts';
import { verifyMain } from '../verify-main/verify.ts';
import { ensureIgnored } from '../runner/ignore.ts';
import { LIMITED_MARK, PARALLEL_ENV, STOPPED_MARK } from '../runner/parallel.ts';
import { LimitError } from '../runner/limits.ts';
import { syncBoard } from '../runner/sync.ts';
import { painter, useColor } from '../style.ts';
import { readTicket } from '../tickets/store.ts';
import { probePorts } from '../verify/ports.ts';
import { runVerify } from '../verify/verify.ts';
import { findCommand, friendlyArgError, parseOptionsOf, unknownCommand, type Cli, type Command } from './help.ts';
import { printCompletion, showHelp } from './output.ts';
import { runSetup, SETUP_COMMANDS } from './setup.ts';
import { showSummary, verifyMainCommand } from './unattended.ts';
import { agentsCommand } from './agents.ts';
import { diffCommand } from './diff.ts';
import { settingsCommand, type SettingsValues } from './settings.ts';
import { showStatus } from './status.ts';
import { stopCommand } from './stop.ts';
import { uiCommand, type UiValues } from './ui.ts';
import { answerRunning, liveCommand, type LiveValues } from './live.ts';
import { notifyCommand } from './notify.ts';
import { runCommand, type RunValues } from './run.ts';
import { factoryCli } from './specs.ts';
import { draftCommand, type DraftValues } from './draft.ts';
import { importCommand, type ImportValues } from './import.ts';
import { runTicketCommand, type TicketValues } from './tickets.ts';

/** Help and completion work outside a project too, with the default settings. */
function contextFor(cwd: string, env: NodeJS.ProcessEnv, needsProject: boolean): Context {
  if (needsProject || findRoot(cwd)) return openProject(cwd, env);
  return createContext(cwd, parseConfig({ project: { ticketPrefix: 'T' } }), env);
}

async function releaseAndVerify(ctx: Context): Promise<number> {
  if (await releaseMerged(ctx) === 0) return 0;
  return verifyMain(ctx).some(({ ok }) => !ok) ? 1 : 0;
}

function gateCommand(ctx: Context): number {
  if (!ctx.config.gate.length) throw new Error('"gate" is empty in factory.config.json. Add at least one step, e.g. { "name": "test", "run": ["npm", "test"] }.');
  const runs = join(ctx.root, ctx.config.paths.runs);
  ensureIgnored(ctx, runs);
  const dir = join(runs, 'gate');
  mkdirSync(dir, { recursive: true });
  const result = runGate(ctx, join(dir, 'check.log'));
  const p = painter(useColor());
  if (result.ok) {
    ctx.log(p.ok(`Gate passed in ${result.seconds}s.`));
    return 0;
  }
  console.error(p.fail(`Gate failed at ${result.step} in ${result.seconds}s.`));
  console.error(result.excerpt);
  return 1;
}

/** Arguments a command cannot do without. */
const required = (command: Command) => (command.positionals ?? []).filter((x) => !x.optional).length;

async function route(ctx: Context, cli: Cli, argv: string[]): Promise<number> {
  // Everything after `verify` belongs to the check, flags included.
  if (argv[0] === 'verify') return runVerify(ctx, argv[1], argv.slice(2));

  const all = parseOptionsOf(cli);
  const [name] = parseArgs({ args: argv, options: all, allowPositionals: true, strict: false }).positionals;
  if (name === 'help' || name === 'completion') {
    const { positionals } = parseArgs({ args: argv, options: all, allowPositionals: true, strict: false });
    if (name === 'help') showHelp(ctx, cli, positionals[1]);
    else printCompletion(ctx, positionals[1]);
    return 0;
  }
  const command = name === undefined ? undefined : findCommand(cli, name);
  if (name !== undefined && !command) throw new Error(unknownCommand(cli, name));
  // A bare `factory` takes the root options; a command takes its own.
  const options: Record<string, { type: 'string' | 'boolean'; multiple?: true; short?: string; default?: string | boolean }> =
    parseOptionsOf({ ...cli, options: command ? [] : cli.options, commands: command ? [command] : [] });
  options.help = { type: 'boolean', short: 'h' };
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options, allowPositionals: true });
  } catch (error) {
    throw new Error(friendlyArgError(command ? { ...cli, run: command.invoke ?? `${cli.run} ${command.name}` } : cli, error), { cause: error });
  }
  const { values, positionals } = parsed as { values: Record<string, string | boolean | string[] | undefined>; positionals: string[] };
  const args = positionals.slice(1);
  if (values.help) {
    showHelp(ctx, cli, command?.name);
    return 0;
  }
  if (command?.name === 'run') {
    if (args[0] === 'help') showHelp(ctx, cli, 'run');
    else if (args[0] === 'completion') printCompletion(ctx, args[1]);
    else return runCommand(ctx, args, values as RunValues);
    return 0;
  }
  if (command?.name === 'ports') return probePorts(ctx, args);
  if (command?.name === 'gate') return gateCommand(ctx);
  if (command?.name === 'release') {
    // What was just released is checked the way a run's releases are.
    return await releaseAndVerify(ctx);
  }
  if (command?.name === 'sync') {
    ctx.log(painter(useColor()).ok(await syncBoard(ctx)));
    return 0;
  }
  if (command?.name === 'status') return showStatus(ctx, values.json === true);
  if (command?.name === 'diff') return diffCommand(ctx, args, values.json === true);
  if (command?.name === 'agents') return agentsCommand(ctx, values.json === true);
  if (command?.name === 'settings') return settingsCommand(ctx, args, values as SettingsValues);
  if (command?.name === 'live') return liveCommand(ctx, values as LiveValues);
  if (command?.name === 'notify') return notifyCommand(ctx);
  if (command?.name === 'ui') return uiCommand(ctx, values as UiValues);
  if (command && command.name !== 'show' && args.length < required(command)) {
    console.error(painter(useColor()).fail(`Missing arguments for ${command.name}.`));
    showHelp(ctx, cli, command.name);
    return 1;
  }
  if (command?.name === 'merge') {
    await mergeFinished(ctx, args.map((arg) => readTicket(ctx, arg).id));
    if (values.release !== true || releasesInRun(ctx.config)) return 0;
    return await releaseAndVerify(ctx);
  }
  if (command?.name === 'stop') return await stopCommand(ctx, args);
  // A run that asks while it works is told at once; any other question is on the ticket.
  if (command?.name === 'answer' && await answerRunning(ctx, args[0]!, args.slice(1).join(' '))) return 0;
  if (command?.name === 'verify-main') return verifyMainCommand(ctx);
  if (command?.name === 'summary') return showSummary(ctx, values.json === true);
  if (command?.name === 'draft') {
    await draftCommand(ctx, args, values as DraftValues);
    return 0;
  }
  if (command?.name === 'import') {
    importCommand(ctx, args, values as ImportValues);
    return 0;
  }
  runTicketCommand(ctx, command?.name ?? 'list', args, values as TicketValues);
  return 0;
}

export async function main(argv: string[], cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): Promise<number> {
  try {
    const [first, ...rest] = argv;
    if (first && SETUP_COMMANDS.includes(first) && !rest.includes('--help') && !rest.includes('-h')) return runSetup(first, rest, cwd, env);
    const words = argv[0] === 'run' ? argv.slice(1, 2) : argv.slice(0, 1);
    const askingAboutCli = argv[0] !== 'verify' && (argv.includes('--help') || argv.includes('-h') || words[0] === 'help' || words[0] === 'completion');
    const ctx = contextFor(cwd, env, !askingAboutCli);
    return await route(ctx, factoryCli(ctx), argv);
  } catch (error) {
    console.error(painter(useColor()).fail((error as Error).message));
    // The parent of a parallel run sums up with this line.
    if (env[PARALLEL_ENV] === '1' && error instanceof LimitError) console.error(`${LIMITED_MARK}${error.provider} ${error.resetsAt ?? ''}`);
    if (env[PARALLEL_ENV] === '1') console.error(`${STOPPED_MARK}${(error as Error).message.split('\n')[0]}`);
    return (error as { exitCode?: number }).exitCode ?? 1;
  }
}
