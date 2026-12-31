/**
 * Set a project up. Safe to run without a person present: it asks nothing, only adds, and a second
 * run changes nothing. A file it did not write is never replaced.
 */
import { today as localToday } from '../tickets/store.ts';
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { opencode } from '../providers/opencode.ts';
import { findMarkdownFolder, markdownTickets, readMarkdownTicket } from './adopt.ts';
import { detect, type Detected, type DetectOptions } from './detect.ts';
import { appendManaged, findManaged } from './managed.ts';
import { CONFIG_FILE, DEFAULT_COMMANDS, settingsFrom, type Settings } from './settings.ts';
import { isObject, readJsonObject, readText, type Json } from './system.ts';
import { exampleTicket, guideBlock, releaseLog, ticketsReadme } from './templates.ts';

export const SCHEMA_URL = 'https://raw.githubusercontent.com/jd3vi1/factory/main/schema.json';
export const IGNORES = ['.cache/ticket-runs/', '.worktrees/'];
const PACKAGE_SOURCE = '@jd3vi1/factory';

export type InitOptions = DetectOptions & {
  /** Accepted so an unattended caller can say so; init never asks anything either way. */
  yes?: boolean;
  dryRun?: boolean;
  /** Import Markdown tickets: `true` looks in the usual folders, a string names the folder. */
  adopt?: boolean | string;
  prefix?: string;
  /** Keep a release log: `true` puts it at docs/LOG.md, a string names the file. */
  log?: boolean | string;
  /** The date new tickets carry, `YYYY-MM-DD`. Defaults to today. */
  today?: string;
};

export type InitReport = { created: string[]; changed: string[]; skipped: string[]; warnings: string[]; next: string[] };

/** 2 to 4 capitals from the folder name: word initials, else the first letters. */
export function ticketPrefix(folder: string): string {
  const words = folder.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z]+/).filter(Boolean);
  const letters = words.length > 1 ? words.map((word) => word[0]).join('') : (words[0] ?? '').slice(0, 3);
  return letters.length < 2 ? 'TKT' : letters.slice(0, 4).toUpperCase();
}

const slug = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'ticket';

function lstatExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

