/** `git.conflictRounds`: a branch that conflicts with a newer main is given back to the agent, not to a person. */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { beforeConflict } from '../git/rebase.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from '../tickets/board.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { moveTicket } from '../tickets/store.ts';

/** Reopen the ticket and tell the next attempt what to settle, in the file `prepareTicket` takes its feedback from. */
export function giveConflict(ctx: Context, { ticket, branch, paths, failure }: { ticket: Ticket; branch: string; paths: string[]; failure: string }): Ticket {
  const { main } = ctx.config.git;
  mkdirSync(join(failure, '..'), { recursive: true });
  writeFileSync(failure, [
    `${main} changed while ${ticket.id} was built, and it conflicts with your work in:`,
    ...paths.map((path) => `  ${path}`),
    `Your work is now an uncommitted change on the newer ${main}. Conflict markers show where both changed the same lines: the first side is ${main}, the second is your work.`,
    `A file without markers was deleted, renamed or is not text on one side. See your version with \`git show <commit>:<path>\`, taking the commit from \`git for-each-ref ${beforeConflict(branch)}\`.`,
    `Keep what both changes were for, remove every marker, check the result, and return ready. Do not commit, rebase or switch branches.`,
  ].join('\n'));
  ctx.log(painter(useColor()).dim(`${branch} conflicts with ${main} in ${paths.join(', ')}; giving it to the agent.`));
  const { status } = vocabulary(ctx.config);
  const open = ticket.status === status.inProgress ? ticket : moveTicket(ctx, ticket, status.inProgress);
  writeBoard(ctx);
  return open;
}

const MARKER = /^(?:<{7}|>{7}) /m;

/** Changed files that hold conflict markers their copy on main does not. */
export function leftMarkers(ctx: Context, base: string): string[] {
  if (!ctx.config.git.conflictRounds) return [];
  const { git } = ctx;
  const changed = [git('diff', '--name-only', '--no-renames', '-z', base), git('ls-files', '--others', '--exclude-standard', '-z')];
  return [...new Set(changed.flatMap((paths) => paths.split('\0')).filter(Boolean))].filter((path) => {
    const file = join(ctx.root, path);
    if (!existsSync(file) || !statSync(file).isFile() || !MARKER.test(readFileSync(file, 'utf8'))) return false;
    try {
      return !MARKER.test(git('show', `${base}:${path}`));
    } catch {
      return true; // Not on main.
    }
  });
}

/** The work is merged, so the copies from before its conflicts are of no more use. */
export function dropBeforeConflict(ctx: Context, branch: string): void {
  for (const ref of ctx.git('for-each-ref', '--format=%(refname)', beforeConflict(branch)).split('\n').filter(Boolean)) ctx.git('update-ref', '-d', ref);
}
