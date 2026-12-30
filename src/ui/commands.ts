/**
 * What the page does beyond changing one ticket: most of it starts the `factory` command of the same name, which goes on
 * when the page does not. No shell is involved, and what a person typed goes where it cannot be read as an option.
 */
import { z } from 'zod';
import type { Context } from '../context.ts';
import { findExecutable } from '../init/system.ts';
import { notifies, sendTest } from '../notify/send.ts';
import { formatSpec } from '../providers/index.ts';
import { hasRemote } from '../git/branches.ts';
import { unavailable } from '../runner/preflight.ts';
import { needRemote } from '../runner/sync.ts';
import { isClosed } from '../tickets/queue.ts';
import { addReview } from '../tickets/review.ts';
import { vocabulary } from '../tickets/schema.ts';
import { loadTickets, readTicket } from '../tickets/store.ts';
import { chosen, home, Refused, who } from './actions.ts';
import { askFactory } from './ask.ts';
import { parsed, type Answer, type Host, type Read } from './host.ts';
import type { JobKind } from './jobs.ts';

const id = z.string().min(1).max(100);
const line = z.string().trim().min(1).max(300).regex(/^[^\r\n]*$/, 'must be one line');

export const actions = {
  draft: z.strictObject({ action: z.literal('draft'), text: z.string().trim().min(1).max(5000), epic: line.optional(), type: line.optional(), ...who, edit: id.optional(),
    /** From the simple view: an agent that gave nothing usable is asked again. */
    keep: z.boolean().optional() }),
  import: z.strictObject({ action: z.literal('import'), numbers: z.array(z.number().int().positive()).max(50), label: line.optional() }),
  merge: z.strictObject({ action: z.literal('merge'), ids: z.array(id).min(1).max(50), release: z.boolean() }),
  release: z.strictObject({ action: z.literal('release') }),
  gate: z.strictObject({ action: z.literal('gate') }),
  // Words that start with `-` are meant for the project's own check: everything after `verify <kind>` is its.
  verify: z.strictObject({ action: z.literal('verify'), kind: line, args: z.array(line).max(50) }),
  'verify-main': z.strictObject({ action: z.literal('verify-main') }),
  sync: z.strictObject({ action: z.literal('sync') }),
  'review-add': z.strictObject({ action: z.literal('review-add'), id, path: line, what: line }),
  notify: z.strictObject({ action: z.literal('notify') }),
};
type Name = keyof typeof actions;
type Act = { [N in Name]: z.infer<(typeof actions)[N]> }[Name];

function going(host: Host, ...kinds: JobKind[]) {
  return host.jobs.list(host.ctx).find((job) => kinds.includes(job.kind) && (job.state === 'running' || job.state === 'stopping'));
}

/** One at a time: two of these would work on main, or on the same files, at once. */
function alone(host: Host, ...kinds: JobKind[]): void {
  const other = going(host, ...kinds);
  if (other) throw new Refused(`${other.command} is already running. Wait for it to end, or stop it under runs.`);
}

function started(host: Host, message: string, kind: Exclude<JobKind, 'run'>, args: string[], ids: string[] = [], again = false): Answer {
  return { message, job: host.jobs.command(host.ctx, kind, args, ids, again).id };
}

const needGh = (ctx: Context) => {
  if (!findExecutable('gh', ctx.root, ctx.env)) throw new Refused(`The gh CLI was not found. Install it (https://cli.github.com), run gh auth login, then ${ctx.commands.tickets} import github.`);
};

function draft(host: Host, { text, epic, type, edit, keep, ...choice }: z.infer<typeof actions.draft>): Answer {
  const { ctx } = host;
  const problems = unavailable(ctx);
  if (problems.length) throw new Refused(problems.join('\n'));
  const { types } = vocabulary(ctx.config);
  if (type && !types.includes(type)) throw new Refused(`Type must be one of ${types.join(', ')}.`, 400);
  if (edit) {
    const ticket = loadTickets(ctx).find((one) => one.id === edit);
    if (!ticket) throw new Refused(`There is no ticket ${edit}.`, 404);
    if (!ticket.draft || isClosed(ctx, ticket)) throw new Refused(`${edit} is not an open draft, so an agent leaves it alone. Change it by editing the ticket.`);
    if (host.state().tickets.find((one) => one.id === edit)?.live) throw new Refused(`${edit} is being worked on. Wait for that to end, or stop it.`);
  }
  const agent = chosen(ctx, choice);
  const options = [
    ...agent ? [`--agent=${formatSpec(agent)}`] : [],
    ...epic ? [`--epic=${epic}`] : [],
    ...type ? [`--type=${type}`] : [],
    ...edit ? [`--edit=${edit}`] : [],
  ];
  return started(host, edit ? `An agent is revising ${edit}.` : 'An agent is writing the ticket. Nothing is built until you accept it.',
    'draft', ['draft', ...options, '--', text], edit ? [edit] : [], keep);
}

