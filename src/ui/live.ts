/**
 * What the board does with a run that can be watched as it works: hand out its address, and pass on an answer to what
 * it asks. The address holds a sign-in, so it is in the one reply that asked for it and nowhere else.
 */
import { resolve } from 'node:path';
import { z } from 'zod';
import { allRuns } from '../cli/status.ts';
import type { Context } from '../context.ts';
import { answerLive, openAddress } from '../live/run.ts';
import { statusData, type RunView } from '../runner-status/status.ts';
import { Refused } from './actions.ts';
import { parsed, type Answer, type Host, type Read } from './host.ts';
import { withoutRoot } from './jobs.ts';

const id = z.string().min(1).max(200);

export const actions = {
  'live-open': z.strictObject({ action: z.literal('live-open'), ticket: id, to: z.enum(['web', 'app']) }),
  'live-answer': z.strictObject({ action: z.literal('live-answer'), ticket: id, question: id, text: z.string().trim().min(1).max(5000) }),
};

/** What the page is told of a run's live side. A run that is over asks nothing and cannot be opened, whatever its status file still says. */
export function liveSide(ctx: Context, { state, live, question }: RunView) {
  if (state !== 'running') return {};
  return {
    ...(live?.session && { live: true }),
    ...(live?.session && question && Array.isArray(question.options) && {
      question: {
        id: question.id, text: withoutRoot(ctx, question.text), askedAt: question.askedAt,
        options: question.options.map(({ value, label, description }) => ({ value, label, ...(description && { description }) })),
      },
    }),
  };
}

const gitDir = (ctx: Context) => resolve(ctx.root, ctx.git('rev-parse', '--git-common-dir'));
const liveRun = (ctx: Context, ticket: string) => statusData(allRuns(ctx)).find((run) => run.ticket === ticket && run.state === 'running' && run.live?.session);

async function open({ ctx, allowHost }: Host, { ticket, to }: z.infer<(typeof actions)['live-open']>): Promise<Answer> {
  const run = liveRun(ctx, ticket);
  if (!run) throw new Refused(`${ticket} has no run to watch right now.`, 404);
  const base = ctx.config.agents.opencode.url;
  // Without it the web address points at the computer of the board, which is not the one this page is on.
  if (to === 'web' && allowHost && !base) {
    throw new Refused('The live view has no address this device can reach. Set "agents": { "opencode": { "url": "https://<name>:<port>" } } in factory.config.json, or "Address of the live view" in Settings: the address your private network or proxy gives it.');
  }
  let found;
  try {
    found = await openAddress({ gitDir: gitDir(ctx), session: run.live!.session, ...(base && { base }) });
  } catch {
    // Its message could hold the address.
    found = undefined;
  }
  if (!found) throw new Refused(`The live view of ${ticket} could not be opened: its server does not answer. See what it says with ${ctx.commands.tickets} live.`);
  return { message: 'Opening the live view.', address: found[to] };
}

const SETTLED = 'Nothing was sent: that question was already settled.';

async function reply({ ctx }: Host, { ticket, question, text }: z.infer<(typeof actions)['live-answer']>): Promise<Answer> {
  const run = liveRun(ctx, ticket);
  if (run?.question?.id !== question) return { message: SETTLED };
  const sent = await answerLive({ gitDir: gitDir(ctx), session: run.live!.session, question, answer: text });
  return { message: sent ? `Answered ${ticket}. The run goes on.` : SETTLED };
}

export async function perform(host: Host, body: unknown): Promise<Answer> {
  const name = (body as { action: keyof typeof actions }).action;
  return name === 'live-open' ? open(host, parsed(actions[name], body)) : reply(host, parsed(actions[name], body));
}

export const reads: Record<string, Read> = {};
