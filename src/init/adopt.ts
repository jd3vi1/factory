/** Turn a folder of Markdown tickets into ticket JSON. The originals are left where they are. */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readText } from './system.ts';

export type AdoptedTicket = {
  title: string;
  type: 'feature' | 'bug' | 'chore';
  priority: 'P1' | 'P2' | 'P3';
  status: 'backlog' | 'ready' | 'in-progress' | 'done' | 'wontfix';
  epic: string;
  created?: string;
  what: string;
  criteria: { checked: boolean; text: string }[];
};

const STATUSES: Record<string, AdoptedTicket['status']> = {
  backlog: 'backlog', todo: 'backlog', open: 'backlog', new: 'backlog', ready: 'ready',
  'in-progress': 'in-progress', doing: 'in-progress', started: 'in-progress',
  done: 'done', closed: 'done', complete: 'done', completed: 'done', wontfix: 'wontfix', cancelled: 'wontfix', canceled: 'wontfix',
};
const TYPES: Record<string, AdoptedTicket['type']> = {
  feature: 'feature', enhancement: 'feature', bug: 'bug', fix: 'bug', chore: 'chore', task: 'chore', docs: 'chore',
};
const PRIORITIES: Record<string, AdoptedTicket['priority']> = {
  p1: 'P1', high: 'P1', urgent: 'P1', p2: 'P2', medium: 'P2', normal: 'P2', p3: 'P3', low: 'P3',
};

const CHECKBOX = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;
const SOURCE_FOLDERS = ['docs/tickets', 'tickets', '.tickets', 'docs/backlog', 'backlog'];
const NOT_TICKETS = /^(readme|board|index|template|contributing)\b/i;

export const markdownTickets = (root: string, folder: string): string[] => {
  try {
    return readdirSync(join(root, folder)).filter((file) => /\.md$/i.test(file) && !NOT_TICKETS.test(file)).sort();
  } catch {
    return [];
  }
};

/** The folder to import: the one named, else the first usual place holding Markdown files. */
export function findMarkdownFolder(root: string, named?: string): string | undefined {
  return (named ? [named.replace(/\/+$/, '')] : SOURCE_FOLDERS).find((folder) => markdownTickets(root, folder).length);
}

/** One Markdown file as a ticket, with a line for each thing that could not be carried over as it was. */
export function parseMarkdownTicket(name: string, source: string): { ticket: AdoptedTicket; problems: string[] } {
  const problems: string[] = [];
  let text = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const meta = new Map<string, string>();
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (front) {
    text = text.slice(front[0].length);
    for (const line of front[1]!.split('\n').filter((l) => l.trim())) {
      const pair = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
      const value = pair?.[2]!.trim().replace(/^["']|["']$/g, '');
      if (pair && value) meta.set(pair[1]!.toLowerCase(), value);
      else problems.push(`front matter line not read: ${line.trim()}`);
    }
  }

  let title = meta.get('title') ?? '';
  const criteria: AdoptedTicket['criteria'] = [];
  const body: string[] = [];
  let fenced = false;
  let continuing = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = !fenced && !title ? /^#\s+(.+?)\s*#*$/.exec(line) : null;
    const box = fenced ? null : CHECKBOX.exec(line);
    if (heading) title = heading[1]!;
    else if (box?.[2]!.trim()) {
      criteria.push({ checked: box[1] !== ' ', text: box[2]!.trim() });
      continuing = true;
      continue;
    } else if (continuing && /^\s{2,}\S/.test(line) && !/^\s*[-*+]\s/.test(line)) {
      criteria[criteria.length - 1]!.text += ` ${line.trim()}`;
      continue;
    } else body.push(line);
    continuing = false;
  }
  if (!title) {
    title = name.replace(/\.md$/i, '').replace(/^\d+[-_. ]*/, '').replace(/[-_]+/g, ' ').trim() || name;
    problems.push('no "# " heading: the title comes from the file name');
  }

  const mapped = <T>(key: string, table: Record<string, T>, fallback: T): T => {
    const value = meta.get(key);
    if (value === undefined) return fallback;
    const found = table[value.toLowerCase().replace(/[ _]+/g, '-')];
    if (found === undefined) problems.push(`${key} "${value}" is not a known value: used "${String(fallback)}"`);
    return found ?? fallback;
  };
  const created = meta.get('created') ?? meta.get('date');
  const dated = created && /^\d{4}-\d{2}-\d{2}/.exec(created)?.[0];
  if (created && !dated) problems.push(`date "${created}" is not YYYY-MM-DD: used today`);
  for (const key of meta.keys()) {
    if (!['title', 'status', 'type', 'priority', 'epic', 'created', 'date'].includes(key)) problems.push(`front matter "${key}" has no ticket field and was dropped`);
  }
  if (!criteria.length) problems.push('no checkboxes: add criteria before running it');

  return {
    ticket: {
      title,
      type: mapped('type', TYPES, 'chore'),
      priority: mapped('priority', PRIORITIES, 'P2'),
      status: mapped('status', STATUSES, 'backlog'),
      epic: meta.get('epic') ?? 'Imported',
      ...(dated ? { created: dated } : {}),
      what: body.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
      criteria,
    },
    problems,
  };
}

export const readMarkdownTicket = (root: string, path: string) =>
  parseMarkdownTicket(path.split('/').at(-1)!, readText(join(root, path)) ?? '');
