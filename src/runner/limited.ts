/**
 * A batch, a list or an unattended run that meets a usage limit: the limited agent's other tickets are left, the
 * rest go on. A run inside the batch worktree is its own process, so it reports the limit to the outer one in a file.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Context } from '../context.ts';
import { mainRef, readTicketBranches } from '../git/branches.ts';
import { PARK_SUBJECT } from '../git/rebase.ts';
import type { Git } from '../git/git.ts';
import { worktreeDirty } from '../git/worktree.ts';
import { agentFor } from '../providers/index.ts';
import type { Ticket } from '../tickets/schema.ts';
import { agentSettings } from './branch.ts';
import { LimitError, resetTime } from './limits.ts';
import type { AgentChoice } from './types.ts';

/** Names the file a run writes its limit to. */
export const LIMIT_REPORT_ENV = 'FACTORY_LIMIT_REPORT';

/** The agents found out of usage, and the tickets left because of it. */
export type Limited = Map<string, { resetsAt: number | null; tickets: string[] }>;

export const outOfUsage = (provider: string, resetsAt: number | null) =>
  `${provider} is out of usage${resetsAt ? ` until ${resetTime(resetsAt)}` : ''}`;

export function noteLimit(limited: Limited, { provider, resetsAt }: { provider: string; resetsAt: number | null }, id: string): void {
  limited.set(provider, { resetsAt, tickets: [...limited.get(provider)?.tickets ?? [], id] });
}

/** Why this ticket is left, noting it, or nothing when its agent can still run. */
export function leftOut(ctx: Context, limited: Limited, ticket: Ticket, choice: AgentChoice): string | undefined {
  if (!limited.size) return undefined;
  const work = readTicketBranches(ctx.git, Object.keys(ctx.providers), ticket.id, ctx.git('rev-parse', mainRef(ctx))).find(({ ahead }) => ahead > 0);
  const { id } = agentFor(agentSettings(ctx), ticket.recommended, choice, work?.provider).provider;
  const found = limited.get(id);
  if (!found || (found.resetsAt !== null && found.resetsAt * 1000 <= Date.now())) return undefined;
  noteLimit(limited, { provider: id, resetsAt: found.resetsAt }, ticket.id);
  return `${ticket.id} skipped: ${outOfUsage(id, found.resetsAt)}.`;
}

/** At the end of a run that otherwise went well: fail it if a limit left tickets behind. */
export function assertNoneLeft(ctx: Context, limited: Limited): void {
  const [first] = limited;
  if (!first) return;
  const left = [...limited].map(([provider, { resetsAt, tickets }]) => `${tickets.join(', ')} (${outOfUsage(provider, resetsAt)})`).join('; ');
  throw new LimitError(first[0], `Left for a usage limit: ${left}. Run them after the reset with ${ctx.commands.run} <id>, or add --wait.`, first[1].resetsAt);
}

export function reportLimit(env: NodeJS.ProcessEnv, error: unknown): void {
  const path = env[LIMIT_REPORT_ENV];
  if (path && error instanceof LimitError) writeFileSync(path, JSON.stringify({ provider: error.provider, resetsAt: error.resetsAt }));
}

/** The limit a run reported, if it did; the file is used up. */
export function takeReport(path: string): { provider: string; resetsAt: number | null } | undefined {
  try {
    const report = JSON.parse(readFileSync(path, 'utf8')) as { provider: string; resetsAt: number | null };
    rmSync(path, { force: true });
    return report;
  } catch {
    return undefined;
  }
}

/** Park a stopped ticket's work on its branch and leave the worktree free for the next one. */
export function setAside(inside: Git): void {
  if (worktreeDirty(inside)) {
    inside('add', '-A');
    inside('-c', 'commit.gpgsign=false', 'commit', '--quiet', '--no-verify', '-m', PARK_SUBJECT);
  }
  inside('switch', '--quiet', '--detach');
}
