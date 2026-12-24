/**
 * `factory merge`: put tickets that are finished on their branches into main, for the person who has looked at them.
 * A pull request is merged by gh. Otherwise the branch is merged here, and as in a run only ever onto the main it was
 * checked against: when main has moved, the branch is rebased and, if more than tickets changed, the gate runs again.
 * The project's own `merge` steps run around either (merge-steps.ts).
 * It forces nothing: a conflict, uncommitted work or a failed gate leaves the branch and main as they were.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createContext, type Context } from '../context.ts';
import { isBasedOn, isTicketEdit, mainRef } from '../git/branches.ts';
import { rebaseOntoMain, worktreeOf } from '../git/rebase.ts';
import { worktreeDir } from '../git/worktree.ts';
import { findExecutable } from '../init/system.ts';
import { withReleaseLock } from '../lock/runner.ts';
import { releaseTag } from '../runner/branch.ts';
import { ensureIgnored } from '../runner/ignore.ts';
import { pendingReleases } from '../runner/select.ts';
import { bringMainUpToDate, commitTicketEdits } from '../runner/sync.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from '../tickets/board.ts';
import { renumberClashes } from '../tickets/renumber.ts';
import { loadTickets, readTicket, updateTicket } from '../tickets/store.ts';
import { latestTickets } from '../unattended/records.ts';
import { checkTogether, install, preparePull, stepsAfter, stepsBefore } from './merge-steps.ts';
import { publish } from './modes.ts';
import { noteMain } from './moves.ts';
import { keptPull, mergesPull } from './pulls.ts';
import { releasesInRun } from './when.ts';

const clean = (ctx: Context) => ctx.git('status', '--porcelain', '--untracked-files=no') === '';

/** The branch on top of main as it is now, checked if main brought more than tickets. Throws with the branch as it was. */
function catchUp(ctx: Context, there: Context, id: string, branch: string, fresh: boolean): void {
  const { git, config } = there;
  const main = git('rev-parse', mainRef(ctx));
  if (isBasedOn(git, main, 'HEAD')) return;
  const tip = git('rev-parse', 'HEAD');
  const news = git('diff', '--name-only', `${git('merge-base', main, tip)}..${main}`).split('\n').filter((path) => path && !isTicketEdit(ctx, path));
  ctx.log(`${config.git.main} has moved since ${id} was built. Rebasing ${branch}${news.length && config.gate.length ? ' and running the gate again' : ''}.`);
  const rebased = rebaseOntoMain(ctx, branch, main);
  if (rebased.action === 'stop') throw new Error(rebased.message);
  try {
    if (rebased.version) updateTicket(there, readTicket(there, id).file, (ticket) => (ticket.version === undefined ? {} : { version: rebased.version }));
    writeBoard(there);
    if (!clean(there)) git('commit', '--quiet', '--all', '-m', `${id}: brought up to date with ${config.git.main}`);
    if (!news.length || !config.gate.length) return;
    if (fresh) install(there);
    checkTogether(ctx, there, id, branch);
  } catch (error) {
    // Nothing of a person's is here: the worktree was clean, and what came since is what this function made.
    git('reset', '--quiet', '--hard', tip);
    throw error;
  }
}

/** Work in the branch's worktree, or in one made for the purpose and taken away after. */
async function onBranch<T>(ctx: Context, id: string, branch: string, work: (there: Context, fresh: boolean) => T | Promise<T>): Promise<T> {
  let dir = worktreeOf(ctx.git, branch);
  const fresh = !dir;
  if (!dir) {
    dir = join(dirname(worktreeDir(ctx.root)), 'merge');
    ensureIgnored(ctx, dirname(dir));
    // Left by a merge that was cut off. Without --force, so it stays if it holds uncommitted work.
    if (existsSync(dir)) ctx.git('worktree', 'remove', dir);
    ctx.git('worktree', 'prune');
    ctx.git('worktree', 'add', '--quiet', dir, branch);
  }
  try {
    const there = createContext(dir, ctx.config, ctx.env);
    if (!clean(there)) throw new Error(`${branch} has uncommitted changes in ${dir}, so ${id} was not merged. Commit them there, then try again: ${ctx.commands.tickets} merge ${id}`);
    return await work(there, fresh);
  } finally {
    // What an install or the gate left behind is the runner's own; the branch holds the work.
    if (fresh && clean(createContext(dir, ctx.config, ctx.env))) ctx.git('worktree', 'remove', '--force', dir);
  }
}

