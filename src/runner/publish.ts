/** Commit the finished ticket on its branch, merge it into main, tag it and push. */
import type { Context } from '../context.ts';
import { hasRemote, mainRef } from '../git/branches.ts';
import { mergeIntoMain } from '../git/worktree.ts';
import { painter, useColor } from '../style.ts';
import { releaseTag } from './branch.ts';
import { assertRefs } from './build.ts';
import { releaseGaps } from './gaps.ts';
import { gateSummary, gateTicket } from './gate.ts';
import { currentVersion } from './prepare.ts';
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

export function publishTicket(ctx: Context, run: TicketRun, { inWorktree }: { inWorktree: boolean }): void {
  const { git } = ctx;
  const { main: mainBranch, remote, push } = ctx.config.git;
  const { id } = run.ticket;
  const version = currentVersion(ctx);
  const tag = version === undefined ? undefined : releaseTag(ctx, version);
  if (tag && git('tag', '--list', tag)) throw new Error(`Tag ${tag} already exists. Check the version in ${ctx.config.version.source} against git tag.`);
  const message = `Merge ${run.branch}${version === undefined ? '' : `: ${version}`}`;
  const advanced = `${mainBranch} advanced before the merge. Review the ticket branch ${run.branch}, then rerun from it with ${ctx.commands.run}.`;
  if (inWorktree) {
    // This checkout stays on the ticket branch (main is usually checked out elsewhere): merge where main lives.
    if (git('rev-parse', mainRef(ctx)) !== run.base.sha) throw new Error(advanced);
    mergeIntoMain(git, mainBranch, run.branch, message);
  } else {
    git('switch', '--quiet', mainBranch);
    if (git('rev-parse', 'HEAD') !== run.base.sha) throw new Error(advanced);
    git('merge', '--no-ff', '-m', message, run.branch);
  }
  // Tag the merge itself, wherever HEAD is.
  if (tag) git('tag', tag, mainRef(ctx));
  const pushed = push && hasRemote(ctx);
  if (pushed) {
    const args = ['push', '--atomic', remote, mainRef(ctx), ...tag ? [`refs/tags/${tag}`] : []];
    try {
      git(...args);
    } catch (error) {
      throw new Error(`${id} was merged${tag ? ' and tagged' : ''} locally but the push failed. Retry with: git ${args.join(' ')}\n${String((error as { stderr?: string }).stderr ?? '').trim()}`, { cause: error });
    }
  }
  const p = painter(useColor());
  const released = tag ? `as ${p.bold(tag)}` : `into ${mainBranch}`;
  ctx.log(p.ok(`${pushed ? 'Published' : 'Merged'} ${p.bold(id)} ${released}${pushed ? '' : ' (not pushed)'}.`));
}
