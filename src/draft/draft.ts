/** `factory draft`: an agent reads the repository and proposes a ticket, which waits for `factory accept`. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Context } from '../context.ts';
import { agentFor, getProvider, isInstalled, modelProblem, recordedRoute, splitSpec } from '../providers/index.ts';
import { withSnapshotWorktree } from '../git/snapshot.ts';
import { estimateCost } from '../providers/types.ts';
import { ensureIgnored } from '../runner/ignore.ts';
import { writeBoard } from '../tickets/board.ts';
import { isClosed } from '../tickets/queue.ts';
import { TICKET_ADVICE, ticketWarnings } from '../tickets/quality.ts';
import { vocabulary, type Recommended, type Ticket } from '../tickets/schema.ts';
import { createTicket, loadTickets, readTicket, ticketPath, updateTicket } from '../tickets/store.ts';
import { formatCost } from '../usage/usage.ts';
import { draftSchema, existingPaths, parseDraft, type Draft } from './shape.ts';

export type DraftOptions = {
  /** The one line to start from, or with `edit`, what to change. */
  text: string;
  /** `agent[/model[/effort]]`. */
  agent?: string;
  epic?: string;
  type?: string;
  /** The draft to revise. */
  edit?: string;
};

function prompt(ctx: Context, options: DraftOptions, tickets: Ticket[], current: Ticket | undefined): string {
  const { types, priorities } = vocabulary(ctx.config);
  // An imported draft's title is a stranger's text, which no agent reads before a person accepts it.
  const open = tickets.filter((ticket) => !isClosed(ctx, ticket) && ticket.id !== current?.id && !(ticket.draft && ticket.source));
  // An agent is not told of OpenCode where it is not installed, so that it recommends nothing that cannot run.
  const agents = Object.values(ctx.providers).filter((p) => p.id !== 'opencode' || isInstalled(p, ctx.env)).map((p) => `${p.id}: models ${Object.keys(p.models).join(', ')}; efforts ${p.efforts.join(', ')}`);
  return [
    `You are writing one ticket for this repository. Read ${ctx.config.paths.guide} if it is there, and only as much code as you need to write it well. Change nothing: create, edit and delete no file, and run no command that writes. Answer only with the ticket as JSON in the given shape.`,
    current
      ? `Revise this draft:\n${JSON.stringify({ title: current.title, type: current.type, priority: current.priority, epic: current.epic, what: current.what, criteria: current.criteria.map((c) => c.text), startHere: current.startHere ?? [], verify: current.verify ?? [], dependsOn: current.dependsOn ?? [], recommended: current.recommended }, null, 2)}\n\nThe change asked for: ${options.text}`
      : `The request: ${options.text}`,
    ['A good ticket:', ...TICKET_ADVICE.map((line) => `- ${line}`), '- It can be read cold. startHere names a few files or symbols that exist. verify names focused commands or checks.'].join('\n'),
    ctx.config.plainWords && `plain says the same to someone who does not program: title is a few everyday words, about is one to three short sentences on what will be different for the people who use it. No file names, code or technical words.`,
    `type is one of ${types.join(', ')}${options.type ? ` (use ${options.type})` : ''}. priority is one of ${priorities.join(', ')}. epic is a short group name${options.epic ? ` (use ${options.epic})` : `, reusing one of these when it fits: ${[...new Set(tickets.map((t) => t.epic))].join(', ') || 'none yet'}`}.`,
    `dependsOn holds ids of open tickets that must close first, usually none. Open tickets:\n${open.map((t) => `- ${t.id} ${t.title}`).join('\n') || 'none'}`,
    `recommended is who should build it: the strongest model at high effort for investigation or changes across systems, a mid-sized model at medium effort for a clear change, the cheapest for mechanical ones.\n${agents.join('\n')}`,
  ].filter(Boolean).join('\n\n');
}

/**
 * The proposed setup, or the drafting agent's own. Stricter than the ticket schema, since an agent may invent
 * a full id: only a listed model, or the one the draft already has.
 */
function recommendation(ctx: Context, given: Draft['recommended'], fallback: Recommended, current?: Recommended): { value: Recommended; replaced: boolean } {
  const provider = given && ctx.providers[given.agent];
  const listed = given && provider && (Object.hasOwn(provider.models, given.model) || Object.values(provider.models).some(({ id }) => id === given.model)
    || (current?.agent === given.agent && current.model === given.model));
  if (!given || !provider || !listed) return { value: fallback, replaced: given !== undefined };
  const effort = given.effort && provider.efforts.includes(given.effort) ? given.effort : undefined;
  return { value: { agent: given.agent, model: given.model, ...effort && { effort }, why: given.why.trim() || 'Proposed with the draft.' }, replaced: false };
}

