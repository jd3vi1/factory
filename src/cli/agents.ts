/** `agents`: how much of each agent's usage is left, and whether it can take work. */
import type { Context } from '../context.ts';
import { resetTime } from '../runner/limits.ts';
import { painter, useColor } from '../style.ts';
import { Agents, type AgentView } from '../usage/agents.ts';

const SAID: Record<AgentView['state'], string> = { ready: 'ready', filling: 'filling up', 'nearly out': 'nearly out', out: 'out of usage', unknown: 'usage not reported', missing: 'not installed' };

export async function agentsCommand(ctx: Context, json: boolean): Promise<number> {
  const found = await new Agents().read(ctx);
  if (json) {
    ctx.log(JSON.stringify(found, null, 2));
    return 0;
  }
  const p = painter(useColor());
  const tone = (state: AgentView['state'], text: string) => (state === 'out' || state === 'nearly out' ? p.fail(text) : state === 'filling' ? p.warn(text) : text);
  ctx.log(found.map(({ id, name, state, from, capturedAt, windows }) => [
    tone(state, `${p.bold(name)} (${id}): ${SAID[state]}`),
    ...windows.map((window) => `  ${window.name}: ${Math.round(window.usedPercent)}% used${window.resetsAt === null ? '' : `, resets ${resetTime(window.resetsAt)}`}`),
    ...from === 'run' ? [p.dim(`  As a run read it at ${capturedAt}.`)] : [],
  ].join('\n')).join('\n'));
  return 0;
}
