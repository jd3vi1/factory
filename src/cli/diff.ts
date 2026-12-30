/** `diff`: what a ticket's branch changes against main, as the board shows it. */
import type { Context } from '../context.ts';
import { changesOf, diffOf } from '../state/changes.ts';
import { painter, useColor } from '../style.ts';
import { readTicket } from '../tickets/store.ts';

export function diffCommand(ctx: Context, [given, path]: string[], json: boolean): number {
  const { id } = readTicket(ctx, given);
  const p = painter(useColor());
  const branches = changesOf(ctx, id)?.branches ?? [];
  if (path !== undefined) {
    const found = branches.map(({ name }) => ({ branch: name, ...diffOf(ctx, id, name, path) })).filter(({ diff }) => diff !== undefined);
    if (!found.length) throw new Error(`${path} is not among the files ${id} changes. List them with ${ctx.commands.tickets} diff ${id}.`);
    if (json) ctx.log(JSON.stringify(found, null, 2));
    else for (const { branch, diff, cut } of found) ctx.log(`${p.bold(branch)}\n${diff!.trimEnd()}${cut ? `\n${p.dim(`Cut here: it is long. All of it is on ${branch}.`)}` : ''}`);
    return 0;
  }
  if (json) ctx.log(JSON.stringify(branches, null, 2));
  else if (!branches.length) ctx.log(`${id} has no work on a branch.`);
  else for (const { name, files } of branches) ctx.log([p.bold(name), ...files.map((file) => `  ${file.path}  ${file.added === null ? 'binary' : `+${file.added} -${file.deleted}`}`)].join('\n'));
  return 0;
}
