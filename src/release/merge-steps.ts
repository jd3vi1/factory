/**
 * The project's own steps around `factory merge`: `merge.before` on the ticket's branch, whose changes go in with it
 * (a version, a changelog), and `merge.after` on the merged main (a tag, an upload). None by default.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createContext, type Context } from '../context.ts';
import { runGate } from '../gate/run.ts';
import { isBasedOn, isTicketEdit, settleTicketFiles } from '../git/branches.ts';
import { worktreeDir } from '../git/worktree.ts';
import { ensureIgnored } from '../runner/ignore.ts';
import { writeBoard } from '../tickets/board.ts';

/** Set for the steps, to the ticket's id, so a script or a Git hook can tell a merge from an agent's run. */
export const MERGE_ENV = 'FACTORY_MERGE';

const lines = (text: string) => text.split('\n').filter(Boolean);
const typed = (command: readonly string[]) => command.map((word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)).join(' ');

export function install(there: Context): void {
  const command = there.config.install;
  if (command) execFileSync(command[0]!, command.slice(1), { cwd: there.root, env: there.env, stdio: 'inherit' });
}

/** The branch and main together have to pass, as neither was checked with the other. */
export function checkTogether(ctx: Context, there: Context, id: string, branch: string): void {
  const { gate: steps, git: { main }, paths } = there.config;
  if (!steps.length) return;
  const logs = join(ctx.root, paths.runs, 'merge');
  ensureIgnored(ctx, join(ctx.root, paths.runs));
  mkdirSync(logs, { recursive: true });
  const gate = runGate(there, join(logs, `${id}.log`));
  if (!gate.ok) throw new Error(`${id} was not merged: together with the newer ${main} it fails the gate at ${gate.step}.\n${gate.excerpt}\nMerge ${main} into ${branch}, fix it there, and try again: git switch ${branch} && git merge ${main}`);
}

/** Run `merge.before` in the branch's worktree and commit what it changed. Throws with the branch as it was. */
export function stepsBefore(ctx: Context, there: Context, id: string): void {
  const { before } = there.config.merge;
  if (!before.length) return;
  const { git } = there;
  const tip = git('rev-parse', 'HEAD');
  const loose = () => lines(git('ls-files', '--others', '--exclude-standard'));
  const had = new Set(loose());
  const made = () => loose().filter((path) => !had.has(path));
  let name = '';
  try {
    for (const step of before) {
      ({ name } = step);
      ctx.log(`Before the merge of ${id}: ${name}.`);
      execFileSync(step.run[0]!, step.run.slice(1), { cwd: there.root, env: { ...there.env, [MERGE_ENV]: id }, stdio: 'inherit' });
    }
    git('add', '--update');
    const added = made();
    if (added.length) git('add', '--', ...added);
    if (git('diff', '--cached', '--name-only')) git('commit', '--quiet', '-m', `${id}: ${before.map((step) => step.name).join(', ')}`);
  } catch (error) {
    // The worktree was clean, so what is undone here is what the steps made. New files stay, for a look.
    git('reset', '--quiet', '--hard', tip);
    throw new Error(`${id} was not merged: the step "${name}" before the merge failed. ${(error as Error).message.split('\n')[0]}\nIt is in "merge.before" of factory.config.json. Fix it, then try again: ${ctx.commands.tickets} merge ${id}`, { cause: error });
  }
}

/**
 * For a pull request: main into its branch, the check of the two together, the steps, and a push of the result.
 * A merge, not a rebase: a pushed branch is never rewritten.
 */
export function preparePull(ctx: Context, there: Context, id: string, branch: string): void {
  const { git, config } = there;
  const { main: mainBranch, remote } = config.git;
  const main = git('rev-parse', `refs/remotes/${remote}/${mainBranch}`);
  const tip = git('rev-parse', 'HEAD');
  const again = `${ctx.commands.tickets} merge ${id}`;
  try {
    let news: string[] = [];
    if (!isBasedOn(git, main, 'HEAD')) {
      news = lines(git('diff', '--name-only', `${git('merge-base', main, tip)}..${main}`)).filter((path) => !isTicketEdit(ctx, path));
      ctx.log(`${mainBranch} has moved since ${id} was built. Merging it into ${branch}${news.length && config.gate.length ? ' and running the gate again' : ''}.`);
      let failed: unknown;
      try { git('merge', '--quiet', '--no-commit', '--no-ff', main); } catch (error) { failed = error; }
      // The board is made from the tickets, so a clash in it is settled by making it again. Tickets are put together field by field.
      const stopped = lines(git('diff', '--name-only', '--diff-filter=U')).length > 0;
      if (stopped) settleTicketFiles(ctx, there.root, git);
      const clash = lines(git('diff', '--name-only', '--diff-filter=U')).filter((path) => path !== config.paths.board);
      if (clash.length || (failed && !stopped)) {
        throw new Error(`${id} was not merged: ${clash.length ? `${branch} conflicts with ${mainBranch} in:\n${clash.map((path) => `  ${path}`).join('\n')}` : (failed as Error).message}\nMerge ${mainBranch} into ${branch} yourself, push it, then try again: git switch ${branch} && git merge ${remote}/${mainBranch}`, { cause: failed });
      }
      writeBoard(there);
      git('add', '--', config.paths.board);
      git('commit', '--quiet', '-m', `Merge ${mainBranch} into ${branch}`);
    }
    install(there);
    if (news.length) checkTogether(ctx, there, id, branch);
    stepsBefore(ctx, there, id);
    if (git('rev-parse', 'HEAD') === tip) return;
    try {
      git('push', '--quiet', remote, `HEAD:refs/heads/${branch}`);
    } catch (error) {
      throw new Error(`${id} was not merged: ${branch} could not be pushed. ${(error as Error).message.trim()}\nWhen someone has added a commit to it, look at that first and pull it, then try again: ${again}`, { cause: error });
    }
  } catch (error) {
    // Nothing of a person's is here: the worktree was clean. This also ends a merge that was stopped.
    git('reset', '--quiet', '--hard', tip);
    throw error;
  }
}

/** Run `merge.after` on `main` (a ref) in a worktree of its own. The merge stands whatever happens here. */
export function stepsAfter(ctx: Context, id: string, main: string): void {
  const { after } = ctx.config.merge;
  if (!after.length) return;
  const dir = join(dirname(worktreeDir(ctx.root)), 'after-merge');
  ensureIgnored(ctx, dirname(dir));
  // The folder is the runner's own and detached, so what an earlier merge left in it can go.
  const remove = () => { if (existsSync(dir)) ctx.git('worktree', 'remove', '--force', dir); };
  let at = -1;
  try {
    remove();
    ctx.git('worktree', 'prune');
    ctx.git('worktree', 'add', '--quiet', '--detach', dir, main);
    const there = createContext(dir, ctx.config, ctx.env);
    install(there);
    for (const [index, { name, run }] of after.entries()) {
      at = index;
      ctx.log(`After the merge of ${id}: ${name}.`);
      execFileSync(run[0]!, run.slice(1), { cwd: dir, env: { ...ctx.env, [MERGE_ENV]: id }, stdio: 'inherit' });
    }
  } catch (error) {
    const left = after.slice(Math.max(at, 0)).map(({ run }) => `  ${typed(run)}`).join('\n');
    throw new Error(`${id} is merged, but ${at < 0 ? 'the steps after it could not start' : `the step "${after[at]!.name}" after it failed`}. ${(error as Error).message.split('\n')[0]}\nRun what is left yourself, on an up-to-date ${ctx.config.git.main}:\n${left}`, { cause: error });
  } finally {
    remove();
  }
}
