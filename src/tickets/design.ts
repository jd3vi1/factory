/**
 * Design tickets: a ticket whose `design` names a folder asks an agent to draw into that folder and nothing else,
 * and a person approves the drawing. The ticket that builds it depends on it, so it starts from an approved design.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { mainRef, readTicketBranches } from '../git/branches.ts';
import { splitSpec } from '../providers/index.ts';
import { designsNamed, isClosed, missingDesigns } from './queue.ts';
import { vocabulary, type Recommended, type Ticket } from './schema.ts';
import { createTicket, slug, updateTicket } from './store.ts';

export const designName = (folder: string) => folder.replace(/\/$/, '').split('/').at(-1)!;

/** A project's own command or check, for one design: `{name}`, `{folder}` and the older `<name>` are filled in. */
export const forDesign = (text: string, folder: string) =>
  text.replaceAll('{name}', designName(folder)).replaceAll('<name>', designName(folder)).replaceAll('{folder}', folder);

/** The folders a ticket's criteria name that hold a design already. */
export const madeDesigns = (ctx: Context, ticket: Ticket) =>
  designsNamed(ctx, ticket.criteria.map(({ text }) => text)).filter((folder) => existsSync(join(ctx.root, folder)));

/** The open ticket that draws into a folder. */
export const drawnBy = (ctx: Context, tickets: Ticket[], folder: string) =>
  tickets.find((ticket) => ticket.design === folder && !isClosed(ctx, ticket));

const hasWork = (ctx: Context, id: string) =>
  readTicketBranches(ctx.git, Object.keys(ctx.providers), id, mainRef(ctx)).some(({ ahead, uncommitted }) => ahead > 0 || uncommitted);

/** Why no design ticket can be made for this one, or undefined. */
function refusal(ctx: Context, ticket: Ticket): string | undefined {
  if (!ctx.config.designs) return 'This project has no designs folder. Add "designs": { "folder": "designs", "command": "<how a person exports one>" } to factory.config.json.';
  if (isClosed(ctx, ticket)) return `${ticket.id} is ${ticket.status}. Make a new ticket for the change, then design that one.`;
  if (ticket.draft) return `${ticket.id} is a draft. Accept it first: ${ctx.commands.tickets} accept ${ticket.id}`;
  if (ticket.design) return `${ticket.id} is a design ticket itself. Say what to change with: ${ctx.commands.tickets} changes ${ticket.id} "<what to change>"`;
  return undefined;
}

/** Whether the board offers it: a design is missing or can be redone, or none is named and nothing is built yet. */
export function canDesign(ctx: Context, ticket: Ticket, tickets: Ticket[]): boolean {
  if (refusal(ctx, ticket)) return false;
  const missing = missingDesigns(ctx, ticket);
  if (missing.length) return missing.some((folder) => !drawnBy(ctx, tickets, folder) || !ticket.dependsOn?.includes(drawnBy(ctx, tickets, folder)!.id));
  const made = madeDesigns(ctx, ticket);
  return made.length ? made.some((folder) => !drawnBy(ctx, tickets, folder)) : !hasWork(ctx, ticket.id);
}

function recommended(ctx: Context, ticket: Ticket): Recommended | undefined {
  const { agent, model, effort } = splitSpec(ctx.config.designs!.agent ?? '') ?? {};
  if (agent && model) return { agent, model, ...effort && { effort }, why: 'The project\'s designer (designs.agent).' };
  return ticket.recommended && { ...ticket.recommended, why: `As ${ticket.id}, which it is drawn for.` };
}

function draw(ctx: Context, ticket: Ticket, tickets: Ticket[], folder: string, { redo, changes }: { redo: boolean; changes: string }): Ticket {
  const { status, types } = vocabulary(ctx.config);
  // What the tickets before this one look like comes first, so that its own design can follow theirs.
  const earlier = (ticket.dependsOn ?? []).flatMap((id) => tickets.find((other) => other.id === id) ?? [])
    .flatMap((other) => [other, ...(other.dependsOn ?? []).flatMap((id) => tickets.find((one) => one.id === id) ?? [])])
    .filter((other) => other.design && other.design !== folder && !isClosed(ctx, other)).map(({ id }) => id);
  const what = [
    `${redo ? 'Redraw' : 'Draw'} the design for ${ticket.id}, "${ticket.title}", in ${folder}. ${ticket.id} is built from it afterwards, so build nothing here.`,
    changes && `What ${redo ? 'to change' : 'the owner asks for'}: ${changes}`,
    `What ${ticket.id} will build:\n${ticket.what || ticket.title}`,
    ticket.criteria.length && `Its criteria:\n${ticket.criteria.map(({ text }) => `- ${text}`).join('\n')}`,
    ticket.scope && `Its scope notes:\n${ticket.scope}`,
  ].filter(Boolean).join('\n\n');
  return createTicket(ctx, types.includes('design') ? 'design' : ticket.type, ticket.priority, ticket.epic, `Design: ${ticket.title}`, {
    design: folder, what,
    status: ticket.status === status.backlog ? status.backlog : status.ready,
    startHere: [...redo ? [folder] : [], ...(ticket.startHere ?? []).filter((entry) => !entry.startsWith(folder))],
    criteria: [
      `${folder} shows every screen and state ${ticket.id} asks to see, each as a page or picture named after it.`,
      `${folder}README.md says what each file shows, which of ${ticket.id}'s criteria it covers, and what is left for the owner to decide.`,
      'The owner approves the design.',
    ].map((text) => ({ checked: false, text })),
    recommended: recommended(ctx, ticket),
    ...earlier.length && { dependsOn: [...new Set(earlier)] },
  });
}

