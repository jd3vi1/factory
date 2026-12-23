/**
 * The `afterRelease` checks: slow ones, run on main in a worktree of their own, so they neither hold up the
 * gate nor touch a checkout. A new failure files one bug ticket.
 */
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { Context } from '../context.ts';
import { mainRef } from '../git/branches.ts';
import { gitIn, worktreeDir } from '../git/worktree.ts';
import { versionSourceFor } from '../release/versionSources.ts';
import { ensureIgnored } from '../runner/ignore.ts';
import { writeBoard } from '../tickets/board.ts';
import { isClosed } from '../tickets/queue.ts';
import { vocabulary } from '../tickets/schema.ts';
import { createTicket, loadTickets, ticketPath, updateTicket } from '../tickets/store.ts';

export type CheckResult = { name: string; ok: boolean; log: string; ticket?: string };

export const verifyWorktree = (root: string) => join(dirname(worktreeDir(root)), 'verify-main');

const titleStart = (name: string) => `Check "${name}" fails on main`;

/** What main holds, as the release a person would name. */
function releaseName(ctx: Context): string {
  const { source } = ctx.config.version;
  if (source !== 'none') {
    try {
      return versionSourceFor(source).read(ctx.gitRaw('show', `${mainRef(ctx)}:${source}`));
    } catch {
      // Fall back to the commit.
    }
  }
  return ctx.git('rev-parse', '--short', mainRef(ctx));
}

/** File the failure, unless an open ticket already says this check fails. */
function fileBug(ctx: Context, name: string, command: string[], release: string, log: string): string {
  // An issue's title must not pass for a report already filed.
  const open = loadTickets(ctx).find((ticket) => !isClosed(ctx, ticket) && !(ticket.draft && ticket.source) && ticket.title.startsWith(titleStart(name)));
  if (open) {
    ctx.log(`${open.id} is already open for ${name}; not filed again.`);
    return open.id;
  }
  const { types, priorities, status } = vocabulary(ctx.config);
  const agent = ctx.providers[ctx.config.agents.default]!;
  const created = createTicket(ctx, types.includes('bug') ? 'bug' : types[0]!, priorities[0]!, 'Main checks', `${titleStart(name)} after ${release}`);
  updateTicket(ctx, created.file, () => ({
    status: status.ready,
    what: `The check \`${command.join(' ')}\`, which runs after a release, failed on ${ctx.config.git.main} at ${release}. Its log is ${log}. Find which release broke it and fix it.`,
    criteria: [{ checked: false, text: `\`${command.join(' ')}\` passes on ${ctx.config.git.main}.` }],
    verify: [`${ctx.commands.tickets} verify-main`],
    recommended: { agent: agent.id, model: agent.defaultModel, effort: agent.defaultEffort, why: 'The default agent; revise if the cause is wide.' },
  }));
  writeBoard(ctx);
  ctx.log(`Filed ${ticketPath(ctx, created)}.`);
  return created.id;
}

export function verifyMain(ctx: Context): CheckResult[] {
  const checks = ctx.config.afterRelease;
  if (!checks.length) return [];
  const dir = verifyWorktree(ctx.root);
  const logs = join(ctx.root, ctx.config.paths.runs, 'verify-main');
  ensureIgnored(ctx, join(ctx.root, ctx.config.paths.runs));
  ensureIgnored(ctx, dirname(dir));
  mkdirSync(logs, { recursive: true });
  const release = releaseName(ctx);
  // The folder is the runner's own and detached, so what a last check left in it can go.
  const remove = () => {
    if (existsSync(dir)) ctx.git('worktree', 'remove', '--force', dir);
  };
  remove();
  ctx.git('worktree', 'prune');
  ctx.git('worktree', 'add', '--quiet', '--detach', dir, mainRef(ctx));
  const run = (command: string[], log: string): boolean => {
    const [file, ...args] = command;
    const out = openSync(log, 'w');
    try {
      execFileSync(file!, args, { cwd: dir, env: ctx.env, stdio: ['ignore', out, out], timeout: ctx.config.agents.maxMinutes * 60_000 });
      return true;
    } catch {
      return false;
    } finally {
      closeSync(out);
    }
  };
  try {
    if (ctx.config.install && !run(ctx.config.install, join(logs, 'install.log'))) {
      throw new Error(`The install command failed in ${dir}; see ${relative(ctx.root, join(logs, 'install.log'))}.`);
    }
    return checks.map(({ name, run: command }) => {
      ctx.log(`Checking ${name} on ${ctx.config.git.main} (${gitIn(dir)('rev-parse', '--short', 'HEAD')})…`);
      const log = join(logs, `${name}.log`);
      const ok = run(command, log);
      const shown = relative(ctx.root, log);
      ctx.log(ok ? `${name} passed.` : `${name} failed; see ${shown}.`);
      return { name, ok, log: shown, ...ok ? {} : { ticket: fileBug(ctx, name, command, release, shown) } };
    });
  } finally {
    remove();
  }
}
