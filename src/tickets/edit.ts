/** Changing what a ticket says, checked the same way for the CLI and the board. */
import type { Context } from '../context.ts';
import { Refused } from '../refused.ts';
import { vocabulary, type Ticket } from './schema.ts';
import { updateTicket } from './store.ts';

export type Edit = { title?: string; type?: string; priority?: string; epic?: string; what?: string; criteria?: string[]; dependsOn?: string[] };

/** What a ticket may wait for: tickets that exist, and none that already waits for this one. */
export function checkDependencies(tickets: Ticket[], ids: string[], own?: string): string[] {
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const unique = [...new Set(ids)];
  for (const other of unique) {
    if (other === own) throw new Refused(`${own} cannot depend on itself.`, 400);
    if (!byId.has(other)) throw new Refused(`There is no ticket ${other} to depend on.`, 400);
    const seen = new Set<string>();
    const next = [other];
    while (own && next.length) {
      const one = next.pop()!;
      if (one === own) throw new Refused(`${other} already waits for ${own}, so ${own} cannot wait for ${other}.`, 400);
      if (seen.has(one)) continue;
      seen.add(one);
      next.push(...byId.get(one)?.dependsOn ?? []);
    }
  }
  return unique;
}

export function checkWords(ctx: Context, { type, priority }: Pick<Edit, 'type' | 'priority'>): void {
  const { types, priorities } = vocabulary(ctx.config);
  if (type !== undefined && !types.includes(type)) throw new Refused(`Type must be one of ${types.join(', ')}.`, 400);
  if (priority !== undefined && !priorities.includes(priority)) throw new Refused(`Priority must be one of ${priorities.join(', ')}.`, 400);
}

/** Write the fields that are given and leave the others. `tickets` is the board, for what it may wait for. */
export function editTicket(ctx: Context, own: Ticket, tickets: Ticket[], edit: Edit): Ticket {
  checkWords(ctx, edit);
  const { criteria, dependsOn, ...plain } = edit;
  for (const key of ['title', 'epic'] as const) {
    if (plain[key] !== undefined && (!plain[key].trim() || /[\r\n]/.test(plain[key]))) throw new Refused(`The ${key} must be one line of text.`, 400);
  }
  if (criteria?.some((text) => !text.trim())) throw new Refused('A criterion cannot be empty.', 400);
  const waits = dependsOn && checkDependencies(tickets, dependsOn, own.id);
  // A criterion keeps its tick only while its words stay the same.
  const ticked = new Map(own.criteria.filter(({ checked }) => checked).map((one) => [one.text, one]));
  const given = Object.fromEntries(Object.entries(plain).filter(([, value]) => value !== undefined));
  return updateTicket(ctx, own.file, () => ({
    ...given,
    ...criteria && { criteria: criteria.map((text) => ticked.get(text) ?? { checked: false, text }) },
    ...waits && { dependsOn: waits.length ? waits : undefined },
  }));
}
