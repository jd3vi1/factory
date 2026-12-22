/** Commit the finished ticket on its branch, merge it into main, tag it and push. */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { findExecutable } from '../init/system.ts';
import { mainRef } from '../git/branches.ts';
import { logSettings } from '../release/log.ts';
import { publish, type Command } from '../release/modes.ts';
import { painter, useColor } from '../style.ts';
import { releaseTag } from './branch.ts';
import { assertRefs } from './build.ts';
import { releaseGaps } from './gaps.ts';
import { gateSummary, gateTicket } from './gate.ts';
import { currentVersion } from './prepare.ts';
import { setPhase } from './status.ts';
import { reload, type TicketRun } from './types.ts';

function subject(ctx: Context, run: TicketRun): string {
  return `${currentVersion(ctx) ?? run.ticket.id}: ${reload(ctx, run.ticket)!.title}`;
}

export function commitTicket(ctx: Context, run: TicketRun): void {
  assertRefs(ctx, run);
  ctx.git('add', '-A');
  ctx.git('commit', '--quiet', '-m', subject(ctx, run));
}

/** A ticket closed already: publish its commit, or gate and commit one that was closed by hand. */
export function commitClosedTicket(ctx: Context, run: TicketRun): void {
  const dirty = ctx.git('status', '--porcelain');
  if (run.start !== run.base.sha) {
    if (dirty || ctx.git('show', '-s', '--format=%P%n%s', run.start) !== `${run.base.sha}\n${subject(ctx, run)}`) {
      throw new Error(`${run.branch} has changes outside the expected ticket commit. Review the branch before merging (git log ${ctx.config.git.main}..${run.branch}).`);
    }
    return;
  }
  const finished = reload(ctx, run.ticket)!;
  const gaps = releaseGaps(ctx, finished, run.base.version, false);
  if (gaps.length) throw new Error(`${finished.id}: ${gaps.join('; ')}.`);
  if (!dirty) throw new Error(`${finished.id} has no changes to commit.`);
  const outcome = gateTicket(ctx, run, finished, finished.version);
  if (!outcome.ok) throw new Error(`${finished.id} failed the gate (${gateSummary(outcome)}).\n${outcome.excerpt}`);
  commitTicket(ctx, run);
}

/** gh in the project, when it is installed. */
function ghCommand(ctx: Context): Command | undefined {
  const found = findExecutable('gh', ctx.root, ctx.env);
  if (!found) return undefined;
  return (...args) => execFileSync(found, args, { cwd: ctx.root, env: ctx.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** The ticket's own entry, for a pull request's description. */
function logEntry(ctx: Context, version: string | undefined, id: string): string | undefined {
  const log = logSettings(ctx.config);
  if (!log || !existsSync(join(ctx.root, log.path))) return undefined;
  const text = readFileSync(join(ctx.root, log.path), 'utf8');
  const start = text.indexOf(`\n### ${version ?? id} `);
  if (start < 0) return undefined;
  const end = text.indexOf('\n### ', start + 1);
  return text.slice(start, end < 0 ? undefined : end).trim();
}

export async function publishTicket(ctx: Context, run: TicketRun, { inWorktree }: { inWorktree: boolean }): Promise<void> {
  const { git } = ctx;
  const { main: mainBranch, remote, push, mode } = ctx.config.git;
  const ticket = reload(ctx, run.ticket)!;
  const version = currentVersion(ctx);
  const tag = mode !== 'merge' || version === undefined ? undefined : releaseTag(ctx, version);
  if (mode === 'merge' && git('rev-parse', mainRef(ctx)) !== run.base.sha) {
    throw new Error(`${mainBranch} advanced before the merge. Review the ticket branch ${run.branch}, then rerun from it with ${ctx.commands.run}.`);
  }
  setPhase(run, 'publishing');
  const result = await publish({
    mode, git, gh: ghCommand(ctx), branch: run.branch, mainBranch, remote, push, version, tag, ticket,
    // A batch worktree stays on its ticket branch, and main is usually checked out elsewhere.
    checkout: inWorktree ? 'stay' : 'switch',
    gateSummary: `Passed: ${ctx.config.gate.map(({ name }) => name).join(', ')}`,
    logText: logEntry(ctx, version, ticket.id),
  });
  ctx.log(painter(useColor()).ok(result.message));
  // The finished branch waits for a person, so the next ticket starts from main.
  if (mode !== 'merge' && !inWorktree && git('branch', '--show-current') !== mainBranch) git('switch', '--quiet', mainBranch);
}