export type Designed = { made: Ticket[]; joined: Ticket[] };

/**
 * Make the tickets that draw what this one needs, and have it wait for them. With its designs there already, `changes`
 * says how to redo one. A ticket that names no design gets a folder and a criterion of its own.
 */
export function designTicket(ctx: Context, ticket: Ticket, tickets: Ticket[], { changes = '', folder }: { changes?: string; folder?: string } = {}): Designed {
  const refused = refusal(ctx, ticket);
  if (refused) throw new Error(refused);
  const { tickets: t } = ctx.commands;
  const missing = missingDesigns(ctx, ticket);
  const made = madeDesigns(ctx, ticket);
  let targets = missing.length ? missing : made;
  if (folder !== undefined) {
    const wanted = `${folder.replace(/^\.\//, '').replace(/\/+$/, '')}/`;
    targets = [...missing, ...made].filter((one) => one === wanted);
    if (!targets.length) throw new Error(`${ticket.id}'s criteria do not name ${wanted}. They name: ${[...missing, ...made].join(', ') || 'none'}.`);
  }
  const redo = targets.length > 0 && !missing.includes(targets[0]!);
  if (redo && !changes.trim()) throw new Error(`${ticket.id} has its design already: ${targets.join(', ')}. To redo it, say what to change: ${t} design ${ticket.id} "<what to change>"`);
  if (redo && targets.length > 1) throw new Error(`${ticket.id} names several designs: ${targets.join(', ')}. Choose one: ${t} design ${ticket.id} --folder ${targets[0]} "<what to change>"`);
  let criterion: string | undefined;
  if (!targets.length) {
    if (hasWork(ctx, ticket.id)) throw new Error(`${ticket.id} is being built already, and its criteria name no design. Finish it first, then make a ticket for the redesign.`);
    const own = `${ctx.config.designs!.folder}/${ticket.id.toLowerCase()}-${slug(ticket.title) || 'design'}`.replace(/-$/, '');
    targets = [`${own}/`];
    criterion = `The result matches the design exported to ${own}/.`;
  }
  const result: Designed = { made: [], joined: [] };
  for (const target of targets) {
    const open = drawnBy(ctx, tickets, target);
    if (open && changes.trim()) throw new Error(`${open.id} draws ${target} already. Tell it instead: ${t} changes ${open.id} "<what to change>"`);
    if (open) result.joined.push(open);
    else result.made.push(draw(ctx, ticket, tickets, target, { redo, changes: changes.trim() }));
  }
  const drawing = [...result.made, ...result.joined].map(({ id }) => id);
  updateTicket(ctx, ticket.file, (data) => ({
    dependsOn: [...new Set([...(data.dependsOn ?? []), ...drawing])],
    startHere: [...targets.filter((target) => !data.startHere?.some((entry) => entry.startsWith(target))), ...(data.startHere ?? [])],
    ...criterion && { criteria: [...data.criteria, { checked: false, text: criterion }] },
  }));
  return result;
}

/** A design ticket for every open ticket whose design is missing, those that others depend on first. */
export function designMissing(ctx: Context, load: () => Ticket[]): Designed {
  const all = load();
  if (!ctx.config.designs) throw new Error(refusal(ctx, all[0] ?? {} as Ticket)!);
  const order: Ticket[] = [];
  const seen = new Set<string>();
  const visit = (ticket: Ticket) => {
    if (seen.has(ticket.id)) return;
    seen.add(ticket.id);
    for (const id of ticket.dependsOn ?? []) {
      const other = all.find((one) => one.id === id);
      if (other) visit(other);
    }
    order.push(ticket);
  };
  all.forEach(visit);
  const result: Designed = { made: [], joined: [] };
  for (const { id } of order) {
    const tickets = load();
    const ticket = tickets.find((one) => one.id === id)!;
    if (refusal(ctx, ticket) || !missingDesigns(ctx, ticket).length || !canDesign(ctx, ticket, tickets)) continue;
    const { made, joined } = designTicket(ctx, ticket, tickets);
    result.made.push(...made);
    result.joined.push(...joined);
  }
  return result;
}
