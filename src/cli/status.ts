/** `status`: the runs recorded in this checkout and in the repository's other worktrees. */
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { isAlive, readStatuses, renderStatus, statusData, type RunStatus } from '../runner-status/status.ts';

function worktrees(ctx: Context): string[] {
  try {
    return ctx.git('worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9));
  } catch {
    return [];
  }
}

/** Every run recorded here and in the other worktrees, newest first. */
export function allRuns(ctx: Context): RunStatus[] {
  const { runs } = ctx.config.paths;
  const folders = [...new Set([ctx.root, ...worktrees(ctx)])].map((root) => join(root, runs));
  // A wait whose process is gone left nothing behind.
  // A parallel run's record is copied here when it ends, and a folder can have two paths: each run is listed once.
  return [...new Map(folders.flatMap(readStatuses).filter((run) => !run.waits || isAlive(run.pid)).map((run) => [`${run.ticket}:${run.startedAt}:${run.pid}`, run])).values()]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function showStatus(ctx: Context, json: boolean): number {
  const statuses = allRuns(ctx);
  const options = { runCommand: ctx.commands.run };
  ctx.log(json ? JSON.stringify(statusData(statuses, options), null, 2) : renderStatus(statuses, options));
  return 0;
}
