/** `draft`: hand the arguments to the drafter. */
import type { Context } from '../context.ts';
import { draftTicket } from '../draft/draft.ts';

export type DraftValues = { agent?: string; epic?: string; type?: string; edit?: string };

export async function draftCommand(ctx: Context, args: string[], { agent, epic, type, edit }: DraftValues): Promise<void> {
  await draftTicket(ctx, { text: args.join(' '), agent, epic, type, edit });
}
