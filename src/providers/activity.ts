/**
 * Tells a person what an agent is doing, from the events its CLI prints: what it says, which files it reads and
 * changes, what it runs and how that ended. Looking around is gathered into one line, since an agent reads for minutes
 * on end; changes, commands and failures get their own.
 */
import { stripVTControlCharacters } from 'node:util';
import { painter, useColor } from '../style.ts';
import { duration, stamp } from '../times.ts';
import { brief, listed, readShell, short, shownPath, withoutSecrets } from './shell.ts';

export type ActivityOptions = {
  cwd: string;
  /** What it is doing right now, for the status of the run. */
  onActivity?: (doing: string) => void;
  print?: (line: string) => void;
  now?: () => number;
};

/** Reads are shown at the latest after this long, or this many. */
const GATHER_MS = 60_000;
const GATHER_MOST = 12;
/** A command this quick is not worth a line about how it ended, unless it failed or counted something. */
const SLOW_MS = 15_000;
/** What a count in the output is worth showing for. */
const CHECKS = /test|check|lint|spec|verify|build|tsc|jest|mocha|playwright|cargo|gradle|mvn|make|go /i;
const COUNTS = /\b\d+\s+(?:tests?\s+)?(?:passed|failed|passing|failing|errors?|problems?|warnings?)\b/i;

/** The one line of a command's output that says how it went: the last that counts something, else the last. */
export function telling(output: string, failed: boolean): string {
  const lines = stripVTControlCharacters(output).split('\n').map((line) => line.trim().replace(/^\d+:\s*/, '')).filter((line) => /\w/.test(line) && !/^Exit code \d+$/.test(line));
  const counted = lines.findLast((line) => COUNTS.test(line) && line.length < 200);
  const line = counted ?? (failed ? lines.findLast((one) => /error|fail|cannot|not found|denied/i.test(one)) ?? lines.at(-1) : undefined);
  return line ? brief(line, 140) : '';
}

export class Activity {
  private readonly options: ActivityOptions;
  private reads: string[] = [];
  private searches: string[] = [];
  private gatheredAt = 0;
  private lastNote = '';
  private open = new Map<string, { text: string; at: number; several: boolean }>();
  private readonly seen = { read: new Set<string>(), commands: 0, failed: 0 };

  constructor(options: ActivityOptions) { this.options = options; }

  private now() { return this.options.now?.() ?? Date.now(); }

  private line(text: string, tone?: 'dim' | 'red' | 'bold') {
    const styled = useColor();
    const { dim, paint } = painter(styled);
    (this.options.print ?? console.log)(`${dim(stamp(new Date(this.now())))}  ${tone ? paint(tone, text) : text}`);
  }

  private flush() {
    const { reads, searches } = this;
    if (!reads.length && !searches.length) return;
    const parts = [reads.length && `Looked at ${listed([...new Set(reads.map(short))], 4)}`, searches.length && `${reads.length ? 'searched' : 'Searched'} for ${searches.slice(0, 2).map((one) => `“${one}”`).join(' and ')}`];
    this.reads = [];
    this.searches = [];
    this.line(parts.filter(Boolean).join('; '), 'dim');
  }

  private look(reads: string[], searches: string[]) {
    if (!reads.length && !searches.length) return;
    if (!this.reads.length && !this.searches.length) this.gatheredAt = this.now();
    for (const path of reads) { if (!this.reads.includes(path)) this.reads.push(path); if (!path.startsWith('git ')) this.seen.read.add(path); }
    for (const one of searches) if (!this.searches.includes(one)) this.searches.push(one);
    this.options.onActivity?.(reads.length ? `Looking at ${listed(reads.map(short), 2)}` : `Searching for “${searches[0]}”`);
    if (this.reads.length + this.searches.length >= GATHER_MOST || this.now() - this.gatheredAt > GATHER_MS) this.flush();
  }

  private changed(paths: string[]) {
    this.flush();
    this.line(`Changed ${listed(paths, 4)}`);
    this.options.onActivity?.(`Changing ${listed(paths.map(short), 2)}`);
  }

  /** What the agent says itself. */
  note(text: string) {
    const said = withoutSecrets(text.trim());
    if (!said || said === this.lastNote) return;
    this.flush();
    this.lastNote = said;
    const lines = said.split('\n').filter((one) => one.trim());
    const shown = lines.slice(0, 6).map((one) => (one.length > 400 ? `${one.slice(0, 399)}…` : one));
    this.line(shown.join('\n       ') + (lines.length > 6 ? ' …' : ''), 'bold');
    this.options.onActivity?.(brief(said, 160));
  }

