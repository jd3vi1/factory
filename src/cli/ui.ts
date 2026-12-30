/** `ui`: serve the board until Ctrl-C. */
import { spawn } from 'node:child_process';
import type { Context } from '../context.ts';
import { notifies } from '../notify/send.ts';
import { CLI_PATH } from '../runner/reload.ts';
import { keyFile } from '../ui/key.ts';
import { startUi } from '../ui/server.ts';
import { Updates } from '../ui/update.ts';
import { openFiles } from '../open.ts';

export type UiValues = { port?: string; open?: boolean; 'read-only'?: boolean; 'allow-host'?: string; update?: string };

/**
 * Between a board and the one it starts when the page asks for a restart, never for anyone else: the key, so that the
 * open page stays signed in, and the mark that says there is a parent to ask for the next restart.
 */
const UI_KEY_ENV = 'FACTORY_UI_KEY';
const RESTARTED_ENV = 'FACTORY_UI_RESTARTED';
/** Long enough for the answer to reach the page before the server closes. */
const RESTART_MS = 500;

type Handover = { port: number; key: string | undefined };

/** Read once and forgotten, so that no run and no agent inherits it. */
function take(ctx: Context, name: string): string | undefined {
  const value = ctx.env[name];
  delete ctx.env[name];
  delete process.env[name];
  return value;
}

export async function uiCommand(ctx: Context, { port, open, 'read-only': readOnly = false, 'allow-host': allowHost, update }: UiValues): Promise<number> {
  const handed = take(ctx, UI_KEY_ENV);
  const restarted = take(ctx, RESTARTED_ENV) !== undefined && process.send !== undefined;
  if (port !== undefined && !(/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)) {
    throw new Error(`--port takes a number from 1 to 65535, not "${port}". For example: ${ctx.commands.tickets} ui --port 4747`);
  }
  if (allowHost !== undefined && !/^[a-z\d]([a-z\d.-]*[a-z\d])?(:\d+)?$/i.test(allowHost)) {
    throw new Error(`--allow-host takes the name your proxy serves the board under, without https:// or a path, not "${allowHost}". For example: ${ctx.commands.tickets} ui --allow-host board.example.com`);
  }
  if (update !== undefined && readOnly) throw new Error('--update is for a board that may change things. Leave out --read-only or --update.');
  let again = false;
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => { stop = resolve; });
  const options = {
    port: port === undefined ? undefined : Number(port), readOnly, allowHost: allowHost?.toLowerCase(),
    restart: () => { setTimeout(() => { again = true; stop(); }, RESTART_MS); },
    updates: update === undefined ? undefined : new Updates(update),
    key: handed,
  };
  const ui = await startUi(ctx, options);
  // Ctrl-C reaches a restarted board twice, from the terminal and from its parent: the second must not kill it.
  const signals = ['SIGINT', 'SIGTERM'] as const;
  for (const signal of signals) process[restarted ? 'on' : 'once'](signal, stop);
  ctx.log(`Board at ${ui.url} \n${readOnly ? 'Read-only.' : 'The address holds a key that lets the page change tickets and start runs, so keep it to yourself.'}${allowHost ? '' : ' This computer only.'} Ctrl-C stops it.`);
  if (allowHost) ctx.log(`Point your HTTPS proxy for ${allowHost} at http://127.0.0.1:${ui.port}. ${readOnly ? 'The address holds a key that is needed to look. ' : ''}The key stays the same after a restart; for a new one, delete ${keyFile(ctx, readOnly)} and start again.`);
  if (notifies(ctx)) ctx.log(`Notices are on (notify.on): ${ctx.config.notify.on.join(', ') || 'none'}. Try it with ${ctx.commands.tickets} notify`);
  if (open && openFiles([ui.url]).length) ctx.log(`Couldn't open a browser. Open ${ui.url} yourself.`);
  await stopped;
  for (const signal of signals) process.off(signal, stop);
  await ui.close();
  if (ui.jobs.running()) ctx.log(`${ui.jobs.running()} run(s) started from the page go on without it. See them with ${ctx.commands.tickets} status.`);
  if (!again) return 0;
  const next: Handover = { port: ui.port, key: ui.key };
  if (!restarted) return supervise(ctx, next);
  await new Promise<void>((resolve) => { process.send!(next, () => resolve()); });
  process.disconnect();
  return 0;
}

/** The same command without `--open`, on the port it had. */
export function restartArgs(args: readonly string[], port: number): string[] {
  const kept = args.filter((word, index) => word !== '--open' && word !== '--port' && !word.startsWith('--port=') && args[index - 1] !== '--port');
  return [...kept, `--port=${port}`];
}

/**
 * The first board stays to run the ones after it, one at a time, so restarts never stack up processes. It passes on
 * Ctrl-C and a service's stop, and ends as the last board did. The path is the installed one: an update is picked up.
 */
async function supervise(ctx: Context, first: Handover): Promise<number> {
  let next: Handover | undefined = first;
  let code = 0;
  while (next) {
    const { port, key }: Handover = next;
    next = undefined;
    const child = spawn(process.execPath, [...process.execArgv, CLI_PATH, ...restartArgs(process.argv.slice(2), port)], {
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: { ...ctx.env, [RESTARTED_ENV]: '1', ...key && { [UI_KEY_ENV]: key } },
    });
    const interrupt = () => { child.kill('SIGINT'); };
    const terminate = () => { child.kill('SIGTERM'); };
    process.on('SIGINT', interrupt).on('SIGTERM', terminate);
    child.on('message', (message) => { next = message as Handover; });
    code = await new Promise((resolve) => {
      child.once('error', () => resolve(1));
      child.once('close', (status) => resolve(status ?? 1));
    });
    process.off('SIGINT', interrupt).off('SIGTERM', terminate);
  }
  return code;
}
