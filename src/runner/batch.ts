/**
 * `--worktree`: the whole batch runs in ONE worktree, ticket after ticket (each merge moves main, so the next
 * ticket's branch starts from the new main). The first ticket that stops ends the batch and keeps the worktree,
 * with its work in it; rerun the same command to resume there. When every ticket is done it is removed.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Context } from '../context.ts';
import { CONFIG_FILE } from '../config/defaults.ts';
import { mainRef, planTicketBranch, readTicketBranches } from '../git/branches.ts';
import { dropBranch, ensureBatchWorktree, enterBranch, gitIn, removeWorktree, worktreeDir, worktreeDirty } from '../git/worktree.ts';
import { agentFor } from '../providers/index.ts';
import { painter, useColor } from '../style.ts';
import { draftMessage } from '../tickets/accept.ts';
import { isClosed, nextTicket } from '../tickets/queue.ts';
import { loadTickets, readTicket } from '../tickets/store.ts';
import type { Ticket } from '../tickets/schema.ts';
import { agentSettings, assertReleasable, readBase } from './branch.ts';
import { ensureIgnored } from './ignore.ts';
import { LIMIT_REPORT_ENV, leftOut, noteLimit, setAside, takeReport, type Limited } from './limited.ts';
import { CLI_PATH } from './reload.ts';
import { logSkip, pendingMessage, pendingReleases, withBranchRecords } from './select.ts';
import { bringMainUpToDate, commitTicketEdits } from './sync.ts';
import type { AgentChoice } from './types.ts';

export const WORKTREE_ENV = 'FACTORY_WORKTREE';

export type BatchOptions = { choice: AgentChoice; retries: number; rerun: boolean; limited?: Limited };

/** The tickets `--epic` would run, in queue order. */
export function batchForEpic(ctx: Context, epic: string): string[] {
  // Closed tickets stay in the list so a dependency that has landed counts as done.
  const all = withBranchRecords(ctx, loadTickets(ctx));
  const batch: string[] = [];
  const skipped = new Set<string>();
  const skip = logSkip(ctx);
  const onSkip = (ticket: Ticket, reason: string) => { if (!skipped.has(ticket.id)) { skipped.add(ticket.id); skip(ticket, reason); } };
  const held = pendingReleases(ctx, all);
  // All of `all` stays in view for dependsOn; what the batch already holds is only passed over.
  const pick = () => nextTicket(ctx, all.filter(({ id }) => !batch.includes(id)), epic, { includeBacklog: true, onSkip, held });
  for (let next = pick(); next; next = pick()) batch.push(next.id);
  return batch;
}

function install(ctx: Context, dir: string): void {
  if (!ctx.config.install) return;
  const [command, ...args] = ctx.config.install;
  try {
    execFileSync(command, args, { cwd: dir, env: ctx.env, stdio: ['ignore', 'inherit', 'inherit'] });
  } catch (error) {
    // Drop the half-made worktree so the next run installs again.
    try { removeWorktree(ctx.git, dir); } catch { /* kept: it holds changes */ }
    throw new Error(`The install command (${ctx.config.install.join(' ')}) failed in ${dir}. Fix "install" in factory.config.json and rerun.`, { cause: error });
  }
}

/** Returns why the batch stopped, or nothing. */
export function runInWorktree(ctx: Context, ids: string[], { choice, retries, rerun, limited = new Map() }: BatchOptions): string | undefined {
  if (!ids.length) return undefined;
  const p = painter(useColor());
  const { git } = ctx;
  const { main: mainBranch } = ctx.config.git;
  const first = ids.map((id) => readTicket(ctx, id)).find((ticket) => !isClosed(ctx, ticket));
  if (!first) {
    ctx.log('All requested tickets are closed.');
    return undefined;
  }
  if (git('branch', '--show-current') === mainBranch && git('status', '--porcelain')) commitTicketEdits(ctx);
  try {
    git('cat-file', '-e', `${mainRef(ctx)}:${CONFIG_FILE}`);
  } catch {
    throw new Error(`${CONFIG_FILE} is not committed on ${mainBranch}, so a worktree would not have it. Commit it, then rerun.`);
  }
  const preferred = worktreeDir(ctx.root);
  ensureIgnored(ctx, dirname(preferred));
  const batch = ensureBatchWorktree(git, preferred, git('rev-parse', mainRef(ctx)), first.id,
    Object.keys(ctx.providers).map((provider) => `${provider}/${first.id}`));
  ctx.log(p.dim(`${batch.reused ? 'Resuming in' : 'Created'} ${batch.dir}.`));
  const inside = gitIn(batch.dir);
  if (!batch.reused) install(ctx, batch.dir);
  for (const [index, id] of ids.entries()) {
    const ticket = readTicket(ctx, id);
    if (isClosed(ctx, ticket)) { ctx.log(p.dim(`${ticket.id} is ${ticket.status}; skipped.`)); continue; }
    if (ticket.draft) { ctx.log(p.dim(draftMessage(ctx, ticket.id))); continue; }
    const waiting = pendingReleases(ctx, [ticket]).get(ticket.id);
    if (waiting) { ctx.log(p.dim(pendingMessage(ctx, ticket.id, waiting))); continue; }
    const left = leftOut(ctx, limited, ticket, choice);
    if (left) { ctx.log(p.dim(left)); continue; }
    ctx.log(p.dim(`Ticket ${ticket.id} (${index + 1} of ${ids.length}).`));
    const report = join(tmpdir(), `factory-limit-${process.pid}-${ticket.id}.json`);
    try {
      bringMainUpToDate(ctx);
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
      enterBranch(inside, plan.branch, base.sha, plan.action === 'resume');
      if (!existsSync(join(batch.dir, CONFIG_FILE))) throw new Error(`${plan.branch} has no ${CONFIG_FILE}. Rebase it onto ${mainBranch}, then rerun.`);
      const args = [...process.execArgv, CLI_PATH, 'run', ticket.id, '--retries', String(retries)];
      if (choice.provider) args.push('--provider', choice.provider);
      if (choice.model) args.push('--model', choice.model);
      if (choice.effort) args.push('--effort', choice.effort);
      if (rerun) args.push('--rerun');
      if (ctx.config.agents.limits.wait) args.push('--wait');
      // Its output says why it stopped.
      execFileSync(process.execPath, args, { cwd: batch.dir, stdio: 'inherit', env: { ...ctx.env, [WORKTREE_ENV]: '1', [LIMIT_REPORT_ENV]: report } });
      // Only a merged branch can go; in pr and local mode it is the release.
      if (ctx.config.git.mode === 'merge') dropBranch(inside, plan.branch);
      else inside('switch', '--quiet', '--detach');
    } catch (error) {
      const hit = takeReport(report);
      if (hit) {
        noteLimit(limited, hit, ticket.id);
        setAside(inside);
        continue;
      }
      ctx.log(p.fail((error as { status?: number }).status === undefined ? (error as Error).message : `${ticket.id} did not finish.`));
      return `${ticket.id} stopped the batch; ${batch.dir} is kept with its work. Rerun the same command to resume there.`;
    }
  }
  removeWorktree(git, batch.dir);
  ctx.log(p.ok(`Removed ${batch.dir}.`));
  return undefined;
}
