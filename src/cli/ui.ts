/** `ui`: serve the board until Ctrl-C. */
import type { Context } from '../context.ts';
import { startUi } from '../ui/server.ts';
import { openFiles } from './open.ts';

export type UiValues = { port?: string; open?: boolean; 'read-only'?: boolean };

export async function uiCommand(ctx: Context, { port, open, 'read-only': readOnly = false }: UiValues): Promise<number> {
  if (port !== undefined && !(/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)) {
    throw new Error(`--port takes a number from 1 to 65535, not "${port}". For example: ${ctx.commands.tickets} ui --port 4747`);
  }
  const ui = await startUi(ctx, { port: port === undefined ? undefined : Number(port), readOnly });
  const stopped = new Promise<void>((resolve) => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => resolve());
  });
  ctx.log(`Board at ${ui.url} \n${readOnly ? 'Read-only.' : 'The address holds a key that lets the page change tickets and start runs, so keep it to yourself.'} This computer only. Ctrl-C stops it.`);
  if (open && openFiles([ui.url]).length) ctx.log(`Couldn't open a browser. Open ${ui.url} yourself.`);
  await stopped;
  await ui.close();
  if (ui.jobs.running()) ctx.log(`${ui.jobs.running()} run(s) started from the page go on without it. See them with ${ctx.commands.tickets} status.`);
  return 0;
}
