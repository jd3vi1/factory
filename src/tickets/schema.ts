/** The ticket file's shape, which depends on the project's prefix, vocabulary and agents. */
import { z } from 'zod';
import type { Context } from '../context.ts';
import { attemptSchema } from '../usage/usage.ts';
import type { Config } from '../config/schema.ts';
import { modelProblem } from '../providers/index.ts';

export type Status = string;

/** Everything about ticket ids and statuses that the config decides. */
export function vocabulary(config: Config) {
  const { needsHuman, inProgress, ready, backlog, done, wontfix } = config.tickets.statuses;
  const order = [needsHuman, inProgress, ready, backlog, done, wontfix];
  const prefix = `${config.project.ticketPrefix}-`;
  const stem = `${prefix}\\d{${config.project.ticketDigits},}`;
  return {
    status: { needsHuman: needsHuman.id, inProgress: inProgress.id, ready: ready.id, backlog: backlog.id, done: done.id, wontfix: wontfix.id },
    statuses: order.map(({ id }) => id),
    statusNames: Object.fromEntries(order.map(({ id, label }) => [id, label])) as Record<string, string>,
    types: config.tickets.types,
    priorities: config.tickets.priorities,
    prefix,
    digits: config.project.ticketDigits,
    stem,
    filePattern: new RegExp(`^${stem}-.+\\.json$`),
    lookupPattern: new RegExp(`^(?:${prefix})?(\\d+)$`, 'i'),
  };
}

const text = z.string().min(1);

