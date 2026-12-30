/** `live`: the project's OpenCode server, where live runs are watched, steered and answered. */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { Context } from '../context.ts';
import { answerRun, liveRun } from '../live/answer.ts';
import { pairingCode, stopOrphans } from '../live/run.ts';
import { activeSessions, ensureServer, findServer, ServerBusy, stopServer, type LiveServer } from '../live/server.ts';
import { opencodeEnv } from '../providers/opencode.ts';
import { painter, useColor } from '../style.ts';
import { readTicket } from '../tickets/store.ts';
import { openCommand } from '../open.ts';

export type LiveValues = { start?: boolean; stop?: boolean; force?: boolean; open?: boolean };

const LOOPBACK = /^https?:\/\/(localhost|127\.|\[::1\])/;

async function report(ctx: Context, server: LiveServer): Promise<void> {
  const running = (await activeSessions(server)).length;
  ctx.log(`Live view server: ${server.url} (process ${server.pid}, since ${server.startedAt}), ${running} session${running === 1 ? '' : 's'} running.`);
  const base = ctx.config.agents.opencode.url?.replace(/\/+$/, '');
  if (base && !LOOPBACK.test(base)) {
    ctx.log(`Phone app: open this on the phone, within 5 minutes; it works once:\n  ${base}/auth/connect/${await pairingCode(server)}`);
  } else {
    ctx.log('For the phone app, serve that address on your private network and set agents.opencode.url in factory.config.json to where the phone reaches it.');
  }
  ctx.log(`In a browser: ${ctx.commands.tickets} live --open`);
}

export async function liveCommand(ctx: Context, values: LiveValues): Promise<number> {
  const gitDir = resolve(ctx.root, ctx.git('rev-parse', '--git-common-dir'));
  const command = `${ctx.commands.tickets} live`;
  if (values.stop) {
    try {
      ctx.log(await stopServer({ gitDir, force: values.force }) ? 'Stopped the live view server.' : 'The live view server is not running.');
    } catch (error) {
      if (!(error instanceof ServerBusy)) throw error;
      throw new Error(`${error.message} Wait for them to finish, or stop them with it: ${command} --stop --force`, { cause: error });
    }
    return 0;
  }
  if (values.force) throw new Error(`--force goes with --stop: ${command} --stop --force`);
  const orphans = await stopOrphans({ gitDir });
  if (orphans.length) ctx.log(`Stopped ${orphans.length} session${orphans.length === 1 ? '' : 's'} whose run had ended.`);
  const server = values.start || values.open
    ? await ensureServer({ gitDir, root: ctx.root, port: ctx.config.agents.opencode.port, env: opencodeEnv(ctx.env, '', true) })
    : await findServer({ gitDir });
  if (!server) {
    ctx.log(`The live view server is not running. A live run starts it, or: ${command} --start`);
    return 0;
  }
  if (!values.open) {
    await report(ctx, server);
    return 0;
  }
  const address = `${server.url}/#pair=${await pairingCode(server)}`;
  const [opener, args] = openCommand(address, process.platform, '');
  if (spawnSync(opener, args, { stdio: 'ignore' }).status !== 0) ctx.log(`Open this within 5 minutes; it works once:\n  ${address}`);
  return 0;
}

/** Pass `text` to the ticket's run when it is asking something. False when no run is. */
export async function answerRunning(ctx: Context, given: string, text: string): Promise<boolean> {
  const { id } = readTicket(ctx, given);
  const question = liveRun(ctx, id)?.question;
  if (!question) return false;
  if (!text.trim()) throw new Error(`Say what to answer: ${ctx.commands.tickets} answer ${id} "<text>"`);
  if (!await answerRun(ctx, id, question.id, text)) throw new Error(`Nothing was sent: ${id}'s question was settled meanwhile. See ${ctx.commands.tickets} show ${id}.`);
  ctx.log(painter(useColor()).ok(`Answered ${id}. The run goes on.`));
  return true;
}
