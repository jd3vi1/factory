/**
 * Two people, or two computers, can give the next number to different tickets before either sees the other's. Once both
 * are on main, the one the remote does not have yet takes a new number, as nobody else can know it by the old one.
 */
import type { Context } from '../context.ts';
import { hasRemote } from '../git/branches.ts';
import { lockHolder } from '../lock/lock.ts';
import { locksDir, ticketLockName } from '../lock/runner.ts';
import { noteMain } from '../release/moves.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from './board.ts';
import { highestTicketNumber } from './ids.ts';
import { isClosed } from './queue.ts';
import { vocabulary } from './schema.ts';
import { addNote, changeId, loadTickets, ticketPath, updateTicket, type Ticket } from './store.ts';

/** Returns the new id of each file that was renumbered. Does nothing unless main is checked out here and clean. */
export function renumberClashes(ctx: Context): Map<string, string> {
  const moved = new Map<string, string>();
  const { git } = ctx;
  const { main, remote } = ctx.config.git;
  if (!hasRemote(ctx) || git('branch', '--show-current') !== main) return moved;
  const folder = ctx.config.paths.tickets;
  let theirs: Set<string>;
  try {
    theirs = new Set(git('ls-tree', '--name-only', `refs/remotes/${remote}/${main}`, '--', `${folder}/`).split('\n').map((path) => path.slice(path.lastIndexOf('/') + 1)));
  } catch {
    return moved; // Never fetched.
  }
  const tickets = loadTickets(ctx), ours = tickets.filter(({ file }) => !theirs.has(file));
  const clashes = ours.filter(({ id }) => tickets.some((other) => other.id === id && theirs.has(other.file)));
  if (!clashes.length || git('status', '--porcelain')) return moved;

  const started = (ticket: Ticket) => isClosed(ctx, ticket) || lockHolder(locksDir(ctx), ticketLockName(ticket.id)) !== undefined || Boolean(ticket.agentUsage?.length)
    || Object.keys(ctx.providers).some((provider) => git('for-each-ref', '--format=%(refname)', `refs/heads/${provider}/${ticket.id}`, `refs/remotes/${remote}/${provider}/${ticket.id}`));
  const { prefix, digits } = vocabulary(ctx.config);
  const p = painter(useColor()), touched = new Set<string>(), said: string[] = [];
  for (const ticket of clashes) {
    if (started(ticket)) {
      ctx.log(p.warn(`Two tickets are ${ticket.id}. ${ticketPath(ctx, ticket)} has been worked on, so it keeps its number: give one of them a new id by hand.`));
      continue;
    }
    const id = prefix + String(highestTicketNumber(ctx) + 1).padStart(digits, '0');
    const file = id + ticket.file.slice(ticket.id.length);
    changeId(ctx, ticket.file, id, file);
    addNote(ctx, { ...ticket, id, file }, `Was ${ticket.id}, a number ${remote} had already given to another ticket.`);
    for (const other of ours) {
      if (other.file === ticket.file || moved.has(other.file) || !other.dependsOn?.includes(ticket.id)) continue;
      updateTicket(ctx, other.file, (data) => ({ dependsOn: data.dependsOn?.map((one) => (one === ticket.id ? id : one)) }));
      touched.add(ticketPath(ctx, other));
    }
    touched.add(ticketPath(ctx, ticket)).add(`${folder}/${file}`);
    moved.set(ticket.file, id);
    said.push(`${ticket.id} is now ${id}`);
  }
  if (!moved.size) return moved;
  writeBoard(ctx);
  git('add', '--all', '--', ...touched, ctx.config.paths.board);
  git('commit', '--quiet', '-m', `Tickets: ${said.join(', ')}`);
  noteMain(ctx);
  ctx.log(p.ok(`${said.join(', ')}: ${remote} already had ${said.length === 1 ? 'a ticket with that number' : 'tickets with those numbers'}.`));
  return moved;
}
