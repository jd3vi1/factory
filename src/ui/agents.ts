/** Each agent's usage limits and whether it can take work, for the page. Asking starts the agents' CLIs, so answers are kept. */
import type { Context } from '../context.ts';
import { isInstalled } from '../providers/index.ts';
import type { Provider } from '../providers/types.ts';
import { recordedLimits } from '../runner/limits.ts';
import type { LimitSnapshot } from '../usage/usage.ts';

export type AgentState = 'ready' | 'filling' | 'nearly out' | 'out' | 'unknown' | 'missing';
export type AgentView = {
  id: string;
  name: string;
  state: AgentState;
  /** `run` when the CLI did not say and an earlier run's reading stands in. */
  from: 'live' | 'run' | null;
  capturedAt: string | null;
  windows: { name: string; usedPercent: number; resetsAt: number | null }[];
};

const KEEP_MS = 5 * 60_000;
/** Even when asked to look again. */
const KEEP_FRESH_MS = 15_000;

/** The windows every model of the agent shares: one model's own limit leaves the others free. */
export const SHARED = ['5h', 'weekly', 'limit'];

export function stateOf({ warnAt, stopAt }: { warnAt: number; stopAt: number }, windows: AgentView['windows']): AgentState {
  const shared = windows.filter(({ name }) => SHARED.includes(name));
  if (!windows.length) return 'unknown';
  const most = Math.max(0, ...shared.map(({ usedPercent }) => usedPercent));
  return most >= 100 ? 'out' : most >= stopAt ? 'nearly out' : most >= warnAt ? 'filling' : 'ready';
}

async function view(ctx: Context, provider: Provider): Promise<AgentView> {
  const { id, name } = provider;
  // A routed agent's usage is still read by its own CLI, where that is installed; without it none is reported.
  if (id !== 'stub' && !isInstalled(provider, ctx.env)) return { id, name, state: 'missing', from: null, capturedAt: null, windows: [] };
  const request = { cwd: ctx.root, env: ctx.env, codexClientName: ctx.config.agents.codexClientName };
  let live: LimitSnapshot | undefined;
  try {
    live = await (provider.readUsage ?? provider.readLimits)?.(request);
  } catch {
    // Shown as not reported.
  }
  const read = live ?? recordedLimits(ctx, id);
  // A window that has reset since says nothing about now.
  const windows = (read?.windows ?? []).filter(({ resetsAt }) => (resetsAt === null ? live : resetsAt * 1000 > Date.now()))
    .map(({ name: window, usedPercent, resetsAt }) => ({ name: window, usedPercent, resetsAt }));
  return { id, name, state: stateOf(ctx.config.agents.limits, windows), from: !windows.length ? null : live ? 'live' : 'run', capturedAt: windows.length ? read!.capturedAt : null, windows };
}

export class Agents {
  private asked = 0;
  private answer: Promise<AgentView[]> | undefined;

  read(ctx: Context, fresh = false): Promise<AgentView[]> {
    if (!this.answer || Date.now() - this.asked > (fresh ? KEEP_FRESH_MS : KEEP_MS)) {
      this.asked = Date.now();
      this.answer = Promise.all(Object.values(ctx.providers).map((provider) => view(ctx, provider)));
    }
    return this.answer;
  }
}
