/**
 * What the board does with a run that can be watched as it works: hand out its address, and pass on an answer to what
 * it asks. The address holds a sign-in, so it is in the one reply that asked for it and nowhere else.
 */
import { z } from 'zod';
import { answerRun, gitDirOf, liveRun } from '../live/answer.ts';
import { openAddress } from '../live/run.ts';
import { Refused } from './actions.ts';
import { parsed, type Answer, type Host, type Read } from './host.ts';

const id = z.string().min(1).max(200);

export const actions = {
  'live-open': z.strictObject({ action: z.literal('live-open'), ticket: id, to: z.enum(['web', 'app']) }),
  'live-answer': z.strictObject({ action: z.literal('live-answer'), ticket: id, question: id, text: z.string().trim().min(1).max(5000) }),
};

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
    found = await openAddress({ gitDir: gitDirOf(ctx), session: run.live!.session, ...(base && { base }) });
  } catch {
    // Its message could hold the address.
    found = undefined;
  }
  if (!found) throw new Refused(`The live view of ${ticket} could not be opened: its server does not answer. See what it says with ${ctx.commands.tickets} live.`);
  return { message: 'Opening the live view.', address: found[to] };
}

const SETTLED = 'Nothing was sent: that question was already settled.';

async function reply({ ctx }: Host, { ticket, question, text }: z.infer<(typeof actions)['live-answer']>): Promise<Answer> {
  const sent = await answerRun(ctx, ticket, question, text);
  return { message: sent ? `Answered ${ticket}. The run goes on.` : SETTLED };
}

export async function perform(host: Host, body: unknown): Promise<Answer> {
  const name = (body as { action: keyof typeof actions }).action;
  return name === 'live-open' ? open(host, parsed(actions[name], body)) : reply(host, parsed(actions[name], body));
}

export const reads: Record<string, Read> = {};