export async function draftTicket(ctx: Context, options: DraftOptions): Promise<Ticket> {
  const words = vocabulary(ctx.config);
  if (!options.text.trim()) throw new Error(options.edit ? `Say what to change: ${ctx.commands.tickets} draft --edit ${options.edit} "<what to change>"` : `Say what the ticket is for: ${ctx.commands.tickets} draft "<one line>"`);
  if (options.type && !words.types.includes(options.type)) throw new Error(`--type must be one of ${words.types.join(', ')}.`);
  const current = options.edit ? readTicket(ctx, options.edit) : undefined;
  if (current && !current.draft) throw new Error(`${current.id} is not a draft, so --edit leaves it alone. Edit its file, ${ticketPath(ctx, current)}.`);
  if (current && isClosed(ctx, current)) throw new Error(`${current.id} is ${current.status}; there is nothing to revise.`);

  const parts = splitSpec(options.agent ?? ctx.config.agents.default);
  if (!parts) throw new Error('--agent takes <agent>[/<model>[/<effort>]], e.g. claude/sonnet. For OpenCode: opencode/<model>[#<effort>].');
  const { agent: id, model: modelName, effort: effortName } = parts;
  const problem = modelName ? modelProblem(ctx.providers, getProvider(ctx.providers, id), modelName) : undefined;
  if (problem) throw new Error(`${problem}.`);
  const agent = agentFor({ providers: ctx.providers, defaultAgent: ctx.config.agents.default }, undefined, { provider: id, model: modelName, effort: effortName });

  const runs = join(ctx.root, ctx.config.paths.runs);
  ensureIgnored(ctx, runs);
  const dir = join(runs, 'draft', new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const schemaPath = join(dir, 'result.schema.json');
  writeFileSync(schemaPath, JSON.stringify(draftSchema(ctx)));
  const asked = prompt(ctx, options, loadTickets(ctx), current);
  const tracePath = join(dir, 'draft.jsonl');
  const { maxMinutes, idleMinutes, codexClientName } = ctx.config.agents;

  ctx.log(`${current ? `Revising ${current.id}` : 'Drafting'} with ${agent.provider.name} (${agent.model.id}, ${agent.effort} effort)…`);
  const started = Date.now();
  // It works in a copy of the checkout, so nothing it writes can reach the person's files.
  const output = await withSnapshotWorktree(ctx, (cwd) => agent.provider.run({
    cwd, prompt: asked, model: agent.model, effort: agent.effort, schemaPath, tracePath,
    timeoutMs: maxMinutes * 60_000, idleMs: idleMinutes * 60_000, claudeTools: ['Bash', 'Read'], codexClientName,
    opencode: { maxRetryWaitMs: ctx.config.agents.opencode.maxRetryWaitMinutes * 60_000 },
    env: { ...ctx.env, FACTORY_RUN: '1' },
  }));

  const cost = output.cost ?? estimateCost(output.tokens, agent.model.rates);
  const spent = cost ? ` It cost ${formatCost(cost.amount, cost.unit, cost.source === 'estimated')}.` : '';
  let draft: Draft;
  try {
    if (output.failure) throw new Error(`The agent did not finish (${output.failure}).`);
    draft = parseDraft(output.data);
  } catch (error) {
    throw new Error(`${(error as Error).message} No ticket was written.${spent} Its output is in ${relative(ctx.root, tracePath)}.`, { cause: error });
  }

  const tickets = loadTickets(ctx);
  const type = options.type ?? (draft.type && words.types.includes(draft.type) ? draft.type : current?.type ?? words.types[0]!);
  const priority = draft.priority && words.priorities.includes(draft.priority) ? draft.priority : current?.priority ?? words.priorities[Math.floor(words.priorities.length / 2)]!;
  const epic = options.epic ?? (draft.epic || current?.epic || 'General');
  const { kept, dropped } = existingPaths(ctx, draft.startHere);
  const known = new Set(tickets.map((ticket) => ticket.id));
  const unknown = draft.dependsOn.filter((other) => !known.has(other) || other === current?.id);
  const dependsOn = draft.dependsOn.filter((other) => !unknown.includes(other));
  const recommended = recommendation(ctx, draft.recommended, { agent: agent.provider.id, model: modelName ?? agent.provider.defaultModel, effort: agent.effort, why: 'The agent that drafted it.' }, current?.recommended);

  const target = current ?? createTicket(ctx, type, priority, epic, draft.title);
  const ticket = updateTicket(ctx, target.file, (data) => ({
    title: draft.title, type, priority, epic, draft: true,
    what: draft.what,
    criteria: draft.criteria.map((text) => ({ checked: false, text })),
    startHere: kept,
    verify: draft.verify,
    dependsOn: dependsOn.length ? dependsOn : undefined,
    recommended: recommended.value,
    ...draft.plain && { plain: { title: draft.plain.title, about: draft.plain.about } },
    draftUsage: [...(data.draftUsage ?? []), {
      role: 'draft' as const,
      startedAt: new Date(started).toISOString(),
      provider: agent.provider.id,
      agent: agent.provider.name,
      model: agent.model.id,
      effort: agent.effort,
      ...recordedRoute(agent.provider) && { route: recordedRoute(agent.provider) },
      outcome: current ? 'Revised' : 'Drafted',
      seconds: Math.round((Date.now() - started) / 1000),
      promptBytes: Buffer.byteLength(asked),
      trace: relative(ctx.root, tracePath),
      ...output.stats ? { stats: output.stats } : {},
      tokens: output.tokens,
      cost,
    }],
  }));
  writeBoard(ctx);

  if (dropped.length) ctx.log(`Dropped from startHere, not found in the project: ${dropped.join(', ')}.`);
  if (unknown.length) ctx.log(`Dropped from dependsOn, no such ticket: ${unknown.join(', ')}.`);
  if (recommended.replaced) ctx.log('The proposed agent or model does not exist, so the drafting one is recommended.');
  for (const warning of ticketWarnings(ticket)) ctx.log(`Warning: ${ticket.id} has ${warning}.`);
  const t = ctx.commands.tickets;
  ctx.log(`${current ? 'Revised' : 'Drafted'} ${ticketPath(ctx, ticket)}.${spent}\n  Read it: ${t} show ${ticket.id}\n  Accept:  ${t} accept ${ticket.id}\n  Revise:  ${t} draft --edit ${ticket.id} "<what to change>"\n  Reject:  ${t} move ${ticket.id} ${words.status.wontfix}`);
  return ticket;
}
