/**
 * Help and option parsing. The CLI describes itself once as a `Cli`; this renders its help, and
 * completion.ts generates shell completion from the same description.
 */
import { painter } from '../style.ts';
import { SHELLS } from './completion.ts';

/** Where a value comes from: a fixed list, a file path, a ticket id, or nothing to suggest. */
export type Values = readonly string[] | 'file' | 'ticket';

export interface Option {
  name: string;
  short?: string;
  /** The value's placeholder, e.g. `number`. Omit for a flag. */
  arg?: string;
  /** May be given several times. */
  many?: boolean;
  desc: string;
  values?: Values;
  default?: string;
}

export interface Positional {
  name: string;
  desc?: string;
  values?: Values;
  optional?: boolean;
  /** Takes every remaining word. */
  rest?: boolean;
}

export interface Command {
  name: string;
  aliases?: readonly string[];
  summary: string;
  positionals?: readonly Positional[];
  options?: readonly Option[];
  examples?: readonly string[];
  notes?: readonly string[];
  /** What is typed to run it, when not `<cli.run> <name>`. */
  invoke?: string;
}

export interface Cli {
  /** What is typed to run it: one word (`factory`) or a runner and a script (`pnpm tickets`). */
  run: string;
  summary: string;
  commands: readonly Command[];
  /** Options valid with no command (and, for the shells, everywhere). */
  options?: readonly Option[];
  /** Command the CLI runs when none is given, shown in the usage line. */
  defaultCommand?: string;
  examples?: readonly string[];
  notes?: readonly string[];
  /** Arguments of a CLI that has no commands. */
  positionals?: readonly Positional[];
  /** Ticket files, for id completion: their folder and the id prefix (`T-`). */
  tickets?: { dir: string; prefix: string };
}


const names = (c: Command) => [c.name, ...(c.aliases ?? [])];
export const findCommand = (cli: Cli, name: string) => cli.commands.find((c) => names(c).includes(name));

// ---------------------------------------------------------------------------------------------- help

export interface HelpOptions {
  styled?: boolean;
  columns?: number;
}

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}

type Row = readonly [label: string, text: string, paint?: (s: string) => string];

/** Two columns: a label, then wrapped text hanging beside it. Labels too wide get their own line. */
function table(rows: readonly Row[], width: number, indent = 2): string[] {
  const widest = Math.max(0, ...rows.map(([label]) => label.length));
  const labelWidth = Math.min(widest, 40) + 2;
  const room = Math.max(24, width - indent - labelWidth);
  const out: string[] = [];
  for (const [label, text, paint = (s: string) => s] of rows) {
    const lines = wrap(text, room);
    const pad = ' '.repeat(indent);
    if (label.length + 2 > labelWidth) {
      out.push(pad + paint(label), ...lines.map((l) => pad + ' '.repeat(labelWidth) + l));
    } else {
      out.push(pad + paint(label) + ' '.repeat(labelWidth - label.length) + (lines[0] ?? ''), ...lines.slice(1).map((l) => pad + ' '.repeat(labelWidth) + l));
    }
  }
  return out;
}

const optionLabel = (o: Option) =>
  `${o.short ? `-${o.short}, ` : '    '}--${o.name}${o.arg ? ` <${o.arg}>` : ''}`;

function optionRows(options: readonly Option[], p: ReturnType<typeof painter>): Row[] {
  return options.map((o) => {
    const extra = [
      Array.isArray(o.values) && o.values.length <= 8 ? `One of: ${o.values.join(', ')}.` : '',
      o.default !== undefined ? `Default: ${o.default}.` : '',
    ].filter(Boolean).join(' ');
    return [optionLabel(o), [o.desc, extra].filter(Boolean).join(' '), p.command] as Row;
  });
}

const positionalText = (c: Command) =>
  (c.positionals ?? []).map((x) => {
    const n = `${x.name}${x.rest ? '…' : ''}`;
    return x.optional ? `[${n}]` : `<${n}>`;
  }).join(' ');

export const invocation = (cli: Cli, c: Command) => c.invoke ?? `${cli.run} ${c.name}`;

const usageFor = (cli: Cli, c: Command) =>
  [invocation(cli, c), positionalText(c), c.options?.length ? '[options]' : ''].filter(Boolean).join(' ');

