/**
 * `factory import github`: open issues become drafts, one way. Anyone can write an issue and its text reaches an
 * agent with a shell once a ticket runs, so there is deliberately no way to import a ticket that is ready.
 */
import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import type { Context } from '../context.ts';
import { findExecutable } from '../init/system.ts';
import { writeBoard } from '../tickets/board.ts';
import { vocabulary } from '../tickets/schema.ts';
import { createTicket, loadTickets, ticketPath } from '../tickets/store.ts';

const FIELDS = 'number,title,body,labels,url';
export const DEFAULT_LIMIT = 30;

const issueSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string().nullish(),
  labels: z.array(z.object({ name: z.string() })),
  url: z.url(),
  state: z.string().optional(),
});
export type Issue = z.infer<typeof issueSchema>;

export type ImportOptions = { numbers?: number[]; label?: string; limit?: number; dryRun?: boolean };
export type Skipped = { url: string; reason: string };
export type Created = { id: string | null; title: string; url: string; path?: string };
export type ImportResult = { created: Created[]; skipped: Skipped[]; dryRun: boolean };

/** Characters a terminal or a reader would not show: what the person reviews must be what the agent gets. */
const visible = (text: string) => text.replace(/\r\n?/g, '\n').replace(/(?![\n\t\u200d])[\p{Cc}\p{Cf}]/gu, '');

const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+(\S.*)$/;

/** Task-list items become criteria, except inside a code fence, where they are an example. */
function splitTasks(body: string): { rest: string; tasks: string[] } {
  const rest: string[] = [];
  const tasks: string[] = [];
  let fence: string | undefined;
  for (const line of body.split('\n')) {
    const marker = /^\s*(```|~~~)/.exec(line)?.[1];
    if (marker) fence = fence === undefined ? marker : fence === marker ? undefined : fence;
    const task = fence === undefined ? TASK.exec(line)?.[1] : undefined;
    if (task) tasks.push(task.trim());
    else rest.push(line);
  }
  return { rest: rest.join('\n').replace(/\n{3,}/g, '\n\n').trim(), tasks };
}

/** What an issue becomes. Labels are matched to the configured words only; synonyms are not guessed. */
export function mapIssue(config: Context['config'], issue: Issue) {
  const { types, priorities } = vocabulary(config);
  const labels = issue.labels.map(({ name }) => name.trim().toLowerCase());
  const match = (words: string[], names: string[]) => names.map((name) => words.find((word) => word.toLowerCase() === name)).find(Boolean);
  const title = visible(issue.title).replace(/\s+/g, ' ').trim() || `Issue #${issue.number}`;
  const { rest, tasks } = splitTasks(visible((issue.body ?? '').replace(/<!--[\s\S]*?-->/g, '')));
  return {
    title,
    type: match(types, labels) ?? types[0]!,
    priority: match(priorities, labels.map((name) => name.replace(/^priority\s*[:/]\s*/, ''))) ?? priorities.at(-1)!,
    what: rest || title,
    criteria: tasks.map((text) => ({ checked: false, text })),
  };
}

function ghError(ctx: Context, error: unknown): Error {
  const { status, stderr, message } = error as { status?: number; stderr?: string; message: string };
  const said = (stderr ?? '').trim() || message;
  const again = `${ctx.commands.tickets} import github`;
  // gh exits 4 when it needs a sign-in.
  if (status === 4 || /gh auth login|not logged in|HTTP 401|authentication/i.test(said)) {
    return new Error(`gh is not signed in. Run gh auth login, then ${again}.`, { cause: error });
  }
  return new Error(`gh could not read the issues: ${said}\nCheck that gh repo view works here, then run ${again}.`, { cause: error });
}

function gh(ctx: Context, args: string[]): unknown {
  const found = findExecutable('gh', ctx.root, ctx.env);
  if (!found) throw new Error(`The gh CLI was not found. Install it (https://cli.github.com), run gh auth login, then ${ctx.commands.tickets} import github.`);
  try {
    // An argument array and no shell: nothing from an issue or a flag is ever interpreted.
    return JSON.parse(execFileSync(found, args, { cwd: ctx.root, env: ctx.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }));
  } catch (error) {
    throw ghError(ctx, error);
  }
}

/** The open issues asked for. A named number that is not an open issue is skipped with the reason. */
function readIssues(ctx: Context, { numbers = [], label, limit = DEFAULT_LIMIT }: ImportOptions): { issues: Issue[]; skipped: Skipped[] } {
  if (!numbers.length) {
    const args = ['issue', 'list', '--state', 'open', '--json', FIELDS, '--limit', String(limit), ...label ? ['--label', label] : []];
    return { issues: z.array(issueSchema).parse(gh(ctx, args)), skipped: [] };
  }
  const issues: Issue[] = [];
  const skipped: Skipped[] = [];
  for (const number of new Set(numbers)) {
    const issue = issueSchema.parse(gh(ctx, ['issue', 'view', String(number), '--json', `${FIELDS},state`]));
    // `gh issue view` answers for pull requests too.
    if (new URL(issue.url).pathname.includes('/pull/')) skipped.push({ url: issue.url, reason: `#${number} is a pull request` });
    else if (issue.state && issue.state.toUpperCase() !== 'OPEN') skipped.push({ url: issue.url, reason: `#${number} is closed` });
    else issues.push(issue);
  }
  return { issues, skipped };
}

export function importGithub(ctx: Context, options: ImportOptions): ImportResult {
  const { issues, skipped } = readIssues(ctx, options);
  const dryRun = options.dryRun === true;
  const known = new Map(loadTickets(ctx).flatMap((ticket) => ticket.source ? [[ticket.source.url, ticket.id] as const] : []));
  const provider = ctx.providers[ctx.config.agents.default]!;
  const created: Created[] = [];
  // Oldest first, so ids follow issue numbers.
  for (const issue of [...issues].sort((a, b) => a.number - b.number)) {
    const had = known.get(issue.url);
    if (had) {
      skipped.push({ url: issue.url, reason: `already imported as ${had}` });
      continue;
    }
    const { title, type, priority, what, criteria } = mapIssue(ctx.config, issue);
    if (dryRun) {
      created.push({ id: null, title, url: issue.url });
      continue;
    }
    // One write: the ticket is never on disk without `draft`, where the queue could take it.
    const ticket = createTicket(ctx, type, priority, 'GitHub', title, {
      draft: true,
      what,
      criteria,
      source: { kind: 'github', url: issue.url },
      recommended: { agent: provider.id, model: provider.defaultModel, effort: provider.defaultEffort, why: 'The default agent; revise when accepting.' },
    });
    known.set(issue.url, ticket.id);
    created.push({ id: ticket.id, title, url: issue.url, path: ticketPath(ctx, ticket) });
  }
  if (created.length && !dryRun) writeBoard(ctx);
  return { created, skipped, dryRun };
}
