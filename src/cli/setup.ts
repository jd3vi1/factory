/** `init`, `upgrade` and `doctor`: they work where there is no valid config yet. */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CONFIG_FILE } from '../config/defaults.ts';
import { findRoot, loadConfig } from '../config/load.ts';
import { createContext } from '../context.ts';
import { doctor, type Check, type DoctorDeps } from '../doctor/doctor.ts';
import { init, type InitOptions, type InitReport } from '../init/init.ts';
import { defaultExec } from '../init/system.ts';
import { upgrade } from '../init/upgrade.ts';
import { createProviders } from '../providers/index.ts';
import { resolveCommand } from '../providers/process.ts';
import { painter, useColor } from '../style.ts';
import { renderBoard, writeBoard } from '../tickets/board.ts';
import { withHumanStatus } from '../tickets/records.ts';
import { loadTickets } from '../tickets/store.ts';
import type { Config } from '../config/schema.ts';
import type { Ticket } from '../tickets/schema.ts';

export const SETUP_COMMANDS = ['init', 'upgrade', 'doctor'];

/** `--log` and `--adopt` take a value or stand alone, which parseArgs cannot express. */
function optionalValue(argv: string[], name: 'log' | 'adopt'): { argv: string[]; value?: boolean | string } {
  const at = argv.findIndex((word) => word === `--${name}` || word.startsWith(`--${name}=`));
  if (at < 0) return { argv };
  const word = argv[at]!;
  const inline = word.includes('=') ? word.slice(word.indexOf('=') + 1) : undefined;
  const next = inline === undefined && argv[at + 1] && !argv[at + 1]!.startsWith('-') ? argv[at + 1] : undefined;
  return { argv: argv.toSpliced(at, next === undefined ? 1 : 2), value: (inline || next) ?? true };
}

const say = (line: string) => console.log(line);

function printInit(report: InitReport): void {
  const p = painter(useColor());
  for (const [title, lines] of [['Created', report.created], ['Changed', report.changed], ['Left alone', report.skipped]] as const) {
    if (lines.length) say(`${p.bold(title)}\n${lines.map((line) => `  ${line}`).join('\n')}`);
  }
  for (const warning of report.warnings) say(p.warn(warning));
  if (report.next.length) say(`${p.bold('Next')}\n${report.next.map((step, index) => `  ${index + 1}. ${step}`).join('\n')}`);
}

function runInit(args: string[], cwd: string, env: NodeJS.ProcessEnv): number {
  const log = optionalValue(args, 'log');
  const adopt = optionalValue(log.argv, 'adopt');
  const { values } = parseArgs({
    args: adopt.argv,
    options: { yes: { type: 'boolean' }, json: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, prefix: { type: 'string' } },
  });
  const options: InitOptions = { env, yes: values.yes, dryRun: values['dry-run'], prefix: values.prefix, log: log.value, adopt: adopt.value };
  const report = init(cwd, options);
  if (!options.dryRun) addBoard(cwd, env, report);
  if (values.json) say(JSON.stringify(report, null, 2));
  else printInit(report);
  return 0;
}

/** The board is generated from the tickets init just wrote; `doctor` expects it to be there. */
function addBoard(root: string, env: NodeJS.ProcessEnv, report: InitReport): void {
  try {
    const config = loadConfig(root);
    if (existsSync(join(root, config.paths.board))) return;
    writeBoard(createContext(root, config, env));
    report.created.push(config.paths.board);
  } catch (error) {
    report.warnings.push(`${(error as Error).message} The board was not written.`);
  }
}

function runUpgrade(args: string[], root: string): number {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' }, 'dry-run': { type: 'boolean' } } });
  const report = upgrade(root, { dryRun: values['dry-run'] });
  if (values.json) say(JSON.stringify(report, null, 2));
  else {
    for (const path of report.changed) say(`${values['dry-run'] ? 'Would rewrite' : 'Rewrote'} ${path}`);
    for (const line of report.skipped) say(line);
    for (const warning of report.warnings) say(painter(useColor()).warn(warning));
  }
  return 0;
}

/** The doctor's view of the runner's own modules. */
function doctorDeps(env: NodeJS.ProcessEnv): DoctorDeps<Config, Ticket> {
  const providers = createProviders(env);
  return {
    env,
    exec: defaultExec,
    loadConfig: (root) => {
      if (!existsSync(join(root, CONFIG_FILE))) throw new Error(`There is no ${CONFIG_FILE} in ${root}.`);
      return loadConfig(root);
    },
    loadTickets: (root, config) => loadTickets(createContext(root, config, env)),
    renderBoard: (tickets, config) => { const ctx = createContext(resolve('.'), config, env); return renderBoard(ctx, withHumanStatus(ctx, tickets)); },
    provider: (id) => {
      if (!Object.hasOwn(providers, id)) return undefined;
      // The stub is a script Node runs; the others are found the way a run finds them.
      const bin = id === 'stub' ? process.execPath : id;
      return { bin: resolveCommand(bin, env) ?? bin, ...id === 'opencode' && { models: Object.values(providers.opencode!.models).map((model) => model.id) } };
    },
  };
}

function renderChecks(checks: Check[]): string {
  const p = painter(useColor());
  const failed = checks.filter((check) => !check.ok);
  const errors = failed.filter((check) => check.level === 'error').length;
  const warnings = failed.length - errors;
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return [
    ...checks.map((check) => {
      if (check.ok) return p.ok(check.message);
      const line = check.level === 'error' ? p.fail(check.message) : p.warn(check.message);
      return check.fix ? `${line}\n  fix: ${check.fix}` : line;
    }),
    failed.length ? `${count(errors, 'error')}, ${count(warnings, 'warning')}.` : 'Everything checks out.',
  ].join('\n');
}

function runDoctor(args: string[], root: string, env: NodeJS.ProcessEnv): number {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' }, fix: { type: 'boolean' } } });
  const checks = doctor(root, doctorDeps(env), { fix: values.fix });
  if (values.json) say(JSON.stringify(checks, null, 2));
  else say(renderChecks(checks));
  return checks.some((check) => !check.ok && check.level === 'error') ? 1 : 0;
}

export function runSetup(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): number {
  // init sets up the folder you are in; the others act on the project that folder belongs to.
  if (command === 'init') return runInit(args, cwd, env);
  const root = findRoot(cwd) ?? join(cwd);
  return command === 'upgrade' ? runUpgrade(args, root) : runDoctor(args, root, env);
}
