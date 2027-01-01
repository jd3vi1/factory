/**
 * The settings a person changes often, for `factory settings` and the board's screen: parts of factory.config.json. What would break the tickets or folders
 * there are is only named, to be changed in the file. A save writes the file as it was, apart from the fields changed,
 * and commits that file alone when nothing else of it is waiting.
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CONFIG_FILE } from '../config/defaults.ts';
import { parseConfig } from '../config/load.ts';
import type { Context } from '../context.ts';
import { NTFY_URL_ENV } from '../notify/send.ts';
import { noteMain } from '../release/moves.ts';
import { parseHandoff } from '../runner/handoff.ts';
import { Refused } from '../refused.ts';

type Type = 'switch' | 'number' | 'text' | 'choice' | 'list' | 'commands';
/**
 * `words`: a text field that holds one command. `named`: steps as `{name, run}` lines, in an array or, with `byName`,
 * an object. `brackets` are the other keys of a step, written after its name.
 */
type Field = {
  key: string; label: string; hint?: string; type: Type; unit?: string; options?: [string, string][]; ask?: string;
  words?: boolean; named?: { byName?: boolean; brackets?: string[] }; fallback?: unknown;
  /** `ask` only when the field is changed to this. */
  askWhen?: string;
};

const RUNS = 'These commands run on this computer, as you, from the next run on.';

const AGENTS: [string, string][] = [['claude', 'Claude'], ['codex', 'Codex'], ['agy', 'Antigravity'], ['opencode', 'OpenCode']];
const ROUTES: [string, string][] = [['direct', 'Its own CLI'], ['opencode', 'OpenCode']];
const route = (agent: string, name: string, ask: string): Field => ({ key: `agents.through.${agent}`, label: `${name} runs through`, type: 'choice', options: ROUTES, ask, askWhen: 'opencode' });

