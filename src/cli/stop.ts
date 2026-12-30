/** `stop`: end the run of a ticket, wherever it was started. */
import type { Context } from '../context.ts';
import { hasStopped, howEnded, interruptRun } from '../runner/stop.ts';
import { painter, useColor } from '../style.ts';
import { readTicket } from '../tickets/store.ts';

export async function stopCommand(ctx: Context, args: string[]): Promise<number> {
  const p = painter(useColor());
  const results = await Promise.all([...new Set(args.map((arg) => readTicket(ctx, arg).id))].map(async (id) => {
    try {
      const run = interruptRun(ctx, id);
      if (await hasStopped(ctx, id, run)) {
        const ended = howEnded(ctx, id, run);
        if (ended === 'finished' || ended === 'waiting') {
          console.error(p.warn(`${id} was not stopped: its run ${ended === 'finished' ? 'had finished' : 'had ended with something for you'} by then. See ${ctx.commands.tickets} show ${id}.`));
          return false;
        }
        ctx.log(p.ok(`Stopped ${p.bold(id)}. The work so far is kept. Go on with ${p.command(`${ctx.commands.run} ${id}`)}.`));
        return true;
      }
      console.error(p.warn(`${id} was told to stop, but is still ending (process ${run.pid}). See ${ctx.commands.tickets} status.`));
    } catch (error) {
      console.error(p.fail((error as Error).message));
    }
    return false;
  }));
  return results.every(Boolean) ? 0 : 1;
}
