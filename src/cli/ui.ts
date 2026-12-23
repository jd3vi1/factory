/** `ui`: serve the board until Ctrl-C. */
import type { Context } from '../context.ts';
import { notifies } from '../notify/send.ts';
import { keyFile } from '../ui/key.ts';
import { startUi } from '../ui/server.ts';
import { openFiles } from './open.ts';

export type UiValues = { port?: string; open?: boolean; 'read-only'?: boolean; 'allow-host'?: string };

export async function uiCommand(ctx: Context, { port, open, 'read-only': readOnly = false, 'allow-host': allowHost }: UiValues): Promise<number> {
  if (port !== undefined && !(/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)) {
    throw new Error(`--port takes a number from 1 to 65535, not "${port}". For example: ${ctx.commands.tickets} ui --port 4747`);
  }
  if (allowHost !== undefined && !/^[a-z\d]([a-z\d.-]*[a-z\d])?(:\d+)?$/i.test(allowHost)) {
    throw new Error(`--allow-host takes the name your proxy serves the board under, without https:// or a path, not "${allowHost}". For example: ${ctx.commands.tickets} ui --allow-host board.example.com`);
  }
  const ui = await startUi(ctx, { port: port === undefined ? undefined : Number(port), readOnly, allowHost: allowHost?.toLowerCase() });
  const stopped = new Promise<void>((resolve) => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => resolve());
  });
  ctx.log(`Board at ${ui.url} \n${readOnly ? 'Read-only.' : 'The address holds a key that lets the page change tickets and start runs, so keep it to yourself.'}${allowHost ? '' : ' This computer only.'} Ctrl-C stops it.`);
  if (allowHost) ctx.log(`Point your HTTPS proxy for ${allowHost} at http://127.0.0.1:${ui.port}. ${readOnly ? 'The address holds a key that is needed to look. ' : ''}The key stays the same after a restart; for a new one, delete ${keyFile(ctx, readOnly)} and start again.`);
  if (notifies(ctx)) ctx.log(`Notices are on: you hear when an agent runs out of usage and when it can work again. Try it with ${ctx.commands.tickets} notify`);
  if (open && openFiles([ui.url]).length) ctx.log(`Couldn't open a browser. Open ${ui.url} yourself.`);
  await stopped;
  await ui.close();
  if (ui.jobs.running()) ctx.log(`${ui.jobs.running()} run(s) started from the page go on without it. See them with ${ctx.commands.tickets} status.`);
  return 0;
}
