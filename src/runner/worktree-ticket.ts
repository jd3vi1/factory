/** What a ticket's worktree needs before the runner starts in it: the dependencies and the right branch. */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { Context } from '../context.ts';
import { CONFIG_FILE } from '../config/defaults.ts';
import { planTicketBranch, readTicketBranches } from '../git/branches.ts';
import { worktreeOf } from '../git/rebase.ts';
import { enterBranch, gitIn, removeWorktree, worktreeDirty } from '../git/worktree.ts';
import { agentFor } from '../providers/index.ts';
import type { Ticket } from '../tickets/schema.ts';
import { agentSettings, assertReleasable, readBase } from './branch.ts';
import type { AgentChoice } from './types.ts';

/** Call `onLine` for each line a child prints; resolves with its exit code once both streams are read. */
export function lines(child: ChildProcess, onLine: (line: string) => void): Promise<number | null> {
  const drained = [child.stdout, child.stderr].filter((stream) => stream !== null).map((stream) => new Promise<void>((done) => {
    createInterface({ input: stream, crlfDelay: Infinity }).on('line', onLine).once('close', done);
  }));
  return new Promise((done, fail) => {
    child.once('error', fail);
    child.once('close', (code) => { void Promise.all(drained).then(() => done(code)); });
  });
}

/** Run the install command once in a worktree; a mark in its Git folder says it is done. */
export async function installOnce(
  ctx: Context, dir: string, env: NodeJS.ProcessEnv, onLine: (line: string) => void, track: (child: ChildProcess) => void = () => {},
): Promise<void> {
  if (!ctx.config.install) return;
  const inside = gitIn(dir);
  const mark = resolve(dir, inside('rev-parse', '--git-path', 'factory-installed'));
  if (existsSync(mark)) return;
  const clean = !worktreeDirty(inside);
  const [command, ...args] = ctx.config.install;
  const child = spawn(command, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  track(child);
  let code: number | null;
  try {
    code = await lines(child, onLine);
  } catch (error) {
    onLine((error as Error).message);
    code = 1;
  }
  if (code !== 0) {
    // Drop the half-made worktree so the next run installs again.
    try { removeWorktree(ctx.git, dir); } catch { /* kept: it holds changes */ }
    throw new Error(`The install command (${ctx.config.install.join(' ')}) failed in ${dir}. Fix "install" in factory.config.json and rerun.`);
  }
  // An install may rewrite tracked files, such as an outdated lock file. That is not a ticket's work.
  if (clean) {
    const rewritten = inside('diff', '--name-only', 'HEAD');
    if (rewritten) {
      onLine(`The install changed ${rewritten.split('\n').join(', ')}; put back as committed.`);
      inside('checkout', '--quiet', 'HEAD', '--', ':/');
    }
  }
  writeFileSync(mark, '');
}

/** Put the worktree on the ticket's branch: the one holding its work, or a new one from main. Returns its name. */
export function branchInWorktree(ctx: Context, dir: string, ticket: Ticket, choice: AgentChoice): string {
  const { git } = ctx;
  const inside = gitIn(dir);
  const base = readBase(ctx);
  assertReleasable(ctx, base);
  const localBranch = worktreeDirty(inside) ? inside('branch', '--show-current') : undefined;
  const branches = readTicketBranches(git, Object.keys(ctx.providers), ticket.id, base.sha);
  const localWork = branches.find(({ name }) => name === localBranch);
  const { provider } = agentFor(agentSettings(ctx), ticket.recommended, choice, localWork?.provider);
  // An interrupted run can hold all of its work in the checkout, with no commits ahead of main.
  if (localWork) localWork.uncommitted = true;
  const plan = planTicketBranch(ctx, branches, `${provider.id}/${ticket.id}`, choice.provider);
  if (plan.action === 'stop') throw new Error(`${ticket.id}: ${plan.message}`);
  const elsewhere = worktreeOf(git, plan.branch);
  if (elsewhere && resolve(elsewhere) !== resolve(dir)) throw new Error(`${ticket.id}: ${plan.branch} is checked out in ${elsewhere}. Run it from there, or switch that checkout off the branch.`);
  enterBranch(inside, plan.branch, base.sha, plan.action === 'resume');
  if (!existsSync(join(dir, CONFIG_FILE))) throw new Error(`${plan.branch} has no ${CONFIG_FILE}. Rebase it onto ${ctx.config.git.main}, then rerun.`);
  return plan.branch;
}
