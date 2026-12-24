/** Reading and writing the JSON ticket files. */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import type { AgentAttempt } from '../usage/usage.ts';
import { highestTicketNumber, seeRemoteTickets } from './ids.ts';
import { ticketSchema, vocabulary, type Recommended, type Status, type Ticket, type TicketData } from './schema.ts';

export type { Ticket, Status, Recommended } from './schema.ts';

export const ticketsDir = (ctx: Context) => join(ctx.root, ctx.config.paths.tickets);
export const ticketPath = (ctx: Context, ticket: Ticket) => `${ctx.config.paths.tickets}/${ticket.file}`;
/** The date where the person is, not in UTC. */
export function today(now = new Date()): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

function validateTicket(ctx: Context, file: string, data: unknown): TicketData {
  const result = ticketSchema(ctx).safeParse(data);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(': '));
    throw new Error(file + ': ' + fields.join('; '));
  }
  if (!vocabulary(ctx.config).filePattern.test(file) || !file.startsWith(result.data.id + '-')) {
    throw new Error(file + ': the file name must start with ' + result.data.id + '- and end in .json');
  }
  return result.data;
}

function parseTicketData(ctx: Context, file: string, source: string): TicketData {
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (error) {
    throw new Error(file + ': invalid JSON', { cause: error });
  }
  return validateTicket(ctx, file, data);
}

export function parseTicket(ctx: Context, file: string, source: string): Ticket {
  return { ...parseTicketData(ctx, file, source), file };
}

const readFileTicket = (ctx: Context, file: string): Ticket => parseTicket(ctx, file, readFileSync(join(ticketsDir(ctx), file), 'utf8'));

export function ticketFiles(ctx: Context): string[] {
  const dir = ticketsDir(ctx);
  const { filePattern } = vocabulary(ctx.config);
  return existsSync(dir) ? readdirSync(dir).filter((file) => filePattern.test(file)) : [];
}

export const ticketNumber = (ctx: Context, id: string): number => Number(id.slice(vocabulary(ctx.config).prefix.length));

/** Every ticket, by priority and then number. */
export function loadTickets(ctx: Context): Ticket[] {
  const { priorities } = vocabulary(ctx.config);
  return ticketFiles(ctx)
    .map((file) => readFileTicket(ctx, file))
    .sort((a, b) => priorities.indexOf(a.priority) - priorities.indexOf(b.priority) || ticketNumber(ctx, a.id) - ticketNumber(ctx, b.id));
}

/** The files with this id: more than one when two people took the same number. */
export const ticketFilesOf = (ctx: Context, id: string): string[] => ticketFiles(ctx).filter((name) => name.startsWith(id + '-'));

/** Read one ticket by ID without loading the rest of the board. */
export function readTicket(ctx: Context, id: string | undefined): Ticket {
  const words = vocabulary(ctx.config);
  const match = words.lookupPattern.exec(id ?? '');
  const normalized = match && words.prefix + match[1]!.padStart(words.digits, '0');
  const [file, other] = normalized ? ticketFilesOf(ctx, normalized) : [];
  // Never a guess: an agent would build the wrong one.
  if (other) throw new Error(`Two tickets are ${normalized}: ${file} and ${other}. Give the newer one a free number, in its file's name and its "id", then try again.`);
  if (!file) throw new Error(`No ticket ${id}. List them with ${ctx.commands.tickets} list.`);
  return readFileTicket(ctx, file);
}

export function slug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
}

/** `fields` go into the first write, for what must never be on disk without them (an imported ticket's `draft`). */
export function createTicket(ctx: Context, type: string, priority: string, epic: string, title: string, fields: Partial<TicketData> = {}): Ticket {
  const words = vocabulary(ctx.config);
  seeRemoteTickets(ctx);
  const next = highestTicketNumber(ctx) + 1;
  const id = words.prefix + String(next).padStart(words.digits, '0');
  const file = id + '-' + (slug(title) || 'ticket') + '.json';
  const data = validateTicket(ctx, file, {
    id, title, type, status: words.status.backlog, priority, epic, created: today(),
    what: '', startHere: [], criteria: [], verify: [], ...fields,
  });
  mkdirSync(ticketsDir(ctx), { recursive: true });
  writeFileSync(join(ticketsDir(ctx), file), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  return { ...data, file };
}

export function updateTicket(ctx: Context, file: string, update: (data: TicketData) => Partial<TicketData>): Ticket {
  const dir = ticketsDir(ctx);
  const path = join(dir, file);
  const current = parseTicketData(ctx, file, readFileSync(path, 'utf8'));
  const data = validateTicket(ctx, file, { ...current, ...update(current) });
  const scratch = join(dir, '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(scratch, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
    renameSync(scratch, path);
  } finally {
    rmSync(scratch, { force: true });
  }
  return { ...data, file };
}

/** Give a ticket another id, which its file's name starts with. */
export function changeId(ctx: Context, from: string, id: string, to: string): void {
  const dir = ticketsDir(ctx);
  const data = validateTicket(ctx, to, { ...parseTicketData(ctx, from, readFileSync(join(dir, from), 'utf8')), id });
  writeFileSync(join(dir, to), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  rmSync(join(dir, from));
}

export function moveTicket(ctx: Context, ticket: Ticket, status: Status, version?: string): Ticket {
  // Finished without a version while releases happen after the merge: `release` picks it up.
  const pending = ctx.config.release.when === 'after-merge' && status === vocabulary(ctx.config).status.done && !version;
  return updateTicket(ctx, ticket.file, (current) => ({ status, version: version ?? current.version, unreleased: pending || undefined }));
}

export function recommend(ctx: Context, ticket: Ticket, recommended: Recommended): Ticket {
  return updateTicket(ctx, ticket.file, () => ({ recommended }));
}

export function addNote(ctx: Context, ticket: Ticket, note: string): void {
  updateTicket(ctx, ticket.file, (current) => ({
    notes: [...(current.notes ?? []), { date: today(), text: note.replace(/\s+/g, ' ').trim() }],
  }));
}

export function addAgentAttempt(ctx: Context, ticket: Ticket, attempt: AgentAttempt): void {
  updateTicket(ctx, ticket.file, (current) => ({ agentUsage: [...(current.agentUsage ?? []), attempt] }));
}
