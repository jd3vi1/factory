/** What still stops a ticket from reaching the gate. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { isNewestEntry, logEntryUnfinished, logSettings } from '../release/log.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { releasesInRun } from '../release/when.ts';
import { currentVersion } from './prepare.ts';
import { nextPatch } from '../release/versionSources.ts';

const isVersion = (version: string) => {
  try {
    nextPatch(version);
    return true;
  } catch {
    return false;
  }
};

export function releaseGaps(ctx: Context, ticket: Ticket | undefined, baseVersion: string | undefined, needCriteria: boolean): string[] {
  const { status } = vocabulary(ctx.config);
  const version = currentVersion(ctx);
  const gaps: string[] = [];
  if (!ticket || (ticket.status !== status.inProgress && ticket.status !== status.done)) gaps.push(`the ticket must be in progress (it is ${ticket?.status ?? 'missing'})`);
  const open = ticket?.criteria.filter(({ checked }) => !checked) ?? [];
  if (needCriteria && ctx.config.release.requireCriteria && open.length) gaps.push(`${open.length} acceptance criteria are not checked: ${open.map(({ text }) => text).join('; ')}`);
  if (version !== undefined) {
    if (!isVersion(version) || version === baseVersion) gaps.push(`${ctx.config.version.source} needs a new version past ${baseVersion}`);
    if (ticket?.status === status.done && ticket.version !== version) gaps.push(`the ticket is done as ${ticket.version}, not ${version}`);
  }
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
