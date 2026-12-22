/**
 * The review station (`review.enabled`): after the gate, a fresh session of another agent reads the ticket and
 * the diff and approves or asks for changes. It works on a copy, so it cannot change anything, and a review
 * that does not run never counts as approval.
 */
import { writeFileSync } from 'node:fs';
import type { Context } from '../context.ts';
import { agentFor, type Agent } from '../providers/index.ts';
import { REVIEW_SCHEMA } from '../providers/types.ts';
import { logSettings } from '../release/log.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from '../tickets/board.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { moveTicket } from '../tickets/store.ts';
import { diffPrint } from './approval.ts';
import { runAside } from './aside.ts';
import { recordUsage, type AgentRun } from './attempt.ts';
import { agentSettings } from './branch.ts';
import { parseHandoff } from './handoff.ts';
import { askHuman } from './human.ts';
import { LimitError } from './limits.ts';
import { reload, type TicketRun } from './types.ts';

export const DEFAULT_REVIEWER = 'claude/opus';
/** Longer diffs are cut: the reviewer can read the files itself. */
const DIFF_LIMIT = 60_000;
const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;

export function reviewerFor(ctx: Context): Agent {
  const choice = parseHandoff(ctx.providers, ctx.config.review.agent ?? DEFAULT_REVIEWER);
  return agentFor(agentSettings(ctx), undefined, choice);
}

/** How many times this run has sent changes back to the builder. */
export type Rounds = { sent: number };

/** The diff leaves out the files the runner writes, which hold what the builder claimed, not what it did. */
export function reviewPrompt(ctx: Context, run: TicketRun, ticket: Ticket, gate: string): string {
  const log = logSettings(ctx.config);
  const own = [ctx.config.paths.tickets, ctx.config.paths.board, log?.path, log?.archivePath]
    .filter((path): path is string => Boolean(path)).map((path) => `:(exclude,top,literal)${path}`);
  const range = [run.base.sha, '--', '.', ...own];
  const untracked = ctx.gitRaw('ls-files', '--others', '--exclude-standard', '-z', '--', '.', ...own).split('\0').filter(Boolean);
  const diff = ctx.gitRaw('diff', '--no-color', ...range);
  const images = [...ctx.gitRaw('diff', '--name-only', '--diff-filter=AMR', ...range).split('\n'), ...untracked].filter((path) => IMAGE.test(path));
  return [
    `You are reviewing ticket ${ticket.id}, which another agent built. Judge whether the change meets the criteria and is correct.`,
    'You are read-only: you work in a throwaway copy, and nothing you change is kept.',
    'Return status "approve" when it can be released. Otherwise return "changes" and put what must change in handoff, one point a line. Ask only for what matters: a criterion not met, a bug, or a test the ticket calls for.',
    `${ticket.id} ${ticket.title}\n${ticket.what}`,
    ['Criteria', ...ticket.criteria.map(({ checked, text }) => `- [${checked ? 'x' : ' '}] ${text}`)].join('\n'),
    ticket.scope && `Scope notes\n${ticket.scope}`,
    ticket.answer && `The owner answered "${ticket.question ?? ''}": ${ticket.answer}`,
    `Gate: ${gate}`,
    images.length && `Images changed (open the ones that matter):\n${images.map((path) => `- ${path}`).join('\n')}`,
    untracked.length && `New files (read them; the diff below does not hold them):\n${untracked.map((path) => `- ${path}`).join('\n')}`,
    `Diff against ${ctx.config.git.main}${diff.length > DIFF_LIMIT ? ' (cut; read the files for the rest)' : ''}\n${diff.slice(0, DIFF_LIMIT)}`,
  ].filter(Boolean).join('\n\n');
}

/**
 * Review the gated work. Returns nothing when it is approved (or reviews are off), or what the builder has to
 * change. Past `maxRounds` the ticket goes to a person. Throws, with the ticket open again, when no review happened.
 */
export async function reviewWork(ctx: Context, run: TicketRun, gate: string, rounds: Rounds): Promise<string | undefined> {
  if (!ctx.config.review.enabled) return undefined;
  const p = painter(useColor());
  const { status } = vocabulary(ctx.config);
  const ticket = reload(ctx, run.ticket)!;
  const reopen = () => {
    const current = reload(ctx, run.ticket)!;
    if (current.status === status.done) moveTicket(ctx, current, status.inProgress);
    writeBoard(ctx);
  };
  const fail = (why: string, cause?: unknown): never => {
    reopen();
    throw new Error(`The review of ${ticket.id} did not happen (${why}), so nothing is released. Fix it and rerun with ${ctx.commands.run} ${ticket.id}, or set review.enabled to false.`, { cause });
  };

  let reviewer: Agent;
  let print: string;
  let attempt: AgentRun;
  try {
    reviewer = reviewerFor(ctx);
    ctx.log(`\n${p.bold(`Reviewing ${ticket.id}`)} ${p.dim(`(${reviewer.provider.name}, ${reviewer.model.id}, ${reviewer.effort} effort)`)}`);
    print = diffPrint(ctx, run);
    attempt = await runAside(ctx, run, reviewer, {
      role: 'review', prompt: reviewPrompt(ctx, run, ticket, gate), schema: REVIEW_SCHEMA,
    });
  } catch (error) {
    // A queue sets a ticket stopped by a limit aside and goes on; keep the error's type for it.
    if (error instanceof LimitError) {
      reopen();
      throw error;
    }
    return fail((error as Error).message, error);
  }
  const verdict = attempt.failure ? undefined : attempt.result?.status;
  const notes = attempt.result?.handoff.trim() ?? '';
  const outcome = verdict === 'approve' ? 'Approved' : verdict === 'changes' ? 'Changes requested' : 'Review failed';
  recordUsage(ctx, run, reload(ctx, run.ticket)!, outcome, attempt, {}, {
    agent: reviewer, role: 'review', ...verdict === 'approve' ? { diff: print } : {},
    ...verdict === 'changes' && notes ? { reviewNotes: notes.split('\n').map((line) => line.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean) } : {},
  });
  if (outcome === 'Review failed') return fail(attempt.failure ?? 'the reviewer returned no verdict');
  if (verdict === 'approve') {
    ctx.log(p.ok('Review approved.'));
    return undefined;
  }
  reopen();
  const asked = notes || 'no notes were given';
  const feedback = `A reviewer read your change and asks for these changes. Make them.\n${asked}`;
  writeFileSync(run.files.failure, feedback); // A rerun starts from it too.
  if (rounds.sent >= ctx.config.review.maxRounds) {
    const times = rounds.sent === 1 ? 'once' : `${rounds.sent} times`;
    askHuman(ctx, run, `The reviewer asks for changes${rounds.sent ? ` again, after they went back to the builder ${times}` : ''}: ${asked.replace(/\s+/g, ' ')} What should happen?`);
  }
  rounds.sent++;
  ctx.log(p.fail(`The reviewer asks for changes:\n${asked}`));
  return feedback;
}
