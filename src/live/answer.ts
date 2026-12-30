/** Passing an answer to a run that asks something while it works. */
import { resolve } from 'node:path';
import type { Context } from '../context.ts';
import { allRuns } from '../runner-status/all.ts';
import { statusData } from '../runner-status/status.ts';
import { answerLive } from './run.ts';

export const gitDirOf = (ctx: Context) => resolve(ctx.root, ctx.git('rev-parse', '--git-common-dir'));

/** The ticket's run, when it can be watched right now. */
export const liveRun = (ctx: Context, ticket: string) => statusData(allRuns(ctx)).find((run) => run.ticket === ticket && run.state === 'running' && run.live?.session);

/** False when that question was settled meanwhile, and nothing was sent. The name of a choice counts as that choice. */
export async function answerRun(ctx: Context, ticket: string, question: string, answer: string): Promise<boolean> {
  const run = liveRun(ctx, ticket);
  if (run?.question?.id !== question) return false;
  const said = answer.trim(), options = Array.isArray(run.question.options) ? run.question.options : [];
  const choice = options.find(({ value }) => value === said) ?? options.find(({ label }) => label.trim().toLowerCase() === said.toLowerCase());
  return await answerLive({ gitDir: gitDirOf(ctx), session: run.live!.session, question, answer: choice?.value ?? said });
}
