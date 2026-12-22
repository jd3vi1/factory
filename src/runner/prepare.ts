/** Release bookkeeping before the agent starts: status, version bump, log entry. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { isBasedOn } from '../git/branches.ts';
import { archiveLog, logSettings, openLogEntry } from '../release/log.ts';
import { nextPatch, versionSourceFor } from '../release/versionSources.ts';
import { releasesInRun } from '../release/when.ts';
import { RESULT_SCHEMA } from '../providers/types.ts';
import { writeBoard } from '../tickets/board.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { moveTicket, today } from '../tickets/store.ts';
import type { TicketRun } from './types.ts';

/** The version the checkout is at, or undefined in a project without versions. */
export function currentVersion(ctx: Context): string | undefined {
  const { source } = ctx.config.version;
  return source === 'none' || !releasesInRun(ctx.config) ? undefined : versionSourceFor(source).read(readFileSync(join(ctx.root, source), 'utf8'));
}

/** Bump the version past main's, open the ticket's log entry and archive old entries. Safe to repeat. */
export function prepareRelease(ctx: Context, ticket: Ticket, baseVersion: string | undefined): string | undefined {
  if (!releasesInRun(ctx.config)) return undefined;
  const { source } = ctx.config.version;
  let version = currentVersion(ctx);
  if (baseVersion !== undefined && version === baseVersion) {
    version = nextPatch(baseVersion);
    const path = join(ctx.root, source);
    writeFileSync(path, versionSourceFor(source).write(readFileSync(path, 'utf8'), version));
  }
  const log = logSettings(ctx.config);
  if (!log) return version;
  const logPath = join(ctx.root, log.path);
  if (!existsSync(logPath)) throw new Error(`${log.path} is missing. Create it with a "## ${log.heading}" heading, or remove paths.log.`);
  const opened = openLogEntry(log, readFileSync(logPath, 'utf8'), version, today(), ticket);
  const archivePath = log.archivePath && join(ctx.root, log.archivePath);
  const archived = archiveLog(log, opened, archivePath && existsSync(archivePath) ? readFileSync(archivePath, 'utf8') : '');
  writeFileSync(logPath, archived.progress);
  if (archivePath && archived.moved) {
    writeFileSync(archivePath, archived.archive);
    ctx.log(`Archived ${archived.moved} old log entries to ${log.archivePath}.`);
  }
  return version;
}

/** Returns the release's version and the last gate failure, so a rerun starts from it. */
export function prepareTicket(ctx: Context, run: TicketRun): { version: string | undefined; feedback: string } {
  const { status } = vocabulary(ctx.config);
  const { ticket } = run;
  if (![status.ready, status.inProgress, status.backlog].includes(ticket.status)) {
    throw new Error(`${ticket.id} has status ${ticket.status}. Move it first: ${ctx.commands.tickets} move ${ticket.id} ${status.ready}`);
  }
  if (!isBasedOn(ctx.git, run.base.sha, run.start)) {
    throw new Error(`${run.branch} still doesn't build on the current ${ctx.config.git.main} commit after the rebase. Check it (git log ${ctx.config.git.main}..${run.branch}) and rerun.`);
  }
  if (ticket.status !== status.inProgress) {
    run.ticket = moveTicket(ctx, ticket, status.inProgress);
    writeBoard(ctx);
  }
  const version = prepareRelease(ctx, run.ticket, run.base.version);
  mkdirSync(run.files.logDir, { recursive: true });
  writeFileSync(run.files.schema, JSON.stringify(RESULT_SCHEMA));
  return { version, feedback: existsSync(run.files.failure) ? readFileSync(run.files.failure, 'utf8') : '' };
}
