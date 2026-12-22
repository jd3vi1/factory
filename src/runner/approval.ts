/**
 * A review approves a change, not a moment: its record keeps a print of the ticket's own diff. A rebase that
 * leaves that diff the same keeps the approval; anything else needs another review before the release.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Context } from '../context.ts';
import { logSettings } from '../release/log.ts';
import { onlyVersion } from './protected.ts';
import { reload, type TicketRun } from './types.ts';

/** A hash of what the checkout changes against the run's base, without the files the runner writes. */
export function diffPrint(ctx: Context, run: TicketRun): string {
  const scratch = mkdtempSync(join(tmpdir(), 'factory-print-'));
  try {
    const index = join(scratch, 'index');
    const real = resolve(ctx.root, ctx.git('rev-parse', '--git-path', 'index'));
    if (existsSync(real)) copyFileSync(real, index);
    const git = (...args: string[]) => execFileSync('git', args, {
      cwd: ctx.root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...ctx.env, GIT_INDEX_FILE: index },
    });
    git('add', '-A');
    const log = logSettings(ctx.config);
    const own = [ctx.config.paths.tickets, ctx.config.paths.board, log?.path, log?.archivePath]
      .filter((path): path is string => Boolean(path)).map((path) => `:(exclude,top,literal)${path}`);
    const { source } = ctx.config.version;
    const hash = createHash('sha256');
    for (const path of git('diff', '--cached', '--name-only', '--no-renames', '-z', run.base.sha, '--', '.', ...own).split('\0').filter(Boolean)) {
      const versioned = path === source;
      if (versioned && onlyVersion(ctx, path, run.base.sha, git('show', `:${path}`))) continue;
      const diff = git('diff', '--cached', '--no-renames', '--binary', run.base.sha, '--', `:(top,literal)${path}`);
      // Where the lines sit, and the blobs they came from, change with main; what was changed does not.
      hash.update(diff.split('\n')
        .filter((line) => !line.startsWith('index ') && !(versioned && /version/i.test(line)))
        .map((line) => (line.startsWith('@@') ? '@@' : line)).join('\n'));
    }
    return hash.digest('hex').slice(0, 16);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Whether the latest approval on the ticket covers what would be released now. */
export function approvalStands(ctx: Context, run: TicketRun): boolean {
  const approved = reload(ctx, run.ticket)?.agentUsage?.filter(({ role, outcome }) => role === 'review' && outcome === 'Approved').at(-1);
  return approved?.diff !== undefined && approved.diff === diffPrint(ctx, run);
}
