/**
 * `factory release`: what a run leaves undone with `release.when: after-merge`. It takes every ticket that is
 * finished in main and not yet released, in the order they arrived there, and releases them one by one:
 * version, log entry, ticket, board, commit, tag. A second call finds nothing to do.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { hasRemote, mainRef } from '../git/branches.ts';
import { gitIn, gitRawIn } from '../git/git.ts';
import { worktreeOf } from '../git/rebase.ts';
import { withReleaseLock } from '../lock/runner.ts';
import { releaseTag } from '../runner/branch.ts';
import { bringMainUpToDate, commitTicketEdits } from '../runner/sync.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from '../tickets/board.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { loadTickets, ticketNumber, ticketPath, today, updateTicket } from '../tickets/store.ts';
import { archiveLog, logSettings, openLogEntry } from './log.ts';
import { noteMain } from './moves.ts';
import { versionEdits } from './lockFiles.ts';
import { nextPatch, versionSourceFor } from './versionSources.ts';

const TRAILER = 'Factory-Release';

/** Where the ticket's finished state first reached main: its position in main's first-parent history. */
function arrival(ctx: Context, ticket: Ticket): number {
  const path = ticketPath(ctx, ticket);
  let landed: string | undefined;
  // Newest first: go back while the file still said it was waiting.
  for (const commit of ctx.git('log', '--first-parent', '--format=%H', mainRef(ctx), '--', path).split('\n').filter(Boolean)) {
    let waiting = false;
    try {
      waiting = (JSON.parse(ctx.git('show', `${commit}:${path}`)) as { unreleased?: boolean }).unreleased === true;
    } catch {
      // Not there, or not readable, at that commit.
    }
    if (!waiting) break;
    landed = commit;
  }
  return landed ? Number(ctx.git('rev-list', '--first-parent', '--count', landed)) : Number.MAX_SAFE_INTEGER;
}

/** Finished and in main but not released, oldest arrival first. */
function pending(ctx: Context): Ticket[] {
  const { done } = vocabulary(ctx.config).status;
  return loadTickets(ctx)
    .filter((ticket) => ticket.unreleased && ticket.status === done)
    .map((ticket) => ({ ticket, at: arrival(ctx, ticket) }))
    .sort((a, b) => a.at - b.at || ticketNumber(ctx, a.ticket.id) - ticketNumber(ctx, b.ticket.id))
    .map(({ ticket }) => ticket);
}

function releaseOne(ctx: Context, ticket: Ticket): string {
  const { source } = ctx.config.version;
  const log = logSettings(ctx.config);
  const files = new Map<string, string>();
  const read = (path: string) => readFileSync(join(ctx.root, path), 'utf8');
  let version: string | undefined;
  if (source !== 'none') {
    version = nextPatch(versionSourceFor(source).read(read(source)));
    for (const [path, contents] of versionEdits(ctx.root, source, version)) files.set(path, contents);
  }
  const tag = version === undefined ? undefined : releaseTag(ctx, version);
  if (tag && ctx.git('tag', '--list', tag)) throw new Error(`Tag ${tag} already exists, so ${ticket.id} cannot be released as ${version}. Check that ${source} on ${ctx.config.git.main} matches the newest tag.`);
  if (log) {
    if (!existsSync(join(ctx.root, log.path))) throw new Error(`${log.path} is missing. Create it with a "## ${log.heading}" heading, or remove paths.log.`);
    const text = ticket.logText ?? { built: ticket.title, checked: 'not recorded by the run.' };
    const opened = openLogEntry(log, read(log.path), version, today(), ticket, text);
    const archivePath = log.archivePath;
    const archived = archiveLog(log, opened, archivePath && existsSync(join(ctx.root, archivePath)) ? read(archivePath) : '');
    files.set(log.path, archived.progress);
    if (archivePath && archived.moved) files.set(archivePath, archived.archive);
  }
  const paths = [...files.keys(), ticketPath(ctx, ticket), ctx.config.paths.board];
  try {
    for (const [path, contents] of files) writeFileSync(join(ctx.root, path), contents);
    updateTicket(ctx, ticket.file, () => ({ version, unreleased: undefined }));
    writeBoard(ctx);
    ctx.git('add', '--', ...paths);
    ctx.git('commit', '--quiet', '-m', `${version ?? ticket.id}: ${ticket.title}`, '-m', `${TRAILER}: ${ticket.id}`);
  } catch (error) {
    // Put the files back, so the next call starts clean.
    for (const path of paths) {
      try { ctx.git('checkout', '--quiet', 'HEAD', '--', path); } catch { /* new file: left for a person */ }
    }
    throw error;
  }
  if (tag) ctx.git('tag', tag);
  noteMain(ctx);
  return `Released ${ticket.id}${version === undefined ? '' : ` as ${version}`}${tag ? `, tagged ${tag}` : ''}.`;
}