export function init(root: string, options: InitOptions = {}): InitReport {
  const dir = resolve(root);
  const detected = detect(dir, options);
  const report: InitReport = { created: [], changed: [], skipped: [], warnings: [...detected.warnings], next: [] };
  if (options.prefix !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(options.prefix)) {
    throw new Error(`The ticket prefix "${options.prefix}" may hold only letters, digits, "_" and "-".`);
  }

  const inside = (path: string) => {
    const from = relative(realpathSync(dir), path);
    return !from.startsWith('..') && !isAbsolute(from);
  };
  /** Write a file and record it. Refuses a path that leads outside the project, through a link or `..`. */
  const write = (path: string, contents: string): boolean => {
    const file = resolve(dir, path);
    let existing = file;
    while (!lstatExists(existing)) existing = dirname(existing);
    // A link whose target is missing has nowhere we can check, so it counts as outside.
    if (!existsSync(existing) || !inside(realpathSync(existing))) {
      report.warnings.push(`${path} leads outside this folder, so it was not written.`);
      return false;
    }
    const isNew = !existsSync(file);
    if (!options.dryRun) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, contents);
    }
    (isNew ? report.created : report.changed).push(path);
    return true;
  };
  const skip = (path: string, why: string) => report.skipped.push(`${path}: ${why}`);
  const read = (path: string) => readText(join(dir, path));

  const scripts = packageScripts(dir, detected, report);
  const configured = read(CONFIG_FILE) !== undefined;
  let settings: Settings;
  if (configured) {
    skip(CONFIG_FILE, 'already there');
    const existing = readJsonObject(join(dir, CONFIG_FILE));
    if (!existing) report.warnings.push(`${CONFIG_FILE} is not valid JSON. Fix it, then run \`factory doctor\`.`);
    settings = settingsFrom(existing);
    if (options.prefix && options.prefix !== settings.ticketPrefix) {
      report.warnings.push(`The ticket prefix stays "${settings.ticketPrefix}", from ${CONFIG_FILE}.`);
    }
    if (options.log) report.warnings.push(`--log changes nothing once ${CONFIG_FILE} exists: set "paths.log" in it.`);
  } else {
    const config = buildConfig(dir, detected, options, scripts.commands);
    settings = settingsFrom(config);
    write(CONFIG_FILE, `${JSON.stringify(config, null, 2)}\n`);
    const paths = isObject(config.paths) ? config.paths : {};
    if (typeof paths.log === 'string') {
      if (read(paths.log) === undefined) write(paths.log, releaseLog(currentVersion(dir, detected)));
      else report.warnings.push(`${paths.log} already exists. The runner needs "## Current state" and "## Log" headings in it.`);
    }
  }

  // Tickets: README, imported tickets, then the example when there are none.
  const readme = `${settings.tickets}/README.md`;
  const current = read(readme);
  if (current === undefined) write(readme, ticketsReadme(settings));
  else if (current.includes('<!-- factory:start')) skip(readme, 'already has the factory guide (`factory upgrade` refreshes it)');
  else {
    skip(readme, 'yours, left as it is');
    report.warnings.push(`${readme} is yours, so the ticket format was not added to it.`);
  }
  writeTickets(dir, detected, settings, options, report, write);

  // The agent guide, and the file Claude Code reads.
  const guide = read(settings.guide);
  try {
    if (guide !== undefined && findManaged(guide)) skip(settings.guide, 'already has the factory block (`factory upgrade` refreshes it)');
    else write(settings.guide, appendManaged(guide ?? '# Agent guide\n', guideBlock(settings)));
  } catch (error) {
    skip(settings.guide, 'left as it is');
    report.warnings.push(`${settings.guide}: ${(error as Error).message}`);
  }
  claudeGuide(dir, settings.guide, options, report);

  // Ignored folders.
  const ignore = read('.gitignore') ?? '';
  const missing = missingIgnores(ignore);
  if (missing.length) write('.gitignore', addIgnores(ignore, missing));
  else skip('.gitignore', 'already ignores the run folders');

  if (scripts.contents) write('package.json', scripts.contents);
  else if (detected.stacks.includes('node')) skip('package.json', 'no scripts to add');

  report.next = nextSteps(detected, settings);
  if (!configured && detected.versionSource !== 'none') report.next.push(`After merging finished tickets into ${detected.mainBranch}, release them: ${settings.commands.tickets} release`);
  return report;
}

function currentVersion(dir: string, detected: Detected): string {
  const source = detected.versionSource === 'none' ? undefined : readText(join(dir, detected.versionSource));
  if (!source) return '0.0.0';
  if (detected.versionSource === 'VERSION') return source.trim();
  return /(?:"version"\s*:|^\s*version\s*=)\s*["']([^"']+)["']/m.exec(source)?.[1] ?? '0.0.0';
}

/** Only what differs from the defaults, so a later default reaches projects that never chose. */
function buildConfig(dir: string, detected: Detected, options: InitOptions, commands: Json): Json {
  const paths: Json = {};
  if (options.log) {
    const log = typeof options.log === 'string' ? options.log : 'docs/LOG.md';
    paths.log = log;
    paths.logArchive = log.replace(/(\.md)?$/i, '-archive.md');
  }
  const git: Json = {};
  if (detected.mainBranch !== 'main') git.main = detected.mainBranch;
  if (detected.remote && detected.remote !== 'origin') git.remote = detected.remote;
  if (detected.github && detected.gh) git.mode = 'pr';

  const ports: Json = {};
  if (detected.ports.reserved.length) ports.reserved = detected.ports.reserved;
  if (Object.keys(detected.ports.probe).length) ports.probe = detected.ports.probe;

  const config: Json = {
    $schema: SCHEMA_URL,
    project: { ticketPrefix: options.prefix ?? ticketPrefix(basename(dir)) },
    ...(Object.keys(paths).length ? { paths } : {}),
    ...(Object.keys(git).length ? { git } : {}),
    ...(detected.versionSource !== 'none' ? { version: { source: detected.versionSource } } : {}),
    // init never writes merge mode, and unmerged branches would otherwise take the same version.
    ...(detected.versionSource !== 'none' ? { release: { when: 'after-merge' } } : {}),
    ...(detected.install ? { install: detected.install } : {}),
    gate: detected.gate,
    ...(detected.quickCheck.length ? { quickCheck: detected.quickCheck.map(({ name, run, maxSeconds }) => ({ name, run, ...maxSeconds && { maxSeconds } })) } : {}),
    ...(Object.keys(detected.verify).length ? { verify: { commands: detected.verify } } : {}),
    ...(Object.keys(ports).length ? { ports } : {}),
    // Claude Code first when several are installed, OpenCode last.
    ...(detected.agents.length ? { agents: { default: detected.agents[0] } } : {}),
    ...(Object.keys(commands).length ? { commands } : {}),
  };
  return config;
}

