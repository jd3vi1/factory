import { execFileSync } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepared } from '../src/git/prepared.ts';
import { keep, keptAnswer, lasts, remembering } from '../src/git/remembering.ts';
import type { Context } from '../src/context.ts';
import { pendingReleases } from '../src/runner/select.ts';
import { uiState } from '../src/state/state.ts';
import { loadTickets } from '../src/tickets/store.ts';
import { Files } from '../src/ui/files.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

let repo: Repo;
afterEach(() => repo?.done());

const ID = 'a'.repeat(40);
const OTHER = 'b'.repeat(64);

/** Everything a look shows that comes from Git. */
const view = (ctx: Context) => {
  const state = uiState(ctx);
  return { state, files: ['T-001', 'T-002'].map((id) => new Files().list(ctx, id)), pending: [...pendingReleases(ctx, loadTickets(ctx))] };
};

/** The same from modules loaded anew, which have kept nothing. */
async function uncached(ctx: Context) {
  vi.resetModules();
  const { uiState: state } = await import('../src/state/state.ts');
  const { Files: Fresh } = await import('../src/ui/files.ts');
  const { pendingReleases: pending } = await import('../src/runner/select.ts');
  return { state: state(ctx), files: ['T-001', 'T-002'].map((id) => new Fresh().list(ctx, id)), pending: [...pending(ctx, loadTickets(ctx))] };
}

