/** `factory merge`: what a person finished reviewing goes into main. `gh` is a fake. */
import { chmodSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const afterMerge = { when: 'after-merge' };
/** Tickets built one after another, each finished on its own branch from the same main. */
async function finished(options: RepoOptions, ids = [1], env: NodeJS.ProcessEnv = {}) {
  const r = tempRepo(options);
  repos.push(r);
  const made = ids.map((n) => r.ticket(n));
  r.plan(Object.fromEntries(made.map((id) => [id, [{ write: { [`${id}.txt`]: id } }]])));
  for (const id of made) {
    const run = await r.cli(['run', id], env);
    expect(run.status, run.out).toBe(0);
  }
  return { r, ids: made };
}
const status = (r: Repo, id: string) => (JSON.parse(r.git('show', `main:docs/tickets/${id}-sample.json`)) as { status: string }).status;
const worktrees = (r: Repo) => r.git('worktree', 'list', '--porcelain').match(/^worktree /gm)!.length;

describe.concurrent('factory merge', { timeout: 120_000 }, () => {
  it('merges local branches one after another, and leaves no worktree or push behind', async () => {
    const { r, ids } = await finished({ config: { release: afterMerge, git: { mode: 'local' } } }, [1, 2]);
    const before = r.remoteGit('rev-parse', 'main');
    const merge = await r.cli(['merge', ...ids]);
    expect(merge.status, merge.out).toBe(0);
    // The first brought a file to main, so the second is checked together with it.
    expect(merge.out).toContain('running the gate again');
    expect(ids.map((id) => [status(r, id), r.exists(`${id}.txt`)])).toEqual([['done', true], ['done', true]]);
    expect(r.git('status', '--porcelain')).toBe('');
    expect(r.remoteGit('rev-parse', 'main')).toBe(before);
    expect(worktrees(r)).toBe(1);
    const again = await r.cli(['merge', ids[0]!]);
    expect(again.status).toBe(1);
    expect(again.out).toContain('is not finished on a branch that waits to be merged');
  });

  it('releases with --release', async () => {
    const { r, ids } = await finished({ config: { release: afterMerge, git: { mode: 'local' } } });
    const merge = await r.cli(['merge', ...ids, '--release']);
    expect(merge.status, merge.out).toBe(0);
    expect(merge.out).toContain('Released T-001 as 1.0.1');
    expect(r.git('tag', '--list')).toBe('v1.0.1');
  });

  it('numbers a version bumped on the branch after the one main has now', async () => {
    const { r, ids } = await finished({ config: { git: { mode: 'local' } } }, [1, 2]);
    const merge = await r.cli(['merge', ...ids]);
    expect(merge.status, merge.out).toBe(0);
    expect((JSON.parse(r.read('package.json')) as { version: string }).version).toBe('1.0.2');
    expect(r.readTicket('T-002').version).toBe('1.0.2');
  });

  it('commits ticket edits on main first, and refuses other uncommitted changes', async () => {
    const { r, ids } = await finished({ config: { release: afterMerge, git: { mode: 'local' } } });
    const other = r.ticket(9);
    r.tickets('note', other, 'Later.');
    r.write('package.json', '{ "name": "changed", "version": "1.0.0" }\n');
    const main = r.git('rev-parse', 'main');
    const refused = await r.cli(['merge', ...ids]);
    expect(refused.status).toBe(1);
    expect(refused.out).toContain('Uncommitted changes outside the tickets:\n  package.json');
    expect(r.git('rev-parse', 'main')).toBe(main);
    expect(r.read('package.json')).toContain('changed');
    r.git('checkout', '--', 'package.json');
    const merge = await r.cli(['merge', ...ids]);
    expect(merge.status, merge.out).toBe(0);
    expect(r.readTicket(other).notes).toMatchObject([{ text: 'Later.' }]);
  });

  it('leaves main and the branch as they were on a conflict, a failed gate and uncommitted work', async () => {
    const { r, ids: [id] } = await finished({ config: { release: afterMerge, git: { mode: 'local' } } });
    const branch = `stub/${id}`, tip = r.git('rev-parse', branch);
    const refused = async (say: string) => {
      const main = r.git('rev-parse', 'main');
      const merge = await r.cli(['merge', id!]);
      expect(merge.status, merge.out).toBe(1);
      expect(merge.out).toContain(say);
      expect([r.git('rev-parse', 'main'), r.git('rev-parse', branch), worktrees(r), r.git('status', '--porcelain')]).toEqual([main, tip, 1, '']);
    };
    r.write('bad.txt', 'x');
    r.commit('breaks the gate');
    await refused('it fails the gate at check');
    r.git('rm', '--quiet', 'bad.txt');
    r.write(`${id}.txt`, 'another');
    r.commit('the same file');
    await refused('conflicts with main in:');

    const dir = join(r.root, 'other');
    r.git('worktree', 'add', '--quiet', dir, branch);
    r.write(`${id}.txt`, 'unsaved', dir);
    const held = await r.cli(['merge', id!]);
    expect(held.out).toContain('has uncommitted changes');
    expect(r.read(`${id}.txt`, dir)).toBe('unsaved');
  });

  it('merges a pull request with gh, only as it was checked here', async () => {
    const r = tempRepo({ config: { release: afterMerge, git: { mode: 'pr' } } });
    repos.push(r);
    const bin = join(r.root, 'bin');
    // Merges on the remote as the host would, or refuses when told to.
    r.write('gh', `#!${process.execPath}
const { execFileSync } = require('node:child_process'), fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(r.root, 'calls'))}, args.join(' ') + '\\n');
if (args[1] === 'list') console.log('[]');
else if (args[1] !== 'merge') console.log('https://github.com/o/r/pull/1');
else if (process.env.GH_REFUSES) { console.error('Pull request is not mergeable'); process.exit(1); }
else {
  const git = (...rest) => execFileSync('git', ['--git-dir', ${JSON.stringify(r.origin)}, ...rest], { encoding: 'utf8' }).trim();
  git('update-ref', 'refs/heads/main', git('commit-tree', args[2] + '^{tree}', '-p', 'main', '-p', args[2], '-m', 'merged'));
}
`, bin);
    chmodSync(join(bin, 'gh'), 0o755);
    const env = { PATH: `${bin}${delimiter}${process.env.PATH}` };
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'one.txt': '1' } }] });
    expect((await r.cli(['run', id], env)).status).toBe(0);
    const refused = await r.cli(['merge', id], { ...env, GH_REFUSES: '1' });
    expect(refused.status).toBe(1);
    expect(refused.out).toContain('was not merged: Pull request is not mergeable');
    expect(refused.out).toContain('https://github.com/o/r/pull/1');
    expect(status(r, id)).toBe('ready');
    const merge = await r.cli(['merge', id, '--release'], env);
    expect(merge.status, merge.out).toBe(0);
    expect(status(r, id)).toBe('done');
    expect(r.read('calls', r.root)).toContain(`pr merge stub/${id} --merge --match-head-commit ${r.git('rev-parse', `stub/${id}`)}`);
    expect(r.remoteGit('tag', '--list')).toBe('v1.0.1');
  });
});
