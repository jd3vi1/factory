import { afterAll, describe, expect, it } from 'vitest';
import { lockFilesFor, lockWithVersion } from '../src/release/lockFiles.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

const repos: Repo[] = [];
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const npmLock = (version: string) => `${JSON.stringify({
  name: 'app', version, lockfileVersion: 3,
  packages: { '': { name: 'app', version, dependencies: { dep: '^1.0.0' } }, 'node_modules/dep': { version: '1.0.0' } },
}, null, 2)}\n`;

describe('lock files that repeat the version', () => {
  it('updates both places in package-lock.json and no dependency', () => {
    expect(lockWithVersion('package-lock.json', npmLock('1.0.0'), '1.0.1', '')).toBe(npmLock('1.0.1'));
  });

  it('updates the project in uv.lock, not a dependency or another member', () => {
    const lock = (version: string) => `version = 1\n\n[[package]]\nname = "dep"\nversion = "0.1.0"\nsource = { registry = "https://pypi.org/simple" }\n\n[[package]]\nname = "app"\nversion = "${version}"\nsource = { editable = "." }\n\n[[package]]\nname = "member"\nversion = "0.1.0"\nsource = { editable = "libs/member" }\n`;
    expect(lockWithVersion('uv.lock', lock('0.1.0'), '0.1.1', '')).toBe(lock('0.1.1'));
  });

  it('updates the package named in Cargo.toml', () => {
    const lock = (version: string) => `version = 4\n\n[[package]]\nname = "app"\nversion = "${version}"\ndependencies = ["dep"]\n\n[[package]]\nname = "dep"\nversion = "0.1.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`;
    expect(lockWithVersion('Cargo.lock', lock('0.1.0'), '0.1.1', '[package]\nname = "app"\nversion = "0.1.0"\n')).toBe(lock('0.1.1'));
  });

  it('looks beside the version file', () => {
    expect(lockFilesFor('api/pyproject.toml')).toEqual(['api/uv.lock']);
    expect(lockFilesFor('VERSION')).toEqual([]);
  });
});

describe.concurrent('a release in a project with a lock file', () => {
  const lockVersions = (repo: Repo, ref: string) => {
    const lock = JSON.parse(repo.git('show', `${ref}:package-lock.json`)) as { version: string; packages: Record<string, { version: string }> };
    return [lock.version, lock.packages['']!.version, lock.packages['node_modules/dep']!.version];
  };
  const start = (config: Record<string, unknown>) => {
    const repo = tempRepo({ config });
    repos.push(repo);
    repo.write('package-lock.json', npmLock('1.0.0'));
    repo.git('add', '-A');
    repo.git('commit', '-qm', 'Lock file');
    repo.git('push', '-q', 'origin', 'main');
    return repo;
  };

  it('moves the lock during a run', async () => {
    const r = start({});
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'one.txt': '1' } }] });
    const run = await r.cli(['run', id]);
    expect(run.status, run.out).toBe(0);
    expect(lockVersions(r, 'main')).toEqual(['1.0.1', '1.0.1', '1.0.0']);
  });

  it('moves it in factory release, and puts back what an install rewrites in a new worktree', async () => {
    const r = start({ release: { when: 'after-merge' }, install: ['node', '-e', "require('node:fs').appendFileSync('package-lock.json', ' ')"] });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'one.txt': '1' } }] });
    const run = await r.cli(['run', id, '--worktree']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('The install changed package-lock.json; put back as committed.');
    expect(lockVersions(r, 'main')).toEqual(['1.0.0', '1.0.0', '1.0.0']);
    const release = await r.cli(['release']);
    expect(release.status, release.out).toBe(0);
    expect(lockVersions(r, 'main')).toEqual(['1.0.1', '1.0.1', '1.0.0']);
    expect(r.git('status', '--porcelain')).toBe('');
  });
});