describe('what is kept between looks', () => {
  it('never hides a change made with plain Git', async () => {
    repo = tempRepo({ remote: false, config: { git: { mode: 'local' } }, files: { '.gitignore': '.claude/\n.factory/\n' } });
    repo.ticket(1, { status: 'in-progress' });
    repo.ticket(2);
    repo.ticket(3);
    const wt = join(repo.dir, '.claude', 'worktrees', 'ticket-T-001');
    const file = (id: string, at = repo.dir) => join(at, `docs/tickets/${id}-sample.json`);
    const edit = (id: string, fields: Record<string, unknown>, at = repo.dir) =>
      writeFileSync(file(id, at), `${JSON.stringify({ ...repo.readTicket(id, at), ...fields }, null, 2)}\n`);
    const inWorktree = (...args: string[]) => execFileSync('git', args, { cwd: wt, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const commitThere = (message: string, ...more: string[]) => { inWorktree('add', '-A'); inWorktree('commit', '--quiet', ...more, '-m', message); };

    repo.git('worktree', 'add', '--quiet', '-b', 'stub/T-001', wt);
    edit('T-001', { status: 'needs-human', question: 'Which colour?' }, wt);
    repo.write('shots/one.png', 'one', wt);
    commitThere('work');
    repo.git('switch', '--quiet', '-c', 'stub/T-002');
    edit('T-002', { status: 'done', review: [{ path: 'shots/two.png', what: 'The picture.' }] });
    repo.write('shots/two.png', 'two');
    repo.git('add', '-A');
    repo.git('commit', '--quiet', '-m', 'done');
    repo.git('switch', '--quiet', 'main');

    const warm = repo.context();
    let before = '';
    const check = async (step: string, { changes = true } = {}) => {
      const expected = await uncached(warm);
      expect(view(warm), step).toEqual(expected);
      expect(view(await prepared(warm)), `${step}, asked ahead`).toEqual(expected);
      const now = JSON.stringify(expected);
      // A step that shows nothing new would prove nothing.
      if (changes) expect(now, `${step} shows`).not.toBe(before);
      before = now;
    };
    await check('the start');

    edit('T-003', { title: 'Renamed by hand' });
    await check('a ticket edit on main');
    repo.git('commit', '--quiet', '-am', 'edit');
    await check('a commit on main', { changes: false });
    edit('T-001', { question: 'Which shape?' }, wt);
    await check('an uncommitted edit in the worktree');
    commitThere('shape');
    await check('its commit', { changes: false });
    repo.write('shots/three.png', 'three', wt);
    commitThere('picture');
    await check('a new picture');
    edit('T-001', { question: 'Which size?' }, wt);
    commitThere('size', '--amend');
    await check('an amended commit');
    inWorktree('rebase', '--quiet', 'main');
    await check('a rebase', { changes: false });
    repo.git('worktree', 'remove', '--force', wt);
    await check('the worktree removed', { changes: false });
    repo.git('merge', '--quiet', '--no-ff', '--no-edit', 'stub/T-002');
    await check('a branch merged');
    repo.git('reset', '--quiet', '--hard', 'HEAD~1');
    await check('main moved back');
    repo.git('branch', '--quiet', '-D', 'stub/T-001');
    await check('a branch deleted');
    repo.git('switch', '--quiet', '-c', 'stub/T-001');
    edit('T-001', { status: 'needs-human', question: 'Which sound?' });
    repo.git('commit', '--quiet', '-am', 'again');
    repo.git('switch', '--quiet', 'main');
    await check('recreated at another tip');
    repo.git('pack-refs', '--all');
    repo.git('gc', '--quiet', '--prune=now');
    await check('packed refs and gc', { changes: false });
    repo.git('branch', '--quiet', '-f', 'stub/T-002', 'main');
    await check('a branch forced back to main');
    renameSync(file('T-001'), join(repo.dir, 'docs/tickets/T-001-renamed.json'));
    repo.git('add', '-A');
    repo.git('commit', '--quiet', '-m', 'rename');
    const renamed = await uncached(warm);
    expect(view(warm)).toEqual(renamed);
    expect(JSON.stringify(renamed)).not.toBe(before);
  });

  it('keeps only commands whose every revision is a full commit id', () => {
    for (const args of [
      ['show', `${ID}:docs/a.json`], ['show', `${OTHER}:a`], ['merge-base', ID, OTHER],
      ['diff', '--name-only', '--no-renames', '-z', `${ID}...${OTHER}`], ['diff', '--name-only', `${ID}...${ID}`, '--'],
    ]) expect(lasts(args), args.join(' ')).toBe(true);
    for (const args of [
      ['show', 'main:a'], ['show', `refs/heads/main:a`], ['show', `${ID.slice(0, 12)}:a`], ['show', ID], ['show', '-s', ID], ['show', `${ID}~1:a`],
      ['merge-base', 'main', ID], ['merge-base', '--is-ancestor', ID, ID],
      ['diff', '--name-only', `main...${ID}`], ['diff', '--name-only', ID], ['diff', '--name-only', `${ID}..${ID}`], ['diff', `${ID}...${ID}`],
      ['for-each-ref', 'refs/heads'], ['worktree', 'list'], ['rev-parse', ID], ['-C', 'there', 'show', `${ID}:a`],
    ]) expect(lasts(args), args.join(' ')).toBe(false);
  });

  it('keeps 32 MB at most, the least recently used going first, and nothing over 4 MB', () => {
    const ctx = { root: 'cap' };
    const args = (number: number) => ['show', `${ID}:file-${number}`];
    const large = 'x'.repeat(3 * 1024 * 1024);
    for (let number = 0; number < 10; number++) keep(ctx, args(number), large);
    expect(keptAnswer(ctx, args(0))).toBe(large); // Used again: now the newest.
    keep(ctx, args(10), large);
    expect(keptAnswer(ctx, args(1))).toBeUndefined();
    expect(keptAnswer(ctx, args(0))).toBe(large);
    keep(ctx, args(11), 'x'.repeat(4 * 1024 * 1024 + 1));
    expect(keptAnswer(ctx, args(11))).toBeUndefined();
    keep(ctx, ['show', 'main:a'], 'text');
    expect(keptAnswer(ctx, ['show', 'main:a'])).toBeUndefined();
  });

  it('keeps no failure, and keeps two projects apart', () => {
    let fail = true;
    const project = (root: string) => {
      const run = () => {
        if (fail) throw new Error('not now');
        return `of ${root}\n`;
      };
      return remembering({ root, git: () => run().trim(), gitRaw: run } as unknown as Context);
    };
    const args = ['show', `${ID}:same.json`] as const;
    expect(() => project('one').git(...args)).toThrow('not now');
    fail = false;
    expect(project('one').git(...args)).toBe('of one');
    expect(project('two').git(...args)).toBe('of two');
    expect(project('two').gitRaw(...args)).toBe('of two\n');
  });
});
