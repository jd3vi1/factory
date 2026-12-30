/** `status`: the runs recorded in this checkout and in the repository's other worktrees. */
import type { Context } from '../context.ts';
import { allRuns } from '../runner-status/all.ts';
import { renderStatus, statusData } from '../runner-status/status.ts';

export { allRuns };

export function showStatus(ctx: Context, json: boolean): number {
  const statuses = allRuns(ctx);
  const options = { runCommand: ctx.commands.run, ticketsCommand: ctx.commands.tickets };
  ctx.log(json ? JSON.stringify(statusData(statuses, options), null, 2) : renderStatus(statuses, options));
  return 0;
}