const SCRIPTS = [
  { key: 'tickets', name: 'tickets', body: 'factory' },
  { key: 'run', name: 'tickets:run', body: 'factory run' },
  { key: 'verify', name: 'verify:focused', body: 'factory verify' },
] as const;

/** The package.json to write (if anything is added) and the commands messages should name. */
function packageScripts(dir: string, detected: Detected, report: InitReport): { contents?: string; commands: Json } {
  const commands: Json = {};
  const source = readText(join(dir, 'package.json'));
  const pkg = readJsonObject(join(dir, 'package.json'));
  if (source === undefined || !pkg) return { commands };
  if (pkg.scripts !== undefined && !isObject(pkg.scripts)) {
    report.warnings.push('"scripts" in package.json is not an object, so no scripts were added.');
    return { commands };
  }
  const scripts: Json = { ...(pkg.scripts as Json | undefined) };
  const pm = detected.packageManager;
  let added = false;
  for (const { key, name, body } of SCRIPTS) {
    if (scripts[name] === undefined) {
      scripts[name] = body;
      added = true;
    } else if (scripts[name] !== body) {
      report.warnings.push(`package.json already has a "${name}" script, so it was kept. Use \`${DEFAULT_COMMANDS[key]}\` instead.`);
      continue;
    }
    // npm drops flags that are not behind `--`.
    commands[key] = pm === 'npm' ? `npm run ${name} --` : pm === 'bun' ? `bun run ${name}` : `${pm} ${name}`;
  }
  if (!added) return { commands };
  const indent = /^([ \t]+)"/m.exec(source)?.[1] ?? 2;
  let contents = JSON.stringify({ ...pkg, scripts }, null, indent);
  if (source.endsWith('\n')) contents += '\n';
  if (source.includes('\r\n')) contents = contents.replace(/\n/g, '\r\n');
  return { contents, commands };
}

