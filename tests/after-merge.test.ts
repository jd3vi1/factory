/** `release.when: after-merge`: runs release nothing, and `factory release` does it once the work is in main. */
import { afterAll, describe, expect, it } from 'vitest';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const release = { when: 'after-merge' };
const version = (repo: Repo, ref = 'main') => (JSON.parse(repo.git('show', `${ref}:package.json`)) as { version: string }).version;
const onMain = (repo: Repo, id: string) => JSON.parse(repo.git('show', `main:docs/tickets/${id}-sample.json`)) as { status: string; version?: string; unreleased?: boolean };

describe.concurrent('release after merge', () => {
  it('releases merged tickets in order, pushes, and does nothing the second time', { timeout: 60_000 }, async () => {
    const r = make({ config: { release } });
    const one = r.ticket(1);
    const two = r.ticket(2);
    r.plan({ [one]: [{ write: { 'one.txt': '1' } }], [two]: [{ write: { 'two.txt': '2' } }] });
    for (const id of [two, one]) {
      const run = await r.cli(['run', id]);
      expect(run.status, run.out).toBe(0);
    }
    expect(version(r)).toBe('1.0.0');
    expect(r.git('tag', '--list')).toBe('');
    expect(r.read('LOG.md')).not.toContain('Ticket: T-');
    expect(onMain(r, one)).toMatchObject({ status: 'done', unreleased: true });
    expect(onMain(r, one).version).toBeUndefined();

    const first = await r.cli(['release']);
    expect(first.status, first.out).toBe(0);
    expect(first.out).toContain('Released T-002 as 1.0.1, tagged v1.0.1.');
    expect(first.out).toContain('Released T-001 as 1.0.2, tagged v1.0.2.');
    expect(onMain(r, two)).toMatchObject({ status: 'done', version: '1.0.1' });
    expect(onMain(r, one).unreleased).toBeUndefined();
    const log = r.read('LOG.md');
    expect(log.indexOf('### 1.0.2 ')).toBeLessThan(log.indexOf('### 1.0.1 '));
    expect(log).toContain('- Built: the sample of T-001.');
    expect(log).toContain('| Version | `1.0.2` |');
    expect(r.git('status', '--porcelain')).toBe('');
    expect(r.remoteGit('rev-parse', 'refs/heads/main')).toBe(r.git('rev-parse', 'main'));
    expect(r.remoteGit('rev-parse', 'refs/tags/v1.0.2')).toBe(r.git('rev-parse', 'main'));

    const head = r.git('rev-parse', 'main');
    const again = await r.cli(['release']);
    expect(again.out).toContain('Nothing to release');
    expect(r.git('rev-parse', 'main')).toBe(head);
  });

  it('takes squash, merge and rebase merges of branches built side by side, without conflicts or a remote', { timeout: 90_000 }, async () => {
    const r = make({ remote: false, config: { release, git: { mode: 'local' } } });
    const ids = [r.ticket(1), r.ticket(2), r.ticket(3)];
    r.plan(Object.fromEntries(ids.map((id) => [id, [{ write: { [`${id}.txt`]: id } }]])));
    for (const id of ids) {
      const run = await r.cli(['run', id]);
      expect(run.status, run.out).toBe(0);
      expect(r.git('branch', '--show-current')).toBe('main');
    }
    r.git('merge', '--squash', 'stub/T-003');
    r.git('commit', '--quiet', '-m', 'squashed');
    r.git('merge', '--no-ff', '-m', 'merged', 'stub/T-001');
    r.git('switch', '--quiet', 'stub/T-002');
    r.git('rebase', '--quiet', 'main');
    r.git('switch', '--quiet', 'main');
    r.git('merge', '--ff-only', '--quiet', 'stub/T-002');
    // Released from another branch: main is checked out nowhere.
    r.git('switch', '--quiet', '-c', 'mine');
    const run = await r.cli(['release']);
    expect(run.status, run.out).toBe(0);
    expect(ids.map((id) => onMain(r, id).version)).toEqual(['1.0.2', '1.0.3', '1.0.1']);
    expect(version(r)).toBe('1.0.3');
    expect(r.git('show', 'main:docs/tickets/BOARD.md')).toContain('1.0.3');
    expect(r.git('branch', '--show-current')).toBe('mine');
    expect(r.git('worktree', 'list').split('\n')).toHaveLength(1);
  });

  it('only closes tickets when the project has no version and no log', async () => {
    const r = make({ remote: false, config: { release, version: undefined, paths: { log: undefined, logArchive: undefined } } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'one.txt': '1' } }] });
    expect((await r.cli(['run', '--once'])).status).toBe(0);
    const run = await r.cli(['release']);
    expect(run.out).toContain('Released T-001.');
    expect(onMain(r, id)).toMatchObject({ status: 'done' });
    expect(onMain(r, id).unreleased).toBeUndefined();
    expect(r.git('tag', '--list')).toBe('');
  });
});