export const GROUPS: { title: string; fields: Field[] }[] = [
  { title: 'Project', fields: [
    { key: 'project.name', label: 'Project name', type: 'text', hint: 'Shown at the top. Empty: the folder\'s name.' },
    { key: 'plainWords', label: 'Everyday words for the simple view', type: 'switch', hint: 'Agents also say what a ticket is for, what to look at and what the choices are, for someone who does not program.' },
  ] },
  { title: 'Agents', fields: [
    { key: 'agents.default', label: 'Builds tickets', type: 'choice', options: AGENTS, hint: 'When a ticket names no agent of its own.' },
    route('claude', 'Claude', 'Claude Code must stay installed, and its settings and hooks are skipped. Anthropic\'s terms are unclear on using a plan this way; an API key avoids that but is paid per use.'),
    route('codex', 'Codex', 'Sign in to ChatGPT inside OpenCode first. Usage is still read by Codex. This has not yet been tried with a real account.'),
    route('agy', 'Antigravity', 'OpenCode needs a Google API key or an AI Ultra plan for this. With Ultra, Google may use your prompts and code to improve its products.'),
    { key: 'agents.opencode.live', label: 'Live view', type: 'switch', hint: 'Runs through OpenCode share one server, where they can be watched, steered and answered.' },
    { key: 'agents.opencode.url', label: 'Address of the live view', type: 'text', hint: 'Where a browser reaches it from another device, such as https://host.example. Empty: this computer only.' },
    { key: 'agents.opencode.questionMinutes', label: 'A question waits for', type: 'number', unit: 'minutes', hint: 'In a live run. Then the question goes on the ticket.' },
    { key: 'agents.limits.handoff', label: 'Hand over when usage runs out', type: 'list', options: AGENTS, hint: 'Agents that take over, in this order, one per line. Empty: none.' },
    { key: 'agents.limits.wait', label: 'Wait when usage runs out', type: 'switch', hint: 'Off: the run stops and says when to go on.' },
    { key: 'agents.limits.warnAt', label: 'Warn me at', type: 'number', unit: '% used' },
    { key: 'agents.limits.stopAt', label: 'Stop starting at', type: 'number', unit: '% used', hint: 'Above 100 never holds back.' },
    { key: 'agents.maxMinutes', label: 'Longest agent run', type: 'number', unit: 'minutes' },
    { key: 'agents.idleMinutes', label: 'Stop a silent agent after', type: 'number', unit: 'minutes' },
    { key: 'agents.claude.promptCacheTtl', label: 'Claude prompt cache', type: 'choice', options: [['', 'Left to Claude'], ['5m', '5 minutes'], ['1h', '1 hour']] },
    { key: 'agents.claude.autoCompactTokens', label: 'Claude compacts at', type: 'number', unit: 'tokens', hint: 'Empty: left to Claude. At least 100000.' },
  ] },
  { title: 'Runs and budget', fields: [
    { key: 'quickCheckRetries', label: 'Retries after a failed quick check', type: 'number', unit: '0 to 3' },
    { key: 'runner.keepAwake', label: 'Keep the computer awake during runs', type: 'switch' },
    { key: 'budget.perRun', label: 'Budget for one run', type: 'number', hint: 'Empty: no limit.' },
    { key: 'budget.perTicket', label: 'Budget for one ticket', type: 'number', hint: 'Empty: no limit.' },
    { key: 'budget.unit', label: 'Budget unit', type: 'choice', options: [['usd', 'US dollars'], ['credits', 'Credits']], fallback: 'usd' },
    { key: 'budget.assume', label: 'Assumed cost of an attempt', type: 'number', hint: 'Used while there is too little history.' },
  ] },
  { title: 'When a ticket is finished', fields: [
    { key: 'git.mode', label: 'Finished work', type: 'choice', options: [['local', 'Waits for you to merge'], ['merge', 'Merges into main by itself'], ['pr', 'Opens a pull request']], ask: 'This decides what happens to finished work: it waits for you, merges into main by itself, or becomes a pull request.' },
    { key: 'git.push', label: 'Push to the remote', type: 'switch', ask: 'With this on, merged work and tags are sent to the remote. With it off, they stay on this computer.' },
    { key: 'git.conflictRounds', label: 'Times an agent may settle a conflict with main', type: 'number', unit: '0 to 3', hint: '0: a conflict waits for you. Each time uses your agent’s allowance.' },
    { key: 'release.when', label: 'Release', type: 'choice', options: [['in-run', 'During the run'], ['after-merge', 'After the merge, when you ask']], ask: 'This decides when a new version is made: during each run, or only when you release after merging.' },
    { key: 'release.requireCriteria', label: 'Release only with every criterion ticked', type: 'switch' },
    { key: 'version.source', label: 'Version number is in', type: 'choice', options: ['none', 'package.json', 'pyproject.toml', 'Cargo.toml', 'VERSION'].map((one) => [one, one === 'none' ? 'Nowhere (no versions)' : one]) },
    { key: 'release.lockWaitMinutes', label: 'Wait for another release', type: 'number', unit: 'minutes' },
    { key: 'release.gateAfterTicketEdits', label: 'Check again when only tickets changed on main', type: 'switch', hint: 'For checks that read the ticket files.' },
    { key: 'plan.approval', label: 'Ask me to approve the plan first', type: 'switch' },
    { key: 'review.enabled', label: 'Another agent reviews first', type: 'switch' },
    { key: 'review.agent', label: 'Reviewer', type: 'text', hint: 'agent/model/effort, such as claude/opus. Empty: claude/opus.' },
    { key: 'review.maxRounds', label: 'Times a review sends work back', type: 'number', unit: '0 to 3' },
  ] },
  { title: 'Checks', fields: [
    { key: 'gate', label: 'Checks before a release', type: 'commands', named: { brackets: ['report', 'reportFile', 'rerunTimeouts'] }, ask: RUNS, hint: 'One per line as "name: command words". A run needs at least one. Other keys go after the name: "test [report=junit reportFile=out.xml rerunTimeouts]: npm test".' },
    { key: 'quickCheck', label: 'Quick checks', type: 'commands', named: { brackets: ['maxSeconds'] }, ask: RUNS, hint: 'Run before the checks above. One per line as "name: command words"; {changed} is the files the ticket changed. With a time limit: "tests [maxSeconds=60]: npx vitest related --run --passWithNoTests {changed}".' },
    { key: 'afterRelease', label: 'Checks after a release', type: 'commands', named: {}, ask: RUNS, hint: 'Slow checks on main. One per line as "name: command words".' },
    { key: 'merge.before', label: 'Steps before a merge', type: 'commands', named: {}, ask: RUNS, hint: 'On the branch; what they change is merged with it. One per line as "name: command words".' },
    { key: 'merge.after', label: 'Steps after a merge', type: 'commands', named: {}, ask: RUNS, hint: 'On the merged main. One per line as "name: command words".' },
    { key: 'verify.commands', label: 'Single checks', type: 'commands', named: { byName: true }, ask: RUNS, hint: 'One per line as "name: command words". A failure pattern stays with its name.' },
    { key: 'install', label: 'Install command', type: 'text', words: true, ask: RUNS, hint: 'Run in a new worktree. Empty: none.' },
  ] },
  { title: 'Notices', fields: [
    { key: 'notify.on', label: 'Notices to send', type: 'list', options: [['limit', 'Out of usage'], ['question', 'A question'], ['review', 'Ready to review'], ['checks', 'Checks failed'], ['stopped', 'Run stopped'], ['waiting', 'Run waits for usage'], ['created', 'Ticket created'], ['started', 'Ticket started'], ['finished', 'Ticket finished'], ['moved', 'Ticket moved']], hint: 'One per line. Empty: limit only.' },
    { key: 'notify.run', label: 'Notice command', type: 'text', words: true, ask: RUNS, hint: 'Run for each notice. Empty: none.' },
  ] },
  { title: 'Designs', fields: [
    { key: 'designs.folder', label: 'Designs folder', type: 'text', hint: 'Set both, or neither.' },
    { key: 'designs.command', label: 'Command that exports a design', type: 'text' },
    { key: 'designs.check', label: 'Checks on a design ticket', type: 'commands', named: {}, ask: RUNS, hint: 'Instead of the gate, such as drawing the pictures. One per line as "name: command words"; {name} is the design.' },
    { key: 'designs.agent', label: 'Who draws', type: 'text', hint: 'As agent/model/effort. Empty: whoever the ticket recommends.' },
  ] },
];

