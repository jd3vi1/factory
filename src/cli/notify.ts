/** `notify`: send a test notice the way real ones go. */
import type { Context } from '../context.ts';
import { sendTest } from '../notify/send.ts';

export async function notifyCommand(ctx: Context): Promise<number> {
  if (await sendTest(ctx)) ctx.log(`Sent. ${ctx.commands.tickets} ui sends the real ones while it is up.`);
  return 0;
}