function merge(host: Host, ids: string[], release: boolean): Answer {
  alone(host, 'merge', 'release');
  const tickets = new Map(host.state().tickets.map((ticket) => [ticket.id, ticket]));
  const unique = [...new Set(ids)];
  for (const one of unique) {
    const ticket = tickets.get(one);
    if (!ticket) throw new Refused(`There is no ticket ${one}.`, 404);
    if (ticket.live) throw new Refused(`${one} is being worked on. Wait for that to end, or stop it.`);
    if (ticket.needs?.kind !== 'merge') throw new Refused(`${one} is not waiting to be merged.`);
  }
  return started(host, `Merging ${unique.join(', ')}${release ? ', then releasing' : ''}.`, 'merge', ['merge', ...unique, ...release ? ['--release'] : []], unique);
}

export async function perform(host: Host, body: unknown): Promise<Answer> {
  const name = (body as { action: Name }).action;
  const act = parsed(actions[name], body) as Act;
  const { ctx } = host;
  switch (act.action) {
    case 'draft': return draft(host, act);
    case 'import': {
      needGh(ctx);
      alone(host, 'import');
      // Named issues are taken as named: `--label` only chooses from the whole list.
      if (!act.numbers.length && !act.label) throw new Refused('Choose at least one issue to import.', 400);
      const which = act.numbers.length ? act.numbers.map(String) : [`--label=${act.label}`];
      return started(host, act.numbers.length ? `Importing ${act.numbers.map((number) => `#${number}`).join(', ')} as drafts.` : `Importing the issues labelled ${act.label} as drafts.`,
        'import', ['import', 'github', ...which]);
    }
    case 'merge': return merge(host, act.ids, act.release);
    case 'release':
      if (ctx.config.release.when !== 'after-merge') throw new Refused('Each run releases its own tickets here. To release separately, set "release": { "when": "after-merge" } in factory.config.json.');
      alone(host, 'merge', 'release');
      return started(host, 'Releasing what has reached main.', 'release', ['release']);
    case 'gate':
      if (!ctx.config.gate.length) throw new Refused('"gate" is empty in factory.config.json. Add at least one step, e.g. { "name": "test", "run": ["npm", "test"] }.');
      alone(host, 'gate');
      return started(host, 'Running the checks.', 'gate', ['gate']);
    case 'verify': {
      const kinds = Object.keys(ctx.config.verify.commands);
      if (!kinds.includes(act.kind)) throw new Refused(kinds.length ? `The focused checks are ${kinds.join(', ')}.` : 'No focused checks are configured. Add them under "verify.commands" in factory.config.json.', 400);
      return started(host, `Running ${act.kind}.`, 'verify', ['verify', act.kind, ...act.args]);
    }
    case 'verify-main':
      if (!ctx.config.afterRelease.length) throw new Refused('"afterRelease" is empty in factory.config.json, so there is nothing to check.');
      alone(host, 'verify-main');
      return started(host, `Checking ${ctx.config.git.main}.`, 'verify-main', ['verify-main']);
    case 'sync':
      needRemote(ctx);
      alone(host, 'sync', 'merge', 'release');
      return started(host, `Bringing in what is new on ${ctx.config.git.remote}.`, 'sync', ['sync']);
    case 'review-add': {
      const ticket = host.state().tickets.find((one) => one.id === act.id);
      if (!ticket) throw new Refused(`There is no ticket ${act.id}.`, 404);
      if (ticket.live) throw new Refused(`${act.id} is being run. Wait for the run to end, or stop it.`);
      const place = home(ctx, act.id);
      addReview(place, readTicket(place, act.id), act.path, act.what);
      return { message: `Added ${act.path} to ${act.id}'s review list.` };
    }
    case 'notify':
      await sendTest(ctx);
      return { message: 'Sent a test notice.' };
  }
}

type Listed = { created: { title: string; url: string }[]; skipped: { url: string; reason: string }[] };

async function issues({ ctx }: Host, query: URLSearchParams) {
  needGh(ctx);
  const label = query.get('label')?.trim().slice(0, 300) || undefined;
  let found: Listed;
  try {
    found = await askFactory(ctx, ['import', 'github', '--dry-run', '--json', ...label ? [`--label=${label}`] : []]) as Listed;
  } catch (error) {
    // gh's own trouble, such as not being signed in: not something `doctor` fixes.
    throw new Refused((error as Error).message);
  }
  const tickets = new Map(loadTickets(ctx).flatMap((ticket) => (ticket.source ? [[ticket.source.url, ticket]] : [])));
  const number = (url: string) => Number(/(\d+)\/?$/.exec(url)?.[1]);
  return {
    issues: [
      ...found.created.map(({ title, url }) => ({ number: number(url), title, state: 'new', ticket: null })),
      // A dry run skips only what a ticket already holds.
      ...found.skipped.flatMap(({ url }) => {
        const ticket = tickets.get(url);
        return ticket ? [{ number: number(url), title: ticket.title, state: 'exists', ticket: ticket.id }] : [];
      }),
    ].sort((a, b) => a.number - b.number),
  };
}

export const reads: Record<string, Read> = {
  '/api/issues': issues,
  '/api/commands': ({ ctx }) => ({
    gate: ctx.config.gate.map(({ name }) => name),
    verify: Object.keys(ctx.config.verify.commands),
    afterRelease: ctx.config.afterRelease.map(({ name }) => name),
    releases: ctx.config.release.when === 'after-merge',
    remote: hasRemote(ctx) ? ctx.config.git.remote : null,
    notifies: notifies(ctx),
    designs: ctx.config.designs !== undefined,
    issues: findExecutable('gh', ctx.root, ctx.env) !== undefined,
  }),
};
