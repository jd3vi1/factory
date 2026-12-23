/**
 * What a shell command does, in a few words, for a person following a run: which files it reads or writes, what it
 * searches for, what it runs. A reading for display only: an unusual command is shown as it is, never guessed at.
 */
import { homedir } from 'node:os';
import { relative } from 'node:path';

type Command = { words: string[]; writes: string[]; body?: string };
export type ShellActs = { reads: string[]; searches: string[]; changes: string[]; runs: string[] };

/** Where the bracket opened at or after `from` closes. */
function closing(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === "'") { const end = text.indexOf("'", i + 1); if (end > 0) i = end; }
    else if (text[i] === '"') { for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++; else if (text.startsWith('$(', i)) i = closing(text, i); }
    else if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return text.length;
}

/** Splits into pipelines of commands. Quotes, `$(…)`, here-documents, redirections and comments are understood. */
export function parseShell(text: string): Command[][] {
  const pipelines: Command[][] = [];
  let pipeline: Command[] = [];
  let command: Command = { words: [], writes: [] };
  let word: string | undefined;
  let redirect: 'write' | 'skip' | undefined;
  const bodies: { end: string; tabs: boolean; of: Command }[] = [];
  const endWord = () => {
    if (word === undefined) return;
    if (redirect === 'write') command.writes.push(word);
    else if (!redirect) command.words.push(word);
    word = redirect = undefined;
  };
  const endCommand = () => {
    endWord();
    redirect = undefined;
    if (command.words.length || command.writes.length) pipeline.push(command);
    command = { words: [], writes: [] };
  };
  const endPipeline = () => { endCommand(); if (pipeline.length) pipelines.push(pipeline); pipeline = []; };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    const rest = text.slice(i, i + 80);
    if (char === '\\') { if (text[i + 1] !== '\n') word = (word ?? '') + (text[i + 1] ?? ''); i++; }
    else if (char === "'") { const end = text.indexOf("'", i + 1); word = (word ?? '') + text.slice(i + 1, end < 0 ? undefined : end); i = end < 0 ? text.length : end; }
    else if (char === '"') {
      word ??= '';
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\' && /["\\$`]/.test(text[i + 1] ?? '')) i++;
        else if (text.startsWith('$(', i)) { const end = closing(text, i); word += text.slice(i, end); i = end; }
        word += text[i] ?? '';
      }
    } else if (rest.startsWith('$(') || rest.startsWith('<(')) {
      const end = closing(text, i);
      word = (word ?? '') + text.slice(i, end + 1);
      i = end;
    } else if (/^<<-?\s*['"]?\w+/.test(rest) && !rest.startsWith('<<<')) {
      const [all, dash, end] = /^<<(-?)\s*['"]?(\w+)['"]?/.exec(rest)!;
      endWord();
      bodies.push({ end: end!, tabs: dash === '-', of: command });
      i += all.length - 1;
    } else if (/^(\d|&)?>/.test(rest) && (word === undefined || char === '>')) {
      const [all, , copy] = /^(\d|&)?>>?\|?\s*(&\d?-?)?/.exec(rest)!;
      endWord();
      // Only what the command says goes into a file it writes; errors kept elsewhere are not a change.
      if (!copy) redirect = char === '2' ? 'skip' : 'write';
      i += all.length - 1;
    } else if (char === '<') { endWord(); redirect = 'skip'; }
    else if (char === '#' && word === undefined) { while (i + 1 < text.length && text[i + 1] !== '\n') i++; }
    else if (char === '\n' && bodies.length) {
      for (const { end, tabs, of } of bodies.splice(0)) {
        const lines: string[] = [];
        while (i < text.length) {
          const next = text.indexOf('\n', i + 1);
          const line = text.slice(i + 1, next < 0 ? undefined : next);
          i = next < 0 ? text.length : next;
          if ((tabs ? line.replace(/^\t+/, '') : line) === end) break;
          lines.push(line);
        }
        of.body = lines.join('\n');
      }
      endPipeline();
    } else if (/[;\n()]/.test(char)) endPipeline();
    else if (rest.startsWith('&&') || rest.startsWith('||')) { endPipeline(); i++; }
    else if (char === '&') endPipeline();
    else if (char === '|') endCommand();
    else if (/\s/.test(char)) endWord();
    else word = (word ?? '') + char;
  }
  endPipeline();
  return pipelines;
}

