/** How tickets hang together: what kind of work each is, what it waits for and frees, and which belong to one piece of work. */
import type { Context } from '../context.ts';
import { isPlan } from './proposals.ts';
import { designsNamed, isClosed } from './queue.ts';
import type { Ticket } from './schema.ts';

/** What its result is, and so what a person is asked to approve: other tickets, a drawing, or a build. */
export type Mode = 'plan' | 'design' | 'build';
export const modeOf = (ticket: Ticket): Mode => (ticket.design ? 'design' : isPlan(ticket) ? 'plan' : 'build');

/** `needs` and `unlocks` are the two ends of `dependsOn`; `design` and `builds` the same between a drawing and its build. */
export type LinkKind = 'plan' | 'made' | 'design' | 'builds' | 'needs' | 'unlocks';
export type Link = { kind: LinkKind; id: string; title: string; status: string; closed: boolean };

export type Links = {
  of: (id: string) => Link[];
  /** Open tickets that cannot start before this one is finished, directly or through others. */
  frees: (id: string) => string[];
  /** The piece of work a ticket belongs to, named after its plan or first ticket. Null when it stands alone. */
  work: (id: string) => { id: string; title: string } | null;
};

const ORDER: LinkKind[] = ['plan', 'design', 'needs', 'builds', 'made', 'unlocks'];
const plainTitle = (title: string) => title.replace(/^(?:plan|design)\s*:\s*/i, '').replace(/^./u, (first) => first.toUpperCase());

export function linkTickets(ctx: Context, tickets: Ticket[]): Links {
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const dependents = new Map<string, Ticket[]>();
  for (const ticket of tickets) for (const id of new Set(ticket.dependsOn ?? [])) dependents.set(id, [...dependents.get(id) ?? [], ticket]);
  const named = (ticket: Ticket) => designsNamed(ctx, ticket.criteria.map(({ text }) => text));
  /** The build a design is drawn for: what waits for it and names its folder. */
  const isBuildOf = (ticket: Ticket, design: Ticket) => Boolean(design.design) && !ticket.design && (named(ticket).includes(design.design!) || Boolean(ticket.startHere?.includes(design.design!)));

  const of = (id: string): Link[] => {
    const ticket = byId.get(id);
    if (!ticket) return [];
    const found = new Map<string, Link>();
    const add = (kind: LinkKind, other: Ticket | undefined) => {
      if (other && other.id !== id && !found.has(other.id)) found.set(other.id, { kind, id: other.id, title: other.title, status: other.status, closed: isClosed(ctx, other) });
    };
    if (ticket.from) add('plan', byId.get(ticket.from));
    for (const other of tickets) if (other.from === id) add('made', other);
    for (const need of ticket.dependsOn ?? []) {
      const other = byId.get(need);
      if (other) add(isBuildOf(ticket, other) ? 'design' : 'needs', other);
    }
    for (const other of dependents.get(id) ?? []) add(isBuildOf(other, ticket) ? 'builds' : 'unlocks', other);
    return [...found.values()].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  };

  const frees = (id: string): string[] => {
    const found = new Set<string>();
    const next = [id];
    while (next.length) {
      for (const other of dependents.get(next.pop()!) ?? []) {
        if (other.id === id || found.has(other.id) || isClosed(ctx, other)) continue;
        found.add(other.id);
        next.push(other.id);
      }
    }
    return [...found];
  };

  // What came from one plan, and a drawing with its build. Other dependencies join only open tickets of one epic, or
  // every ticket of a long-lived board would end up in a single piece of work.
  const parent = new Map(tickets.map(({ id }) => [id, id]));
  const root = (id: string): string => {
    let at = id;
    while (parent.get(at) !== at) at = parent.get(at)!;
    parent.set(id, at);
    return at;
  };
  const join = (a: string, b: string) => { if (byId.has(a) && byId.has(b)) parent.set(root(a), root(b)); };
  for (const ticket of tickets) {
    if (ticket.from) join(ticket.id, ticket.from);
    for (const id of ticket.dependsOn ?? []) {
      const other = byId.get(id);
      if (!other) continue;
      if (isBuildOf(ticket, other) || (ticket.epic === other.epic && !isClosed(ctx, ticket) && !isClosed(ctx, other))) join(ticket.id, id);
    }
  }
  const groups = new Map<string, Ticket[]>();
  for (const ticket of tickets) groups.set(root(ticket.id), [...groups.get(root(ticket.id)) ?? [], ticket]);
  const works = new Map<string, { id: string; title: string }>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const first = [...members].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    const plan = first.find((one) => members.some(({ from }) => from === one.id));
    const epics = new Set(members.map(({ epic }) => epic));
    const lead = plan ?? first[0]!;
    const title = plan || members.length === 2 || epics.size > 1 ? plainTitle((plan ?? first.find((one) => !one.design) ?? lead).title) : lead.epic;
    for (const { id } of members) works.set(id, { id: lead.id, title });
  }
  return { of, frees, work: (id) => works.get(id) ?? null };
}