/** Help for the whole CLI, or for one command when `commandName` is given. Plain text when `styled` is off. */
export function renderHelp(cli: Cli, commandName?: string, { styled = false, columns = 100 }: HelpOptions = {}): string {
  const p = painter(styled);
  const width = Math.min(Math.max(columns, 60), 100);
  const out: string[] = [];
  const section = (title: string, lines: readonly string[]) => {
    if (lines.length) out.push('', p.heading(title), ...lines);
  };
  const title = (name: string, summary: string) => {
    const [first = '', ...more] = wrap(`${name} — ${summary}`, width);
    return [p.bold(name) + first.slice(name.length), ...more];
  };
  const command = commandName === undefined ? undefined : findCommand(cli, commandName);
  if (commandName !== undefined && !command) throw new Error(unknownCommand(cli, commandName));

  if (command) {
    out.push(...title(invocation(cli, command), command.summary));
    section('Usage', [`  ${p.command(usageFor(cli, command))}`]);
    if (command.aliases?.length) section('Aliases', [`  ${command.aliases.join(', ')}`]);
    section('Arguments', table((command.positionals ?? []).map((x) => [x.name, x.desc ?? (Array.isArray(x.values) ? `One of: ${x.values.join(', ')}.` : ''), p.command] as Row), width));
    section('Options', table(optionRows([...(command.options ?? []), ...(cli.options?.filter((o) => o.name === 'help') ?? [])], p), width));
    section('Notes', (command.notes ?? []).flatMap((n) => wrap(n, width - 2).map((l) => `  ${l}`)));
    section('Examples', (command.examples ?? []).map((e) => `  ${p.dim('$')} ${p.command(e)}`));
    return out.join('\n');
  }

  out.push(...title(cli.run, cli.summary));
  section('Usage', [
    ...(cli.commands.length ? [`  ${p.command(`${cli.run} <command> [options]`)}`] : [`  ${p.command([cli.run, '[options]', ...(cli.positionals ?? []).map((x) => (x.optional ? `[${x.name}]` : `<${x.name}>`))].join(' '))}`]),
    ...(cli.defaultCommand && cli.commands.length ? [`  ${p.command(`${cli.run} [options]`)}  ${p.dim(`(runs ${cli.defaultCommand})`)}`] : []),
  ]);
  section('Commands', table(cli.commands.map((c) => [c.name, c.summary, p.command] as Row), width));
  section('Arguments', table((cli.positionals ?? []).map((x) => [x.name, x.desc ?? '', p.command] as Row), width));
  section('Options', table(optionRows(cli.options ?? [], p), width));
  section('Notes', (cli.notes ?? []).flatMap((n) => wrap(n, width - 2).map((l) => `  ${l}`)));
  section('Examples', (cli.examples ?? []).map((e) => `  ${p.dim('$')} ${p.command(e)}`));
  section('More', table([
    ...(cli.commands.length ? [[`${cli.run} help <command>`, 'Details and examples for one command.', p.command] as Row] : []),
    [`${cli.run} completion <${SHELLS.join('|')}>`, 'Tab completion for your shell.', p.command],
  ], width));
  return out.join('\n');
}

/** The closest command names to a typo, for "did you mean". */
export function suggest(cli: Cli, word: string): string[] {
  const all = cli.commands.flatMap(names);
  const near = (a: string, b: string) => {
    if (b.startsWith(a) || a.startsWith(b)) return true;
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
      let prev = row[0]!;
      row[0] = i;
      for (let j = 1; j <= b.length; j += 1) {
        const tmp = row[j]!;
        row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = tmp;
      }
    }
    return row[b.length]! <= 2;
  };
  return all.filter((n) => near(word.toLowerCase(), n));
}

export function unknownCommand(cli: Cli, word: string): string {
  const close = suggest(cli, word);
  return `Unknown command “${word}”.${close.length ? ` Did you mean ${close.join(' or ')}?` : ''} Run ${cli.run} --help for the list.`;
}

/** Turn a `parseArgs` failure into one line that says what to do next. */
export function friendlyArgError(cli: Cli, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const unknown = /Unknown option '([^']+)'/.exec(message);
  if (unknown) return `Unknown option ${unknown[1]}. Run ${cli.run} --help to see the options.`;
  const missing = /Option '([^']+)'.*argument missing/.exec(message);
  if (missing) return `${missing[1]!.replace(/ <.*$/, '')} needs a value. Run ${cli.run} --help to see the options.`;
  return message.split('\n')[0]!;
}

type ParseOptions<S extends string, B extends string> =
  { [K in S]: { type: 'string'; short?: string; default?: string } } & { [K in B]: { type: 'boolean'; short?: string; default?: boolean } };

/**
 * `parseArgs` options for every option any command of the CLI takes, so help, completion and parsing can't drift.
 * Name the string and flag options in the type arguments so `values` stays typed.
 */
export function parseOptionsOf<S extends string, B extends string>(cli: Cli, defaults: Readonly<Record<string, string | boolean>> = {}): ParseOptions<S, B> {
  const out: Record<string, { type: 'string' | 'boolean'; multiple?: true; short?: string; default?: string | boolean }> = {};
  for (const o of [...(cli.options ?? []), ...cli.commands.flatMap((c) => c.options ?? [])]) {
    out[o.name] = { type: o.arg ? 'string' : 'boolean', ...(o.many && { multiple: true }), ...(o.short && { short: o.short }), ...(o.name in defaults && { default: defaults[o.name]! }) };
  }
  return out as ParseOptions<S, B>;
}

export const HELP_OPTION: Option = { name: 'help', short: 'h', desc: 'Show this help.' };