const READ = new Set(['cat', 'head', 'tail', 'sed', 'awk', 'nl', 'jq', 'less', 'wc', 'diff', 'cmp', 'stat', 'file', 'xxd', 'strings', 'cut', 'sort', 'uniq', 'tr', 'column', 'tac', 'md5', 'shasum', 'yq', 'xmllint']);
const LIST = new Set(['ls', 'find', 'tree', 'fd', 'du']);
const SEARCH = new Set(['grep', 'rg', 'egrep', 'fgrep', 'ag', 'ack']);
const QUIET = new Set(['echo', 'printf', 'cd', 'pwd', 'true', 'false', 'test', '[', '[[', ':', 'set', 'setopt', 'unsetopt', 'shopt', 'export', 'unset', 'local', 'read', 'sleep', 'wait', 'which', 'type', 'date', 'break', 'continue', 'exit', 'return', 'for', 'case', 'esac', 'in', 'done', 'fi', 'seq', 'basename', 'dirname', 'realpath', 'pushd', 'popd', 'trap', 'source', '.', 'env', 'uname', 'whoami', 'mkdir', '}']);
const LOOKING_GIT = new Set(['status', 'diff', 'log', 'show', 'grep', 'ls-files', 'ls-tree', 'blame', 'branch', 'rev-parse', 'rev-list', 'describe', 'cat-file', 'merge-base', 'remote', 'config', 'shortlog', 'for-each-ref']);
const PREFIX = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time', '{', 'nohup', 'exec', 'command', 'builtin', 'sudo']);
const SCRIPT = /^(?:python[\d.]*|node|ruby|perl|deno|bun|php)$/;

const isPath = (word: string) => !word.startsWith('-') && word.length < 200 && !/[\s{}()$^|;=*]/.test(word) && (/\/[^/]/.test(word) || /^[\w.-]+\.[A-Za-z]\w{0,9}$/.test(word)) && !/^\/dev\//.test(word) && !/^\d+(\.\d+)*$/.test(word);
const isScratch = (path: string) => /^(?:\/private)?\/(?:tmp|var\/folders|dev)\//.test(path) || /^&?\d?$|^-$|^\$/.test(path);

/** A path as a reader of this project knows it. */
export function shownPath(path: string, cwd: string): string {
  const inside = path.startsWith('/') ? relative(cwd, path) : path.replace(/^\.\//, '');
  if (!inside) return '.';
  if (!inside.startsWith('..')) return inside;
  const home = homedir();
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

const SECRET = /((?:[\w-]*(?:token|secret|password|passwd|api[_-]?key|authorization)[\w-]*)["']?\s*[=:]\s*["']?(?:bearer\s+|basic\s+)?)[^\s"'&]+|\b(bearer\s+)[\w.~+/=-]{8,}|(:\/\/[^\s/:@]+:)[^\s/@]+(?=@)|\b(?:gh[pousr]_|github_pat_|sk-|xox[abp]-|npm_|AKIA)[\w-]{8,}/gi;
/** The output is kept in a file and shown on the board: what looks like a secret is left out. */
export const withoutSecrets = (text: string) => text.replace(SECRET, (_all, ...groups: (string | undefined)[]) => `${groups[0] ?? groups[1] ?? groups[2] ?? ''}…`);

/** One line, cut to `limit`, without colors or secrets. */
export function brief(text: string, limit = 120): string {
  const line = withoutSecrets(text.replace(/\s+/g, ' ').trim());
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}

function unwrap(text: string): string {
  // Codex runs everything through a login shell.
  const [first] = /^\s*(?:\S*\/)?(?:ba|z|da)?sh\s+-l?i?c\s+/.exec(text) ?? [];
  if (!first) return text;
  const inner = parseShell(text)[0]?.[0]?.words;
  return inner?.[2] ?? text;
}

export function readShell(source: string, cwd: string): ShellActs {
  const acts: ShellActs = { reads: [], searches: [], changes: [], runs: [] };
  const add = (list: string[], ...items: string[]) => { for (const item of items) if (item && !list.includes(item)) list.push(item); };
  const paths = (words: string[]) => words.filter(isPath).map((word) => shownPath(word, cwd));
  for (const pipeline of parseShell(unwrap(source))) for (const [index, { words: all, writes, body }] of pipeline.entries()) {
    let words = [...all];
    for (;;) {
      if (words.length && (PREFIX.has(words[0]!) || /^\w+=/.test(words[0]!))) words = words.slice(1);
      else if (/^g?timeout$/.test(words[0] ?? '')) words = words.slice(words[1]?.startsWith('-') ? 3 : 2);
      else break;
    }
    const name = words[0]?.split('/').at(-1) ?? '';
    const args = words.slice(1);
    const written = writes.filter((path) => !isScratch(path)).map((path) => shownPath(path, cwd));
    if (name === 'tee') written.push(...args.filter((path) => !path.startsWith('-') && !isScratch(path)).map((path) => shownPath(path, cwd)));
    const inPlace = (name === 'sed' || name === 'perl') && args.some((arg) => /^-[a-z]*i/.test(arg));
    if (inPlace) written.push(...paths(args.slice(1)));
    const looksOnly = READ.has(name) || LIST.has(name) && !args.some((arg) => /^-(exec|delete|ok)/.test(arg)) || SEARCH.has(name)
      || name === 'git' && LOOKING_GIT.has(args.find((arg) => !arg.startsWith('-')) ?? '');
    if (written.length) add(acts.changes, ...written);
    if (inPlace || name === 'tee' || !/^[\w.@+~-]+$/.test(name) || QUIET.has(name) || (written.length && looksOnly)) continue;
    // After a pipe, these only filter.
    if (index > 0 && looksOnly) continue;
    if (SEARCH.has(name)) {
      const given = args.findIndex((arg) => arg === '-e' || arg === '--regexp');
      const pattern = given >= 0 ? args[given + 1] : args.find((arg) => !arg.startsWith('-'));
      // Several alternatives: the first says enough. A regular expression says nothing to most readers.
      const plain = pattern?.split(/\\?\|/)[0]!.trim() ?? '';
      if (/^[\w .:/@#'-]{3,40}$/.test(plain)) add(acts.searches, withoutSecrets(plain));
      else add(acts.reads, ...paths(args));
    } else if (LIST.has(name)) add(acts.reads, ...paths(args.map((arg) => arg.replace(/\/$/, '/.'))).map((path) => path.replace(/\/\.$/, '/')));
    else if (name === 'git' && looksOnly) add(acts.reads, `git ${args.find((arg) => !arg.startsWith('-'))}`);
    else if (looksOnly) add(acts.reads, ...paths(args));
    else if (name === 'xargs' && args.some((arg) => READ.has(arg) || SEARCH.has(arg) || LIST.has(arg)) && !args.some((arg) => /^-i/.test(arg))) continue;
    else if (SCRIPT.test(name) && (body !== undefined || args.some((arg) => /^-(c|e|p)$|^--eval|^--input-type/.test(arg)))) {
      const code = body ?? args.join(' ');
      const named = [...new Set([...code.matchAll(/['"`]([\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z]\w{0,5})['"`]/g)].map((match) => match[1]!))];
      const shown = named.filter((path) => path.includes('/'));
      add(acts.runs, `a ${name.replace(/[\d.]+$/, '')} script${shown.length ? ` on ${listed(shown.map(short), 3)}` : ''}`);
    } else add(acts.runs, brief(words.map((word) => (/^$|\s/.test(word) ? `"${word}"` : word.startsWith(`${cwd}/`) ? word.slice(cwd.length + 1) : word)).join(' '), 110));
  }
  return acts;
}

/** The end of a path is what tells it apart. */
export const short = (path: string) => path.split('/').slice(-2).map((part) => (part.length > 40 ? `${part.slice(0, 12)}…` : part)).join('/');

/** `a, b, c and 4 more` */
export function listed(items: readonly string[], limit: number): string {
  if (items.length <= limit) return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
  return `${items.slice(0, limit).join(', ')} and ${items.length - limit} more`;
}