function buildSchema(ctx: Context) {
  const words = vocabulary(ctx.config);
  const { providers } = ctx;
  /** The agent, model and effort a ticket is best run with, and why. `factory run` uses it unless told otherwise. */
  const recommended = z.strictObject({
    agent: z.enum(Object.keys(providers) as [string, ...string[]]),
    model: text,
    effort: text.optional(),
    why: text,
  }).superRefine(({ agent, model, effort }, issue) => {
    const provider = providers[agent];
    if (!provider) return;
    const problem = modelProblem(providers, provider, model);
    if (problem) issue.addIssue({ code: 'custom', path: ['model'], message: problem });
    if (effort !== undefined && !provider.efforts.includes(effort)) {
      issue.addIssue({ code: 'custom', path: ['effort'], message: `${agent} efforts are ${provider.efforts.join(', ')}` });
    }
  });
  const id = z.string().regex(new RegExp(`^${words.stem}$`));
  /** A ticket this one proposes. `ticket` is the one made from it; `dropped`, that a person turned it down. */
  const proposal = z.strictObject({
    key: z.string().regex(/^[\w-]{1,20}$/, 'must be a short name such as A'),
    title: text,
    type: z.enum(words.types as [string, ...string[]]).optional(),
    priority: z.enum(words.priorities as [string, ...string[]]).optional(),
    what: z.string().optional(),
    criteria: z.array(text).optional(),
    startHere: z.array(text).optional(),
    verify: z.array(text).optional(),
    /** Keys of other proposals, or ids of tickets. */
    dependsOn: z.array(text).optional(),
    recommended: recommended.optional(),
    ticket: id.optional(),
    dropped: z.boolean().optional(),
  });
  const proposals = z.array(proposal).superRefine((all, issue) => {
    const byKey = new Map(all.map((one) => [one.key, one]));
    const problem = (message: string, at: number) => issue.addIssue({ code: 'custom', path: [at], message });
    all.forEach(({ key, dependsOn = [] }, at) => {
      if (byKey.get(key) !== all[at]) problem(`key ${key} is used twice`, at);
      const unknown = dependsOn.filter((other) => !byKey.has(other) && !id.safeParse(other).success);
      if (unknown.length) problem(`${key} depends on ${unknown.join(', ')}, which is neither a proposal nor a ticket id`, at);
      const seen = new Set<string>();
      const next = [...dependsOn];
      while (next.length) {
        const other = next.pop()!;
        if (other === key) { problem(`${key} waits for itself`, at); break; }
        if (seen.has(other)) continue;
        seen.add(other);
        next.push(...byKey.get(other)?.dependsOn ?? []);
      }
    });
  });
  return z.strictObject({
    id,
    title: text,
    type: z.enum(words.types as [string, ...string[]]),
    status: z.enum(words.statuses as [string, ...string[]]),
    priority: z.enum(words.priorities as [string, ...string[]]),
    epic: text,
    created: z.iso.date(),
    version: z.string().regex(/^\d+\.\d+\.\d+(?:-dev)?$/).optional(),
    what: z.string(),
    startHere: z.array(text).optional(),
    /** `proof` says what shows that it holds: a test, or what was looked at. */
    criteria: z.array(z.strictObject({ checked: z.boolean(), text, proof: text.optional() })),
    verify: z.array(text).optional(),
    scope: z.string().optional(),
    recommended: recommended.optional(),
    /** Tickets that must be closed before this one can run; the queue skips it until then. */
    dependsOn: z.array(id).optional(),
    /** Tickets to make when this one is approved (proposals.ts). An empty list says that none are wanted. */
    proposes: proposals.optional(),
    /** The ticket that proposed this one. */
    from: id.optional(),
    /** Set on a design ticket: the only folder it may change, which a person approves. A person writes it, on main. */
    design: z.string().regex(/^(?!\/)(?!(?:.*\/)?\.{1,2}\/)(?:[\w@.-]+\/)+$/, 'must be a folder in the project, ending in /').optional(),
    /** Protected paths (globs, or `<glob>#<key-glob>` for keys of a JSON file) this ticket may change. A person writes it, on main. */
    allows: z.array(text).optional(),
    notes: z.array(z.strictObject({ date: z.iso.date(), text })).optional(),
    /** Files the owner must look at before approving. */
    review: z.array(z.strictObject({ path: text, what: text })).optional(),
    /** The same for someone who does not program (plainWords): shown by the board's simple view. `choices` are answers to `question`, for both views. */
    plain: z.strictObject({
      title: text.optional(),
      about: text.optional(),
      check: z.array(text).optional(),
      choices: z.array(z.strictObject({ label: text, about: text.optional() })).optional(),
    }).optional(),
    /** What an agent asked a person, and their answer until a run has used it. */
    question: text.optional(),
    answer: text.optional(),
    /** The plan a run wrote for approval before building (plan.approval). */
    plan: z.strictObject({ text, approved: z.boolean() }).optional(),
    /** Changes the owner asked for after reviewing, read by the next run. */
    changes: text.optional(),
    agentUsage: z.array(attemptSchema).optional(),
    /** `release.when: after-merge`: finished, and waiting for `factory release` once it is in main. */
    unreleased: z.boolean().optional(),
    /** `release.when: after-merge`: what the release log will say, written by the run. */
    logText: z.strictObject({ built: text, checked: text }).optional(),
    /** Proposed by `factory draft`: nothing runs it until `factory accept`. */
    draft: z.boolean().optional(),
    /** Where `factory import` got the ticket, so a rerun skips it. */
    source: z.strictObject({ kind: z.literal('github'), url: z.url() }).optional(),
    /** What drafting cost, apart from the build attempts in agentUsage. */
    draftUsage: z.array(attemptSchema.extend({ role: z.literal('draft') })).optional(),
  });
}

const cache = new WeakMap<Context, ReturnType<typeof buildSchema>>();

export function ticketSchema(ctx: Context) {
  let schema = cache.get(ctx);
  if (!schema) cache.set(ctx, schema = buildSchema(ctx));
  return schema;
}

export type TicketData = z.infer<ReturnType<typeof buildSchema>>;
export type Ticket = TicketData & { file: string };
export type Proposal = NonNullable<TicketData['proposes']>[number];
export type Recommended = NonNullable<TicketData['recommended']>;
