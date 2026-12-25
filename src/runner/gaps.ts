/** What still stops a ticket from reaching the gate. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { isNewestEntry, logEntryUnfinished, logSettings } from '../release/log.ts';
import { asksForTickets } from '../tickets/proposals.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { releasesInRun } from '../release/when.ts';
import { leftMarkers } from './conflict.ts';
import { currentVersion } from './prepare.ts';
import { mainTicket } from './protected.ts';
import { nextPatch } from '../release/versionSources.ts';

const isVersion = (version: string) => {
  try {
    nextPatch(version);
    return true;
  } catch {
    return false;
  }
};

/** Criteria the run added, removed or reworded, against main's copy of the ticket. Ticking is not a change. */
export function criteriaChanges(ctx: Context, ticket: Ticket, base: string): string | undefined {
  const before = mainTicket(ctx, base, ticket.file)?.criteria.map(({ text }) => text);
  if (!before) return undefined;
  const after = ticket.criteria.map(({ text }) => text);
  const missing = (from: string[], other: string[]) => {
    const rest = [...other];
    return from.filter((text) => {
      const at = rest.indexOf(text);
      if (at >= 0) rest.splice(at, 1);
      return at < 0;
    });
  };
  const gone = missing(before, after);
  const added = missing(after, before);
  if (!gone.length && !added.length) return undefined;
  const list = (label: string, texts: string[]) => (texts.length ? `${label}: ${texts.join('; ')}` : '');
  return `the ticket's criteria differ from ${ctx.config.git.main}'s (${[list('removed', gone), list('added', added)].filter(Boolean).join(' | ')}). Put them back as they are there (git show ${ctx.config.git.main}:${ctx.config.paths.tickets}/${ticket.file}); if the change is wanted, a person commits it on ${ctx.config.git.main}`;
}

export function releaseGaps(ctx: Context, ticket: Ticket | undefined, base: { sha: string; version: string | undefined }, needCriteria: boolean): string[] {
  const baseVersion = base.version;
  const { status } = vocabulary(ctx.config);
  const version = currentVersion(ctx);
  const gaps: string[] = [];
  if (!ticket || (ticket.status !== status.inProgress && ticket.status !== status.done)) gaps.push(`the ticket must be in progress (it is ${ticket?.status ?? 'missing'})`);
  const open = ticket?.criteria.filter(({ checked }) => !checked) ?? [];
  const changed = ticket && criteriaChanges(ctx, ticket, base.sha);
  if (changed) gaps.push(changed);
  if (needCriteria && ctx.config.release.requireCriteria && open.length) gaps.push(`${open.length} acceptance criteria are not checked: ${open.map(({ text }) => text).join('; ')}`);
  if (needCriteria && ticket && !ticket.design && !ticket.proposes && asksForTickets(ticket)) gaps.push('the ticket\'s criteria ask for tickets, so its file needs "proposes" with each of them, or "proposes": [] when none should follow');
  if (version !== undefined) {
    if (!isVersion(version) || version === baseVersion) gaps.push(`${ctx.config.version.source} needs a new version past ${baseVersion}`);
    if (ticket?.status === status.done && ticket.version !== version) gaps.push(`the ticket is done as ${ticket.version}, not ${version}`);
  }
  const marked = leftMarkers(ctx, base.sha);
  if (marked.length) gaps.push(`conflict markers are left in ${marked.join(', ')}`);
  const log = logSettings(ctx.config);
  if (!releasesInRun(ctx.config)) {
    if (log && ticket && !ticket.logText) gaps.push('the ticket file needs "logText": { "built": "…", "checked": "…" } for the release log');
    return gaps;
  }
  if (log && existsSync(join(ctx.root, log.path))) {
    const progress = readFileSync(join(ctx.root, log.path), 'utf8');
    const key = version ?? ticket?.id;
    if (logEntryUnfinished(log, progress)) gaps.push(`the ${log.path} log entry still has TODO lines`);
    else if (key !== undefined && !isNewestEntry(log, progress, key)) gaps.push(`the newest entry in ${log.path} must be "### ${key} — …", at the top of "## ${log.heading}"`);
  }
  return gaps;
}