const FIXED = [
  ['project.ticketPrefix, ticketDigits', 'Ticket ids'],
  ['paths', 'Where tickets, the guide and logs live'],
  ['tickets', 'Statuses, types and priorities'],
  ['git.main, remote, tag', 'Branch, remote and tag names'],
  ['commands', 'What messages tell people to type'],
  ['ports', 'Ports'],
  ['protected', 'Files a run may not release by itself'],
  ['agents.models, claudeTools, codexClientName', 'Model names and agent tools'],
  ['agents.opencode.port, maxRetryWaitMinutes', 'The live server\'s port, and how long OpenCode may wait to retry'],
  ['verify.logPrefix, summaryPattern', 'How single checks are logged'],
  ['prompt.rules', 'What every prompt opens with'],
  ['log', 'The release log'],
].map(([key, label]) => ({ key, label }));

type Json = Record<string, unknown>;
type Step = Json & { name?: string; run: string[] };

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const at = (data: unknown, key: string): unknown => key.split('.').reduce<unknown>((value, part) => (isObject(value) ? value[part] : undefined), data);

/** `a "b c" 'd'`: quotes keep spaces. In double quotes, `\"` and `\\` stand for themselves. */
export function splitWords(line: string): string[] {
  const words: string[] = [];
  const next = /\s*(?:((?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'])+)|(\S))/y;
  const source = line.trim();
  while (next.lastIndex < source.length) {
    const [, word, stray] = next.exec(source)!;
    if (stray) throw new Error('A quote is not closed.');
    words.push(word!.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'/g, (_all, double: string | undefined, single: string | undefined) => single ?? double!.replace(/\\(["\\])/g, '$1')));
  }
  return words;
}

export const joinWords = (words: readonly string[]) => words.map((word) => (/^[^\s"']+$/.test(word) ? word
  : word.includes("'") ? `"${word.replace(/["\\]/g, '\\$&')}"` : `'${word}'`)).join(' ');

/** The steps of a field as they stand in the file. */
function steps(field: Field, value: unknown): Step[] {
  if (value === undefined) return [];
  return field.named!.byName ? Object.entries(value as Record<string, Step>).map(([name, step]) => ({ name, ...step })) : value as Step[];
}

function shown(field: Field, value: unknown): unknown {
  if (field.words) return value === undefined || value === null ? '' : joinWords(value as string[]);
  if (!field.named) return value ?? null;
  return steps(field, value).map((step) => {
    const extra = (field.named!.brackets ?? []).flatMap((key) => (step[key] === undefined || step[key] === false ? [] : [step[key] === true ? key : `${key}=${step[key] as string}`]));
    return `${step.name}${extra.length ? ` [${extra.join(' ')}]` : ''}: ${joinWords(step.run)}`;
  }).join('\n');
}

/** The lines of a commands field as the file holds them. A step keeps the keys the line does not speak of. */
function written(field: Field, text: string, before: unknown): unknown {
  const old = steps(field, before);
  const names = new Set<string>();
  const found = text.split('\n').flatMap((line, index): Step[] => {
    if (!line.trim()) return [];
    const bad = (why: string) => new Refused(`${field.label}, line ${index + 1}: ${why}`, 400);
    const parts = /^\s*([A-Za-z0-9][A-Za-z0-9_-]*)\s*(?:\[([^\]]*)\])?\s*:(.*)$/.exec(line);
    if (!parts) throw bad('write it as "name: command words", such as "test: npm test".');
    const [, name = '', extra, rest = ''] = parts;
    if (names.has(name)) throw bad(`the name "${name}" is used twice.`);
    names.add(name);
    let run: string[];
    try {
      run = splitWords(rest);
    } catch (error) {
      throw bad((error as Error).message);
    }
    if (!run.length) throw bad('there is no command after the name.');
    const step: Step = { ...old.find((one) => one.name === name), name, run };
    const { brackets } = field.named!;
    if (brackets) {
      for (const key of brackets) delete step[key];
      for (const word of extra?.split(/[\s,]+/).filter(Boolean) ?? []) {
        const [key = '', ...value] = word.split('=');
        if (!brackets.includes(key)) throw bad(`"${key}" is not one of ${brackets.join(', ')}.`);
        const given = value.join('=');
        step[key] = !value.length || (key === 'maxSeconds' && /^\d+$/.test(given) ? Number(given) : given);
      }
      // In the order the file had them, so that an unchanged step stays as it was.
      const order = Object.keys(old.find((one) => one.name === name) ?? {});
      return [Object.fromEntries(Object.entries(step).sort(([a], [b]) => (order.indexOf(a) >>> 0) - (order.indexOf(b) >>> 0))) as Step];
    }
    if (extra !== undefined) throw bad('these steps take no keys in brackets.');
    return [step];
  });
  if (!found.length) return undefined;
  return field.named!.byName ? Object.fromEntries(found.map(({ name, ...step }) => [name!, step])) : found;
}

/** Sets or, with `undefined`, removes a value by its dotted key, and the objects that leaves empty. */
function put(data: Json, key: string, value: unknown): void {
  const [part = '', ...rest] = key.split('.');
  if (!rest.length) {
    if (value === undefined) delete data[part];
    else data[part] = value;
    return;
  }
  if (!isObject(data[part])) {
    if (value === undefined) return;
    data[part] = {};
  }
  const inner = data[part] as Json;
  const had = Object.keys(inner).length;
  put(inner, rest.join('.'), value);
  if (value === undefined && had && !Object.keys(inner).length) delete data[part];
}

function source(ctx: Context): { file: string; text: string; data: Json; version: string } {
  const file = join(ctx.root, CONFIG_FILE);
  const text = readFileSync(file, 'utf8');
  let data: Json;
  try {
    data = JSON.parse(text) as Json;
  } catch (error) {
    throw new Refused(`${CONFIG_FILE} is not valid JSON. Fix it, then check with: ${ctx.commands.tickets} doctor\n${(error as Error).message}`);
  }
  return { file, text, data, version: createHash('sha256').update(text).digest('hex').slice(0, 16) };
}

export function settings(ctx: Context) {
  const { data, version } = source(ctx);
  const defaults = parseConfig({ project: { ticketPrefix: 'T' } });
  return {
    file: CONFIG_FILE,
    version,
    main: ctx.config.git.main,
    ntfy: Boolean(ctx.env[NTFY_URL_ENV]),
    fixed: FIXED,
    groups: GROUPS.map(({ title, fields }) => ({
      title,
      fields: fields.map((field) => {
        const { key, label, hint, type, unit, options, ask, askWhen, fallback } = field;
        const about = { key, label, hint, type, unit, options, ask, askWhen };
        const own = at(data, field.key);
        return { ...about, value: shown(field, own ?? at(defaults, field.key) ?? fallback), isDefault: own === undefined };
      }),
    })),
  };
}

const sameType = (field: Field, value: unknown): boolean =>
  field.type === 'switch' ? typeof value === 'boolean'
    : field.type === 'number' ? typeof value === 'number'
      : field.type === 'list' ? Array.isArray(value) && value.every((one) => typeof one === 'string')
        : typeof value === 'string';

/** What the file is to hold for one change; `undefined` removes the key. */
function changed(field: Field, value: unknown, before: unknown): unknown {
  if (value === null || value === '') return undefined;
  if (!sameType(field, value)) throw new Refused(`${field.label}: that is not a value it takes.`, 400);
  if (field.named) return written(field, value as string, before);
  if (!field.words) return value;
  try {
    const words = splitWords(value as string);
    return words.length ? words : undefined;
  } catch (error) {
    throw new Refused(`${field.label}: ${(error as Error).message}`, 400);
  }
}

/** Why the saved file should not be committed by itself, or null. Asked before it is written. */
function keptBack(ctx: Context): string | null {
  const { main } = ctx.config.git;
  try {
    if (ctx.git('branch', '--show-current') !== main) return `${main} is not checked out here`;
    const busy = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG'];
    if (busy.some((name) => existsSync(resolve(ctx.root, ctx.git('rev-parse', '--git-path', name))))) return 'a Git operation is in progress';
    if (!ctx.git('ls-files', '--', CONFIG_FILE)) return `${CONFIG_FILE} has never been committed`;
    if (ctx.git('status', '--porcelain', '--', CONFIG_FILE)) return `${CONFIG_FILE} already had changes that were not committed`;
    return null;
  } catch {
    return 'Git could not say how the checkout stands';
  }
}

/** Over the old file in one step, so that nobody reads half of it. */
function replace(file: string, text: string): void {
  const real = realpathSync(file);
  const temp = `${real}.${process.pid}.tmp`;
  const mode = statSync(real).mode & 0o777;
  try {
    writeFileSync(temp, text, { mode });
    chmodSync(temp, mode);
    renameSync(temp, real);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function saveSettings(ctx: Context, { version, changes }: { version: string; changes: Record<string, unknown> }): { message: string; committed?: boolean } {
  const now = source(ctx);
  if (version !== now.version) throw new Refused('The settings changed meanwhile. Look at them again, then make your changes again.', 409);
  const fields = GROUPS.flatMap((group) => group.fields);
  const data = structuredClone(now.data);
  const labels: string[] = [];
  for (const [key, value] of Object.entries(changes)) {
    const field = fields.find((one) => one.key === key);
    if (!field) throw new Refused(`${key} cannot be changed here. Change it in ${CONFIG_FILE}.`, 400);
    const before = JSON.stringify(data);
    put(data, key, changed(field, value, at(now.data, key)));
    if (JSON.stringify(data) !== before) labels.push(field.label);
  }
  if (!labels.length) return { message: 'Nothing changed.' };
  try {
    const config = parseConfig(data);
    if (config.review.agent) parseHandoff(ctx.providers, config.review.agent);
  } catch (error) {
    throw new Refused(`Not saved. ${(error as Error).message}`, 400);
  }
  const why = keptBack(ctx);
  const indent = /\n([ \t]+)"/.exec(now.text)?.[1] ?? 2;
  const newline = now.text.includes('\r\n') ? '\r\n' : '\n';
  replace(now.file, `${JSON.stringify(data, null, indent)}${now.text.endsWith('\n') ? '\n' : ''}`.replaceAll('\n', newline));
  const subject = `Settings: ${labels.join(', ')}`;
  const commit = `git commit --only -m "${subject}" -- ${CONFIG_FILE}`;
  const { main } = ctx.config.git;
  let problem = why;
  if (!problem) {
    try {
      ctx.git('commit', '--quiet', '--only', '-m', subject, '--', CONFIG_FILE);
      // A run in progress goes on when main was moved by factory itself.
      noteMain(ctx);
    } catch (error) {
      problem = `Git refused the commit (${String((error as { stderr?: unknown }).stderr ?? (error as Error).message).trim().split('\n')[0]})`;
    }
  }
  if (!problem) return { message: `Saved and committed: ${labels.join(', ')}.`, committed: true };
  const add = problem.endsWith('never been committed') ? `git add ${CONFIG_FILE} && ` : '';
  return { message: `Saved, but not committed: ${problem}. Runs from the board and side by side need ${CONFIG_FILE} committed on ${main}. On ${main}, run: ${add}${commit}`, committed: false };
}
