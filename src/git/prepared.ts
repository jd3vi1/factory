/**
 * What a look at the board will ask Git, asked ahead without holding up the process: the listings side by side, then
 * the files and changes of branches not kept yet. The look itself stays as it is, and finds most answers there.
 */
import { CONFIG_FILE } from '../config/defaults.ts';
import type { Context } from '../context.ts';
import { remoteBranches } from '../release/pulls.ts';
import { branchArgs } from '../runner/protected.ts';
import { isClosed } from '../tickets/queue.ts';
import { loadTickets, parseTicket } from '../tickets/store.ts';
import type { Ticket } from '../tickets/schema.ts';
import { gitAheadIn } from './git.ts';
import { BATCH, batchInput, changedArgs, keepBatch, mainTip, TIPS, unmergedArgs, unread, workBranches } from './heads.ts';
import { keep, keptAnswer, remembering } from './remembering.ts';

const AT_ONCE = 8;

type Ahead = ReturnType<typeof gitAheadIn>;

function listings(ctx: Context): string[][] {
  const { mode, remote } = ctx.config.git;
  return [
    ['worktree', 'list', '--porcelain'], TIPS, unmergedArgs(ctx),
    ...mode === 'local' ? [] : [['remote', 'get-url', remote], ['rev-parse', '--git-common-dir'], remoteBranches(remote)],
  ];
}

type Open = { ticket: Ticket; tip: string };

/** Read the files not kept yet with one process. */
async function fetchFiles(ctx: Context, git: Ahead, specs: readonly string[]): Promise<void> {
  const todo = unread(ctx, specs);
  if (todo.length) keepBatch(ctx, todo, await git(BATCH, batchInput(todo)));
}

/** Run what is not kept yet, a few at a time. */
async function fetchAnswers(ctx: Context, git: Ahead, commands: readonly string[][]): Promise<void> {
  const todo = commands.filter((args) => keptAnswer(ctx, args) === undefined);
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let args = todo.pop(); args; args = todo.pop()) {
      try {
        keep(ctx, args, (await git(args)).toString('utf8'));
      } catch {
        // Asked again when it is needed, which says what is wrong.
      }
    }
  }));
}

/** Whether the branch says the ticket is finished: only then is it asked whether it may merge by itself. */
function finished(ctx: Context, { ticket, tip }: Open): boolean {
  try {
    return isClosed(ctx, parseTicket(ctx, ticket.file, ctx.git('show', `${tip}:${ctx.config.paths.tickets}/${ticket.file}`)));
  } catch {
    return false;
  }
}

/** Put what the open tickets' branches hold into the answers that are kept. */
async function fetchBranches(ctx: Context, git: Ahead): Promise<void> {
  const open = loadTickets(ctx).filter((ticket) => !isClosed(ctx, ticket))
    .flatMap((ticket) => workBranches(ctx, ticket.id).map(({ tip }) => ({ ticket, tip })));
  if (!open.length) return;
  const { paths, git: { mode } } = ctx.config;
  const base = mainTip(ctx);
  const merges = mode === 'merge';
  await fetchFiles(ctx, git, [
    ...open.map(({ ticket, tip }) => `${tip}:${paths.tickets}/${ticket.file}`),
    ...merges ? [`${base}:${CONFIG_FILE}`, ...open.map(({ ticket }) => `${base}:${paths.tickets}/${ticket.file}`)] : [],
  ]);
  const judged = merges ? open.filter((one) => finished(ctx, one)).map(({ tip }) => branchArgs(base, tip)) : [];
  await fetchAnswers(ctx, git, [...open.map(({ tip }) => changedArgs(base, tip)), ...judged.flatMap(({ changed, left }) => [changed, left])]);
}

/** A context for one look, with its answers fetched. Whatever could not be is asked by the look, with its own error. */
export async function prepared(ctx: Context): Promise<Context> {
  const git = gitAheadIn(ctx.root);
  const listed = new Map<string, string>();
  await Promise.all(listings(ctx).map(async (args) => {
    try {
      listed.set(args.join('\0'), (await git(args)).toString('utf8'));
    } catch {
      // Left out.
    }
  }));
  const ready = remembering(ctx, listed);
  try {
    await fetchBranches(ready, git);
  } catch {
    // A ticket file caught half-edited, or a project without a main branch yet.
  }
  return ready;
}