async function mergeHere(ctx: Context, id: string, branch: string): Promise<string> {
  const { main: mainBranch, mode, remote, push } = ctx.config.git;
  const mainDir = worktreeOf(ctx.git, mainBranch);
  if (mainDir) {
    const main = createContext(mainDir, ctx.config, ctx.env);
    if (!clean(main)) commitTicketEdits({ ...main, log: ctx.log });
  }
  return onBranch(ctx, id, branch, async (there, fresh) => {
    const tip = there.git('rev-parse', 'HEAD');
    catchUp(ctx, there, id, branch, fresh);
    if (ctx.config.merge.before.length) {
      try {
        if (fresh) install(there);
        stepsBefore(ctx, there, id);
      } catch (error) {
        there.git('reset', '--quiet', '--hard', tip);
        throw error;
      }
    }
    const ticket = readTicket(there, id);
    const version = releasesInRun(ctx.config) ? ticket.version : undefined;
    try {
      const result = await publish({
        mode: 'merge', git: ctx.git, branch, mainBranch, remote, push: push && mode !== 'local', version, ticket, checkout: 'stay',
        // With git.mode local, tags are the owner's own, as after a merge by hand.
        tag: mode === 'merge' && version !== undefined ? releaseTag(ctx, version) : undefined,
      });
      return result.message;
    } finally {
      // Main may have moved even when the push after it failed.
      noteMain(ctx);
    }
  });
}

/** Seconds between tries: a Git host needs a moment to look at a branch that was just pushed. */
const TRIES = [2, 4, 6, 8];

async function mergePull(ctx: Context, id: string, branch: string): Promise<string> {
  const gh = findExecutable('gh', ctx.root, ctx.env);
  if (!gh) throw new Error(`The gh CLI was not found, so the pull request of ${id} was not merged. Merge it on your Git host, or install gh (https://cli.github.com) and run gh auth login.`);
  const tip = () => ctx.git('rev-parse', `refs/heads/${branch}`);
  const built = tip();
  if (ctx.config.merge.before.length) await onBranch(ctx, id, branch, (there) => preparePull(ctx, there, id, branch));
  // Only what was built and checked here: a commit added since then has to be looked at first.
  const args = ['pr', 'merge', branch, '--merge', '--match-head-commit', tip()];
  const waits = tip() === built ? [] : [...TRIES];
  for (;;) {
    try {
      execFileSync(gh, args, { cwd: ctx.root, env: ctx.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      break;
    } catch (error) {
      const wait = waits.shift();
      if (wait !== undefined) {
        await sleep(wait * 1000);
        continue;
      }
      const { stderr, message } = error as { stderr?: string; message: string };
      throw new Error(`The pull request of ${id} was not merged: ${(stderr ?? '').trim() || message}\nOpen it on your Git host${keptPull(ctx, branch) ? ` (${keptPull(ctx, branch)})` : ''}, or retry with: gh ${args.join(' ')}`, { cause: error });
    }
  }
  bringMainUpToDate(ctx);
  return `Merged the pull request of ${id} into ${ctx.config.git.main}.`;
}

/** Merges each in the order given; one that cannot be merged stops the rest. */
export async function mergeFinished(ctx: Context, ids: readonly string[]): Promise<void> {
  const p = painter(useColor());
  for (const id of ids) {
    await withReleaseLock(ctx, async () => {
      bringMainUpToDate(ctx);
      // Main's own records: a worktree that has the branch checked out would say that it is done.
      const dir = worktreeOf(ctx.git, ctx.config.git.main);
      const branch = pendingReleases(ctx, dir ? loadTickets(createContext(dir, ctx.config, ctx.env)) : latestTickets(ctx)).get(id);
      if (!branch) throw new Error(`${id} is not finished on a branch that waits to be merged. See where it stands with ${ctx.commands.tickets} show ${id}`);
      const pull = mergesPull(ctx, branch);
      ctx.log(p.ok(pull ? await mergePull(ctx, id, branch) : await mergeHere(ctx, id, branch)));
      // A pull request is merged on the host, and main here may hold ticket edits the host does not have.
      renumberClashes(ctx);
      stepsAfter(ctx, id, pull ? `refs/remotes/${ctx.config.git.remote}/${ctx.config.git.main}` : mainRef(ctx));
    });
  }
}