function writeTickets(
  dir: string, detected: Detected, settings: Settings, options: InitOptions, report: InitReport,
  write: (path: string, contents: string) => boolean,
): void {
  const folder = settings.tickets;
  const prefix = settings.ticketPrefix;
  const today = options.today ?? localToday();
  const stem = new RegExp(`^${prefix}-(\\d+)-.+\\.json$`);
  let files: string[] = [];
  try {
    files = readdirSync(join(dir, folder)).filter((file) => stem.test(file));
  } catch {
    // No ticket folder yet.
  }
  const recommended = (why: string) => (detected.agents[0] === 'codex' ? { agent: 'codex', model: 'terra', effort: 'medium', why }
    : detected.agents[0] === 'opencode' ? { agent: 'opencode', model: opencode.defaultModel, why }
      : { agent: 'claude', model: 'sonnet', effort: 'medium', why });
  let highest = Math.max(0, ...files.map((file) => Number(stem.exec(file)![1])));
  let count = files.length;

  if (options.adopt) {
    const named = typeof options.adopt === 'string' ? options.adopt : undefined;
    const source = findMarkdownFolder(dir, named);
    if (!source) {
      report.warnings.push(`Nothing to import: no Markdown tickets in ${named ?? 'the usual folders'}. Name the folder to import.`);
    } else {
      const imported = files.map((file) => readText(join(dir, folder, file)) ?? '').join('\n');
      for (const name of markdownTickets(dir, source)) {
        const path = `${source}/${name}`;
        const marker = `Imported from ${path}`;
        if (imported.includes(JSON.stringify(marker))) {
          report.skipped.push(`${path}: already imported`);
          continue;
        }
        const { ticket, problems } = readMarkdownTicket(dir, path);
        const id = `${prefix}-${String(++highest).padStart(3, '0')}`;
        const open = ticket.status !== 'done' && ticket.status !== 'wontfix';
        const data = {
          id, title: ticket.title, type: ticket.type, status: ticket.status, priority: ticket.priority,
          epic: ticket.epic, created: ticket.created ?? today, what: ticket.what, criteria: ticket.criteria,
          ...(open ? { recommended: recommended('Imported: revise to fit the work.') } : {}),
          notes: [{ date: today, text: marker }],
        };
        if (write(`${folder}/${id}-${slug(ticket.title)}.json`, `${JSON.stringify(data, null, 2)}\n`)) count++;
        report.warnings.push(...problems.map((problem) => `${path} (${id}): ${problem}`));
      }
    }
  }

  if (count) {
    report.skipped.push(`${folder}: has tickets, no example added`);
    return;
  }
  const startHere = [settings.guide, ...['README.md', 'CONTRIBUTING.md'].filter((file) => existsSync(join(dir, file)))];
  const example = exampleTicket(prefix, today, recommended('A small writing task with a clear check.'), startHere);
  write(`${folder}/${prefix}-001-try-the-factory.json`, `${JSON.stringify(example, null, 2)}\n`);
}

/** Claude Code reads CLAUDE.md: link it to the guide when there is none. */
function claudeGuide(dir: string, guide: string, options: InitOptions, report: InitReport): void {
  if (guide === 'CLAUDE.md') return;
  const path = join(dir, 'CLAUDE.md');
  if (lstatExists(path)) {
    report.skipped.push('CLAUDE.md: already there');
    let same = false;
    try {
      same = realpathSync(path) === realpathSync(join(dir, guide));
    } catch {
      // A broken link, or a dry run before the guide exists.
    }
    if (!same && !(readText(path) ?? '').includes(guide)) {
      report.warnings.push(`CLAUDE.md does not mention ${guide}. Add a line saying \`@${guide}\` so Claude Code reads it.`);
    }
    return;
  }
  if (!options.dryRun) {
    try {
      symlinkSync(guide, path);
    } catch {
      writeFileSync(path, `@${guide}\n`, { flag: 'wx' });
    }
  }
  report.created.push('CLAUDE.md');
}

export function missingIgnores(contents: string): string[] {
  const normal = (line: string) => line.trim().replace(/^\//, '').replace(/\/\*{0,2}$/, '');
  const lines = new Set(contents.split(/\r?\n/).map(normal));
  return IGNORES.filter((entry) => !lines.has(normal(entry)));
}

export function addIgnores(contents: string, entries: string[]): string {
  const eol = contents.includes('\r\n') ? '\r\n' : '\n';
  const gap = contents === '' || contents.endsWith('\n') ? '' : eol;
  return contents + gap + entries.join(eol) + eol;
}

function nextSteps(detected: Detected, settings: Settings): string[] {
  const steps: string[] = [];
  const pm = detected.packageManager;
  if (detected.stacks.includes('node')) {
    const add = pm === 'npm' ? 'npm install --save-dev' : pm === 'yarn' ? 'yarn add --dev' : pm === 'bun' ? 'bun add --dev' : 'pnpm add --save-dev';
    steps.push(`${add} ${PACKAGE_SOURCE}`);
  } else steps.push(`npm install --global ${PACKAGE_SOURCE}`);
  const local = detected.stacks.includes('node') ? (pm === 'npm' ? 'npx factory' : pm === 'bun' ? 'bunx factory' : `${pm} factory`) : 'factory';
  steps.push(`${local} doctor --fix`, `Review ${CONFIG_FILE} and commit the new files`, `${settings.commands.run} --once`);
  return steps;
}
