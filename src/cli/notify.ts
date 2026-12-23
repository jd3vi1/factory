/** `notify`: send a test notice the way real ones go. */
import type { Context } from '../context.ts';
import { notifies, NTFY_URL_ENV, send } from '../notify/send.ts';

export async function notifyCommand(ctx: Context): Promise<number> {
  if (!notifies(ctx)) throw new Error(`Notices are off. Set ${NTFY_URL_ENV} to the address of your ntfy topic, or "notify": { "run": ["<command>"] } in factory.config.json, then run ${ctx.commands.tickets} notify again.`);
  const { sent, errors } = await send(ctx, { event: 'test', title: 'Factory notices work', message: 'You will hear when an agent runs out of usage and when it can work again.' });
  if (errors.length) throw new Error(errors.join('\n'));
  if (sent) ctx.log(`Sent. ${ctx.commands.tickets} ui sends the real ones while it is up.`);
  return 0;
}
