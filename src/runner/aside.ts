/**
 * A station that only reads (review, plan) gets its own agent session in a throwaway copy of the checkout, so
 * nothing it changes reaches the person's files. The copy is a detached worktree of a commit that holds the
 * working tree (untracked files included, ignored ones not) and moves no ref. Like a builder's run, it is on
 * the ticket as `Running` from launch, so a session that was stopped is still seen.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { Context } from '../context.ts';
import { hold, SESSION_ENV } from '../budget/session.ts';
import { estimateCost, type RunOutput } from '../providers/types.ts';
import type { Agent } from '../providers/index.ts';
import type { AgentRun } from './attempt.ts';
import { rememberLimits } from './limits.ts';
import { guardRecord, INTERRUPTED, RUNNING, writeRecord } from './record.ts';
import { heartbeat, startStatus } from './status.ts';
import { reload, type TicketRun } from './types.ts';
import type { AgentAttempt } from '../usage/usage.ts';

/** A commit of the working tree, made through a scratch index so the real one is untouched. */
function commitWorkingTree(ctx: Context, scratch: string): string {
  const index = join(scratch, 'index');
  const real = resolve(ctx.root, ctx.git('rev-parse', '--git-path', 'index'));
  if (existsSync(real)) copyFileSync(real, index);
  const env = { ...ctx.env, GIT_INDEX_FILE: index };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ctx.root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('add', '-A');
  return git('commit-tree', git('write-tree'), '-p', 'HEAD', '-m', 'factory: snapshot for a read-only session');
}

const refs = (ctx: Context) => ctx.git('for-each-ref', '--format=%(refname) %(objectname)');

export type Aside = { attempt: AgentRun; /** What the session changed in its copy, all discarded. */ changed: string[] };

/** Run one fresh session of `agent` on a copy of the checkout. Throws when it moved a branch or a tag. */
export async function runAside(
  ctx: Context, run: TicketRun, agent: Agent,
  { prompt, schema, name, phase, role }: { prompt: string; schema: object; name: string; phase: string; role: 'review' | 'plan' },
): Promise<Aside> {
  const { provider, model, effort } = agent;
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'factory-aside-')));
  const dir = join(scratch, 'copy');
  try {
    const schemaPath = join(run.files.logDir, `${name}.schema.json`);
    writeFileSync(schemaPath, JSON.stringify(schema));
    const tracePath = join(run.files.logDir, `${name}.jsonl`);
    const commit = commitWorkingTree(ctx, scratch);
    ctx.git('-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', dir, commit);
    const before = refs(ctx);
    const { maxMinutes, idleMinutes, codexClientName, claude: claudeOptions } = ctx.config.agents;
    const budget = hold(ctx, run.ticket.id, { provider: provider.id, model: model.id, effort });
    const started = Date.now();
    startStatus(ctx, run, phase);
    const ticket = reload(ctx, run.ticket)!;
    const launch = { started, promptBytes: Buffer.byteLength(prompt), trace: relative(ctx.root, tracePath), criteria: ticket.criteria.length };
    const open: AgentAttempt = {
      startedAt: new Date(started).toISOString(), provider: provider.id, agent: provider.name, model: model.id, effort, role,
      outcome: RUNNING, seconds: 0, promptBytes: launch.promptBytes, criteria: launch.criteria, trace: launch.trace, tokens: null, cost: null, pid: process.pid,
    };
    writeRecord(ctx, ticket.file, open);
    const stopped = (stopReason: 'interrupted' | 'cli-error') => writeRecord(ctx, ticket.file, {
      ...open, pid: undefined, outcome: INTERRUPTED, stopReason, partial: true, seconds: Math.round((Date.now() - started) / 1000),
    });
    const release = guardRecord(ctx, () => stopped('interrupted'));
    let output: RunOutput;
    try {
      output = await provider.run({
        cwd: dir, prompt, model, effort, schemaPath, tracePath, timeoutMs: maxMinutes * 60_000, idleMs: idleMinutes * 60_000,
        claudeTools: ['Bash', 'Read'], claudeOptions, codexClientName,
        env: { ...ctx.env, FACTORY_RUN: '1', [SESSION_ENV]: undefined, FACTORY_UNATTENDED: undefined },
        onHeartbeat: ({ lastOutputAt }) => heartbeat(run, lastOutputAt),
      });
    } catch (error) {
      stopped('cli-error');
      throw error;
    } finally {
      release();
    }
    budget?.settle(output.cost ?? estimateCost(output.tokens, model.rates), output.launched);
    rememberLimits(ctx, provider.id, output);
    if (refs(ctx) !== before) {
      stopped('cli-error');
      throw new Error('the session moved a branch or a tag; check git log --all --oneline -5');
    }
    const inside = (...args: string[]) => ctx.git('-C', dir, ...args);
    const changed = inside('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).map((line) => line.replace(/^\s*\S+\s+/, ''));
    if (inside('rev-parse', 'HEAD') !== commit) changed.push('commits');
    return {
      changed,
      attempt: { ...output, ...launch, elapsed: Math.max(0, Math.round((Date.now() - started) / 1000) - (output.sleptSeconds ?? 0)) },
    };
  } finally {
    try { ctx.git('worktree', 'remove', '--force', dir); } catch { /* never added */ }
    rmSync(scratch, { recursive: true, force: true });
  }
}
