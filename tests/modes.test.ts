import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compareUrl, publish, type Command, type PublishOptions } from '../src/release/modes.ts';

let base: string;
let repo: string;
let calls: string[][];

const run = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const git: Command = (...args) => {
  calls.push(args);
  return run(repo, args);
};
const read = (...args: string[]) => run(repo, args).trim();

function commit(file: string, contents = file) {
  writeFileSync(join(repo, file), contents);
  run(repo, ['add', file]);
  run(repo, ['commit', '--quiet', '-m', file]);
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'modes-'));
  repo = join(base, 'repo');
  run(base, ['init', '--quiet', '--bare', '-b', 'main', 'remote.git']);
  run(base, ['init', '--quiet', '-b', 'main', 'repo']);
  for (const [key, value] of [['user.name', 'T'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false'], ['core.hooksPath', '/dev/null']]) run(repo, ['config', key!, value!]);
  run(repo, ['remote', 'add', 'origin', join(base, 'remote.git')]);
  commit('base');
  run(repo, ['push', '--quiet', 'origin', 'main']);
  run(repo, ['switch', '--quiet', '-c', 'agent/T-1']);
  commit('work');
  calls = [];
});
afterEach(() => { rmSync(base, { recursive: true, force: true }); });

const options = (extra: Partial<PublishOptions> = {}): PublishOptions => ({
  mode: 'merge', git, branch: 'agent/T-1', mainBranch: 'main', version: '1.0.1', tag: 'v1.0.1',
  ticket: { id: 'T-1', title: 'Add a button', criteria: [{ text: 'It clicks', checked: true }, { text: 'It glows', checked: false }] },
  ...extra,
});
const remoteRef = (ref: string) => run(join(base, 'remote.git'), ['rev-parse', ref]).trim();

describe('merge mode', () => {
  it('merges with a merge commit, tags and pushes both', async () => {
    const result = await publish(options());
    expect(result).toMatchObject({ merged: true, pushed: true, tag: 'v1.0.1' });
    expect(read('log', '-1', '--format=%s', 'main')).toBe('Merge agent/T-1: 1.0.1');
    expect(read('rev-list', '--parents', '-n1', 'main').split(' ')).toHaveLength(3);
    expect(remoteRef('main')).toBe(read('rev-parse', 'main'));
    expect(remoteRef('v1.0.1')).toBe(read('rev-parse', 'v1.0.1'));
    expect(calls.flat().some((arg) => arg.startsWith('--force'))).toBe(false);
  });

  it('works with no tag, version or remote', async () => {
    run(repo, ['remote', 'remove', 'origin']);
    const result = await publish(options({ tag: undefined, version: undefined }));
    expect(result).toMatchObject({ merged: true, pushed: false });
    expect(read('log', '-1', '--format=%s', 'main')).toBe('Merge agent/T-1: T-1');
    expect(read('tag')).toBe('');
  });

  it('does not push when push is off', async () => {
    const before = remoteRef('main');
    expect((await publish(options({ push: false }))).pushed).toBe(false);
    expect(remoteRef('main')).toBe(before);
  });

  it('can move main without leaving the ticket branch', async () => {
    await publish(options({ checkout: 'stay' }));
    expect(read('branch', '--show-current')).toBe('agent/T-1');
    expect(read('log', '-1', '--format=%s', 'main')).toBe('Merge agent/T-1: 1.0.1');
  });

  it('merges in the worktree that has main checked out', async () => {
    run(repo, ['worktree', 'add', '--quiet', join(base, 'main-tree'), 'main']);
    await publish(options());
    expect(run(join(base, 'main-tree'), ['status', '--porcelain']).trim()).toBe('');
    expect(run(join(base, 'main-tree'), ['log', '-1', '--format=%s']).trim()).toBe('Merge agent/T-1: 1.0.1');
  });

  it('gives the exact retry command when the push fails, and the command works', async () => {
    run(repo, ['remote', 'set-url', 'origin', join(base, 'gone.git')]);
    const error = await publish(options()).then(() => undefined, (e: Error) => e);
    const retry = 'git push --atomic origin refs/heads/main refs/tags/v1.0.1';
    expect(error?.message).toContain(`Retry with: ${retry}`);
    run(repo, ['remote', 'set-url', 'origin', join(base, 'remote.git')]);
    run(repo, retry.split(' ').slice(1));
    expect(remoteRef('v1.0.1')).toBe(read('rev-parse', 'v1.0.1'));
  });

  it('refuses a used tag and a branch behind main', async () => {
    run(repo, ['tag', 'v1.0.1']);
    await expect(publish(options())).rejects.toThrow(/already exists/);
    run(repo, ['switch', '--quiet', 'main']);
    commit('other');
    await expect(publish(options({ tag: undefined }))).rejects.toThrow(/git rebase main/);
  });

  it('refuses a dirty checkout and leaves it as found', async () => {
    writeFileSync(join(repo, 'work'), 'changed');
    await expect(publish(options())).rejects.toThrow(/uncommitted changes/);
    expect(read('branch', '--show-current')).toBe('agent/T-1');
    expect(read('status', '--porcelain')).toBe('M work');
  });

  it('switches back when the merge itself fails', async () => {
    const failing: Command = (...args) => {
      if (args[0] === 'merge' && args[1] === '--no-ff') throw new Error('hook said no');
      return git(...args);
    };
    await expect(publish(options({ git: failing }))).rejects.toThrow(/hook said no[\s\S]*git merge --no-ff agent\/T-1/);
    expect(read('branch', '--show-current')).toBe('agent/T-1');
  });
});

describe('pr mode', () => {
  let ghCalls: string[][];
  const ghWith = (listed: string, output = 'Creating…\nhttps://github.com/o/r/pull/7\n'): Command => {
    ghCalls = [];
    return (...args) => {
      ghCalls.push(args);
      return args[1] === 'list' ? listed : output;
    };
  };
  const pr = (extra: Partial<PublishOptions>) => publish(options({ mode: 'pr', gateSummary: 'Passed in 3s', logText: 'Built it.', ...extra }));

  it('pushes the branch and opens a pull request', async () => {
    const result = await pr({ gh: ghWith('[]') });
    expect(result).toMatchObject({ merged: false, pushed: true, url: 'https://github.com/o/r/pull/7' });
    expect(remoteRef('agent/T-1')).toBe(read('rev-parse', 'agent/T-1'));
    const create = ghCalls[1]!;
    expect(create.slice(0, 2)).toEqual(['pr', 'create']);
    expect(create[create.indexOf('--title') + 1]).toBe('1.0.1: Add a button');
    const body = create[create.indexOf('--body') + 1]!;
    for (const part of ['Ticket T-1', '- [x] It clicks', '- [ ] It glows', 'Passed in 3s', 'Built it.']) expect(body).toContain(part);
  });

  it('updates the open pull request for the branch', async () => {
    const result = await pr({ gh: ghWith('[{"number":3,"url":"https://github.com/o/r/pull/3"}]') });
    expect(result.url).toBe('https://github.com/o/r/pull/3');
    expect(ghCalls.map((args) => args.slice(0, 3))).toEqual([['pr', 'list', '--head'], ['pr', 'edit', '3']]);
  });

  it('gives the compare step when gh is missing or fails', async () => {
    const url = 'https://github.com/o/r/compare/main...agent/T-1?expand=1';
    const withHost: Command = (...args) => (args[0] === 'remote' && args[1] === 'get-url' ? 'git@github.com:o/r.git' : git(...args));
    expect((await pr({ git: withHost })).message).toContain(url);
    const failing: Command = () => { throw new Error('not logged in'); };
    const result = await pr({ git: withHost, gh: failing });
    expect(result.pushed).toBe(true);
    expect(result.url).toBeUndefined();
    expect(result.message).toContain('not logged in');
    expect(result.message).toContain(url);
  });

  it('never forces a rejected push, and says how to retry', async () => {
    run(repo, ['push', '--quiet', 'origin', 'agent/T-1']);
    run(repo, ['commit', '--quiet', '--amend', '-m', 'rewritten']);
    await expect(pr({ gh: ghWith('[]') })).rejects.toThrow(/git push --set-upstream origin agent\/T-1/);
    expect(ghCalls).toEqual([]);
  });

  it('needs a remote', async () => {
    run(repo, ['remote', 'remove', 'origin']);
    await expect(pr({})).rejects.toThrow(/git remote add origin/);
  });
});

describe('local mode and compare links', () => {
  it('only says how to merge', async () => {
    const result = await publish(options({ mode: 'local' }));
    expect(result).toMatchObject({ merged: false, pushed: false });
    expect(result.message).toContain('git switch main && git merge --no-ff agent/T-1');
    expect(calls).toEqual([]);
  });

  it('reads the usual remote forms and drops credentials', () => {
    for (const remote of ['git@example.com:o/r.git', 'https://user:secret@example.com/o/r', 'ssh://git@example.com:22/o/r.git']) {
      expect(compareUrl(remote, 'main', 'a/b c')).toBe('https://example.com/o/r/compare/main...a/b%20c?expand=1');
    }
    expect(compareUrl('/srv/repo.git', 'main', 'x')).toBeUndefined();
    expect(compareUrl('C:/repo.git', 'main', 'x')).toBeUndefined();
  });
});