  shell(command: string, id?: string) {
    const { reads, searches, changes, runs } = readShell(command, this.options.cwd);
    if (runs.length || changes.length) this.flush();
    this.look(reads, searches);
    if (changes.length) this.changed(changes);
    if (!runs.length) return;
    this.flush();
    this.seen.commands++;
    for (const run of runs.slice(0, 3)) this.line(`Running ${run}`);
    if (runs.length > 3) this.line(`  and ${runs.length - 3} more in the same command`);
    // Scripts and clean-up go before what the command is for.
    const main = runs.find((run) => CHECKS.test(run)) ?? runs.at(-1)!;
    this.options.onActivity?.(`Running ${main}`);
    if (id) this.open.set(id, { text: main, at: this.now(), several: runs.length > 1 });
  }

  /** How a command ended; `failed` as the CLI reports it, since a pipe hides the exit code. */
  ended(id: string, failed: boolean, output: string) {
    const run = this.open.get(id);
    if (!run) return;
    this.open.delete(id);
    const took = this.now() - run.at;
    const says = failed || CHECKS.test(run.text) ? telling(output, failed) : '';
    if (failed) this.seen.failed++;
    if (!failed && took < SLOW_MS && !COUNTS.test(says)) return;
    this.flush();
    const which = this.open.size || run.several ? ` (${brief(run.text, 50)})` : '';
    this.line(`  ${failed ? '✖ Failed' : '→ Finished'} after ${duration(took / 1000)}${which}${says ? `: ${says}` : ''}`, failed ? 'red' : undefined);
    this.options.onActivity?.(`${failed ? 'A command failed' : 'Finished'}: ${brief(run.text, 80)}`);
  }

  read(path: string) { this.look([shownPath(path, this.options.cwd)], []); }
  search(pattern: string) { this.look([], [brief(pattern, 40)]); }
  change(...paths: string[]) { if (paths.length) this.changed(paths.map((path) => shownPath(path, this.options.cwd))); }
  other(text: string) { this.flush(); this.line(text); this.options.onActivity?.(text); }

  /** Closes the account of one session. */
  finish() {
    this.flush();
    const { read, commands, failed } = this.seen;
    const some = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
    const parts = [read.size && `read ${some(read.size, 'file')}`, commands && `ran ${some(commands, 'command')}${failed ? `, ${failed} of which failed` : ''}`].filter(Boolean) as string[];
    if (parts.length) this.line(`In all: ${parts.join(', ')}.`, 'dim');
  }
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** A tool call as Claude Code names it. */
export function claudeTool(activity: Activity, name: string, input: Record<string, unknown>, id?: string): void {
  const path = text(input.file_path) || text(input.notebook_path);
  if (name === 'Bash' && text(input.command)) activity.shell(text(input.command), id);
  else if (name === 'Read' && path) activity.read(path);
  else if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(name) && path) activity.change(path);
  else if ((name === 'Grep' || name === 'Glob') && text(input.pattern)) activity.search(text(input.pattern));
  else if (name === 'WebSearch' && text(input.query)) activity.other(`Searching the web for “${brief(text(input.query), 80)}”`);
  else if (name === 'WebFetch' && URL.canParse(text(input.url))) activity.other(`Reading ${new URL(text(input.url)).host}`);
  else activity.other(`Using ${name}${text(input.description) ? `: ${brief(text(input.description), 80)}` : ''}`);
}

/** A tool call as OpenCode names it; `files` are those it says it wrote. */
export function opencodeTool(activity: Activity, name: string, input: Record<string, unknown>, id?: string, files: string[] = []): void {
  const path = text(input.path);
  if (name === 'shell' && text(input.command)) activity.shell(text(input.command), id);
  else if (name === 'read' && path) activity.read(path);
  else if (['edit', 'write', 'patch'].includes(name) && (files.length || path)) activity.change(...files.length ? files : [path]);
  else claudeTool(activity, { grep: 'Grep', glob: 'Glob', websearch: 'WebSearch', webfetch: 'WebFetch' }[name] ?? name, input);
}

/** The text of a tool's result, which is a string or a list of blocks. */
export const resultText = (content: unknown): string => (Array.isArray(content) ? content.map((block) => text((block as { text?: unknown } | null)?.text)).join('\n') : text(content));
