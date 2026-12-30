/** Looking after the project from the page: its settings, the doctor, what runs cost, and the board's restart and update. */
import { z } from 'zod';
import type { Context } from '../context.ts';
import { loadConfig } from '../config/load.ts';
import type { Check } from '../doctor/doctor.ts';
import { saveSettings, settings } from '../settings/settings.ts';
import { Refused } from './actions.ts';
import { askFactory } from './ask.ts';
import { parsed, type Answer, type Host, type Read } from './host.ts';
import { withoutRoot } from './jobs.ts';
import { usage } from './usage.ts';

const NAMES: Record<string, string> = {
  config: 'Settings file', tickets: 'Tickets', ids: 'Ticket ids', 'id-branches': 'Ids across branches', unreleased: 'Waiting for a release',
  board: 'Ticket list', recommendations: 'Recommended agents', quality: 'Ticket criteria', depends: 'Dependencies', commands: 'Check commands',
  git: 'Git and main branch', 'git-version': 'Git version', 'git-mode': 'Way of merging', release: 'Release setup', ports: 'Ports', managed: 'Guide for agents',
  gitignore: 'Ignored folders', 'opencode-version': 'OpenCode version', 'free-models': 'Free models', worktrees: 'Worktrees', 'stopped-runs': 'Stopped runs',
};

async function doctor(ctx: Context, fix = false): Promise<Check[]> {
  try {
    return await askFactory(ctx, ['doctor', '--json', ...fix ? ['--fix'] : []]) as Check[];
  } catch (error) {
    throw new Error(`The doctor could not run: ${(error as Error).message}\nRun it in a terminal: ${ctx.commands.tickets} doctor`, { cause: error });
  }
}

const fixes = ({ ok, fix }: Check) => !ok && Boolean(fix?.includes('doctor --fix'));

async function health({ ctx }: Host) {
  const checks = await doctor(ctx);
  return {
    checks: checks.map((check) => ({
      name: NAMES[check.id] ?? (check.id.startsWith('agent-') ? `${ctx.providers[check.id.slice(6)]?.name ?? check.id.slice(6)} agent` : check.id),
      state: check.ok ? 'ok' as const : check.level === 'error' ? 'fail' as const : 'warn' as const,
      text: withoutRoot(ctx, check.message),
      fix: check.fix ? withoutRoot(ctx, check.fix) : null,
    })),
    fixable: checks.some(fixes),
  };
}

async function repair({ ctx }: Host): Promise<Answer> {
  const before = ctx.gitRaw('status', '--porcelain');
  const left = (await doctor(ctx, true)).filter((check) => !check.ok);
  const changed = ctx.gitRaw('status', '--porcelain') !== before;
  return { message: `Repaired what could be.${left.length ? ` ${left.length} left to look at.` : ' Everything checks out.'}${changed ? ' Files changed: look with git status, then commit them.' : ''}` };
}

function restart({ ctx, jobs, restart: again }: Host): Answer {
  if (!again) throw new Refused(`This board cannot restart itself. Stop it, then start it with: ${ctx.commands.tickets} ui`);
  const running = jobs.running();
  if (running) throw new Refused(`${running === 1 ? 'A run' : `${running} runs`} started from this board would keep going, but the board could no longer stop it or show its output. Wait for it to end.`);
  try {
    loadConfig(ctx.root);
  } catch (error) {
    throw new Refused(`The board would not start again. ${withoutRoot(ctx, (error as Error).message)}\nFix it, then check with: ${ctx.commands.tickets} doctor`);
  }
  again();
  return { message: 'Restarting the board. This takes a few seconds.' };
}

async function look({ ctx, updates }: Host): Promise<Answer> {
  if (!updates) throw noUpdates(ctx);
  const newer = await updates.look(ctx);
  return { message: newer ? `factory ${newer} is out.` : 'This is the newest factory.' };
}

const noUpdates = (ctx: Context) => new Refused(`This board was not told how to update factory. Start it with: ${ctx.commands.tickets} ui --update '<command with {version}>'`);

function update(host: Host, version: string): Answer {
  const { ctx, updates, jobs } = host;
  if (!updates) throw noUpdates(ctx);
  const { latest, state } = updates.view();
  if (state === 'installing') throw new Refused(`factory ${latest} is being installed already.`);
  // Only what npm said is newest, so the page cannot name anything else.
  if (version !== latest) throw new Refused(latest ? `The newest factory is ${latest} now. Look again.` : 'This is the newest factory.');
  const building = [...new Set(host.state().runs.filter((run) => run.state === 'running').map(({ ticket }) => ticket))];
  if (building.length || jobs.running()) throw new Refused(`${building.join(', ') || 'Something started from this board'} is still running. Update once it has ended.`);
  updates.start(ctx, version, () => { restart(host); });
  return { message: `Installing factory ${version}. The board restarts by itself.` };
}

const schema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('settings'), version: z.string().max(100), changes: z.record(z.string().max(100), z.union([z.null(), z.boolean(), z.number(), z.string().max(20_000), z.array(z.string().max(200)).max(20)])) }),
  z.strictObject({ action: z.literal('doctor-fix') }),
  z.strictObject({ action: z.literal('restart') }),
  z.strictObject({ action: z.literal('update-look') }),
  z.strictObject({ action: z.literal('update'), version: z.string().max(50) }),
]);

export const actions: Record<string, z.ZodType> = { settings: schema, 'doctor-fix': schema, restart: schema, 'update-look': schema, update: schema };
export const reads: Record<string, Read> = { '/api/settings': ({ ctx }) => settings(ctx), '/api/doctor': health, '/api/usage': usage };

export async function perform(host: Host, body: unknown): Promise<Answer> {
  const act = parsed(schema, body);
  if (act.action === 'settings') return saveSettings(host.ctx, act);
  if (act.action === 'update-look') return look(host);
  if (act.action === 'update') return update(host, act.version);
  return act.action === 'doctor-fix' ? repair(host) : restart(host);
}
