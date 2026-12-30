/** What one ticket's branches change against main, for `factory diff` and the board. */
import type { Context } from '../context.ts';
import { mainRef, readTicketBranches } from '../git/branches.ts';
import { loadTickets } from '../tickets/store.ts';

/** What each of the ticket's branches changes against main, commits only. Undefined for an unknown id. */
export function changesOf(ctx: Context, id: string) {
  // Only an id of a ticket on the board reaches Git.
  const ticket = loadTickets(ctx).find((candidate) => candidate.id === id);
  if (!ticket) return undefined;
  const main = mainRef(ctx);
  const branches = readTicketBranches(ctx.git, Object.keys(ctx.providers), ticket.id, main).filter(({ ahead }) => ahead > 0);
  return {
    branches: branches.map(({ name }) => ({
      name,
      files: ctx.gitRaw('diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', `${main}...refs/heads/${name}`, '--')
        .split('\0').filter(Boolean).map((record) => {
          const [added, deleted, ...path] = record.split('\t');
          // Git prints "-" for a binary file.
          return { path: path.join('\t'), added: added === '-' ? null : Number(added), deleted: deleted === '-' ? null : Number(deleted) };
        }),
    })),
  };
}

const DIFF_LIMIT = 200_000;

/** One changed file's diff. Undefined unless `changesOf` lists that branch and path. */
export function diffOf(ctx: Context, id: string, branch: string, path: string): { diff: string; cut: boolean } | undefined {
  const listed = changesOf(ctx, id)?.branches.find(({ name }) => name === branch)?.files.some((file) => file.path === path);
  if (!listed) return undefined;
  const diff = ctx.gitRaw('diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', `${mainRef(ctx)}...refs/heads/${branch}`, '--', `:(top,literal)${path}`);
  return { diff: diff.slice(0, DIFF_LIMIT), cut: diff.length > DIFF_LIMIT };
}