/** A release that stopped between its commit and its tag gets the tag now. */
function repairTag(ctx: Context): void {
  const { source } = ctx.config.version;
  if (source === 'none') return;
  // The newest release commit, which other work may have been merged on top of since.
  const commit = ctx.git('log', '-1', '--first-parent', `--grep=^${TRAILER}: `, '--format=%H', 'HEAD');
  if (!commit) return;
  const tag = releaseTag(ctx, versionSourceFor(source).read(ctx.gitRaw('show', `${commit}:${source}`)));
  if (!ctx.git('tag', '--list', tag)) ctx.git('tag', tag, commit);
}

/** Release commits the remote lacks go up with their tags, when this project's runner pushes at all. */
function push(ctx: Context): void {
  const { main: mainBranch, remote, mode, push: allowed } = ctx.config.git;
  if (!allowed || mode === 'local' || !hasRemote(ctx)) return;
  let range = `refs/remotes/${remote}/${mainBranch}..${mainRef(ctx)}`;
  try { ctx.git('rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${mainBranch}`); } catch { range = mainRef(ctx); }
  const commits = ctx.git('log', `--grep=^${TRAILER}: `, '--format=%H', range).split('\n').filter(Boolean);
  if (!commits.length) return;
  const tags = commits.flatMap((commit) => ctx.git('tag', '--points-at', commit).split('\n').filter(Boolean));
  const args = ['push', '--atomic', remote, `${mainRef(ctx)}`, ...tags.map((tag) => `refs/tags/${tag}`)];
  try {
    ctx.git(...args);
  } catch (error) {
    throw new Error(`The release is committed locally, but the push failed: ${(error as Error).message.trim()}\nRetry with: git ${args.join(' ')}`, { cause: error });
  }
  ctx.log(painter(useColor()).ok(`Pushed ${mainBranch}${tags.length ? ` and ${tags.join(', ')}` : ''} to ${remote}.`));
}

/** Returns how many tickets were released. */
export async function releaseMerged(ctx: Context): Promise<number> {
  let released = 0;
  const p = painter(useColor());
  const { main: mainBranch } = ctx.config.git;
  await withReleaseLock(ctx, () => {
    bringMainUpToDate(ctx);
    // Release where main is checked out; otherwise in a temporary worktree.
    let dir = worktreeOf(ctx.git, mainBranch);
    let temporary: string | undefined;
    if (!dir) {
      temporary = mkdtempSync(join(tmpdir(), 'factory-release-'));
      ctx.git('worktree', 'add', '--quiet', temporary, mainBranch);
      dir = temporary;
    }
    try {
      const there: Context = { ...ctx, root: dir, git: gitIn(dir), gitRaw: gitRawIn(dir) };
      if (there.git('status', '--porcelain', '--untracked-files=no')) commitTicketEdits(there);
      repairTag(there);
      const tickets = pending(there);
      for (const ticket of tickets) {
        ctx.log(p.ok(releaseOne(there, ticket)));
        released++;
      }
      if (!tickets.length) ctx.log(`Nothing to release: no finished ticket in ${mainBranch} is waiting.`);
      push(there);
    } finally {
      if (temporary) {
        try {
          execFileSync('git', ['worktree', 'remove', '--force', temporary], { cwd: ctx.root, stdio: 'ignore' });
        } catch {
          rmSync(temporary, { recursive: true, force: true });
        }
      }
    }
  });
  return released;
}
