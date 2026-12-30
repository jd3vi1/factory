/** Releasing around pull requests and remotes that say no, and parallel runs that run short. `gh` is a fake. */
import { chmodSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { uiState } from '../src/state/state.ts';
import type { Summary } from '../src/unattended/summary.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

/** A `gh` that records its arguments and finds no pull request. It goes first on PATH, ahead of any real one. */
function fakeGh(r: Repo) {
  const bin = join(r.root, 'bin');
  const calls = join(r.root, 'gh-calls.jsonl');
  r.write('gh', `#!${process.execPath}
const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
console.log(args[1] === 'list' ? '[]' : 'https://github.com/o/r/pull/1');
`, bin);
  chmodSync(join(bin, 'gh'), 0o755);
  return {
    env: { PATH: `${bin}${delimiter}${process.env.PATH}` },
    /** The description of each pull request opened, by ticket. */
    bodies: () => Object.fromEntries(r.read('gh-calls.jsonl', r.root).trim().split('\n').map((line) => JSON.parse(line) as string[])
      .filter((args) => args[1] === 'create')
      .map((args) => {
        const body = args[args.indexOf('--body') + 1]!;
        return [/Ticket (T-\d+)/.exec(body)![1]!, body];
      })),
  };
}

const afterMerge = { when: 'after-merge' };
const writes = (ids: string[], sleep?: number) => Object.fromEntries(ids.map((id) => [id, [{ write: { [`${id}.txt`]: id }, sleep }]]));
const onMain = (r: Repo, id: string) => JSON.parse(r.git('show', `main:docs/tickets/${id}-sample.json`)) as { status: string; version?: string; unreleased?: boolean };

describe.concurrent('pull requests with release after merge', { timeout: 120_000 }, () => {
  it('puts the log text in the pull request, and releases once it is merged', async () => {
    const r = make({ config: { release: afterMerge, git: { mode: 'pr' } } });
    const gh = fakeGh(r);
    const id = r.ticket(1);
    r.plan(writes([id]));
    const run = await r.cli(['run', id], gh.env);
    expect(run.status, run.out).toBe(0);
    expect(gh.bodies()[id]).toContain(`## Log\n\n- Built: the sample of ${id}.\n- Checked: the gate.`);
    expect(onMain(r, id).status).toBe('ready');
    expect(uiState(r.context()).tickets[0]!.needs).toMatchObject({ kind: 'merge', link: { url: 'https://github.com/o/r/pull/1', label: 'Open the pull request' } });

    r.git('merge', '--no-ff', '-m', 'merged on the host', `stub/${id}`);
    const released = await r.cli(['release'], gh.env);
    expect(released.status, released.out).toBe(0);
    expect(onMain(r, id).version).toBe('1.0.1');
  });

  it('opens one pull request a ticket from a parallel run', async () => {
    const r = make({ config: { release: afterMerge, git: { mode: 'pr' } } });
    const gh = fakeGh(r);
    const ids = [r.ticket(1), r.ticket(2)];
    r.plan(writes(ids, 300));
    const run = await r.cli(['run', '--parallel', '2'], gh.env);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('T-001  finished: finished on stub/T-001');
    for (const id of ids) {
      expect(gh.bodies()[id]).toContain(`- Built: the sample of ${id}.`);
      expect(r.remoteGit('rev-parse', `refs/heads/stub/${id}`)).toBe(r.git('rev-parse', `stub/${id}`));
      r.git('merge', '--no-ff', '-m', `merged ${id}`, `stub/${id}`);
    }
    expect((await r.cli(['release'], gh.env)).status).toBe(0);
    expect(r.git('tag', '--list')).toBe('v1.0.1\nv1.0.2');
  });
});

describe.concurrent('factory release', { timeout: 120_000 }, () => {
  /** One merged ticket that waits for its release. */
  async function merged(options: RepoOptions = {}) {
    const r = make({ ...options, config: { release: afterMerge, ...options.config } });
    const id = r.ticket(1);
    r.plan(writes([id]));
    const run = await r.cli(['run', id]);
    expect(run.status, run.out).toBe(0);
    return { r, id };
  }

  it('leaves doctor content until then, and runs the afterRelease checks', async () => {
    const { r, id } = await merged({ config: { afterRelease: [{ name: 'slow', run: ['node', '-e', "process.exit(require('./package.json').version === '1.0.0' ? 0 : 1)"] }] } });
    const doctor = await r.cli(['doctor']);
    expect(doctor.out).toContain(`1 merged ticket waits for factory release (${id})`);
    expect(doctor.out).not.toContain('is out of date');
    expect(doctor.status, doctor.out).toBe(0);

    const released = await r.cli(['release']);
    expect(released.status, released.out).toBe(1);
    expect(released.out).toContain('slow failed');
    expect(released.out).toContain('Filed docs/tickets/T-002');
  });

  it('keeps the release when the push is rejected, and pushes it on the next call', async () => {
    const { r, id } = await merged();
    r.write('hooks/pre-receive', '#!/bin/sh\nexit 1\n', r.origin);
    chmodSync(join(r.origin, 'hooks/pre-receive'), 0o755);
    const rejected = await r.cli(['release']);
    expect(rejected.status, rejected.out).toBe(1);
    expect(rejected.out).toContain('committed locally, but the push failed');
    expect(rejected.out).toContain('Retry with: git push --atomic origin');
    expect(onMain(r, id).version).toBe('1.0.1');
    expect(r.remoteGit('tag', '--list')).toBe('');

    r.write('hooks/pre-receive', '#!/bin/sh\nexit 0\n', r.origin);
    const again = await r.cli(['release']);
    expect(again.status, again.out).toBe(0);
    expect(r.remoteGit('rev-parse', 'refs/tags/v1.0.1')).toBe(r.git('rev-parse', 'main'));
  });

  it('tags a release that was interrupted before its tag, even with later work on top', async () => {
    const { r } = await merged({ remote: false });
    expect((await r.cli(['release'])).status).toBe(0);
    const release = r.git('rev-parse', 'main');
    r.git('tag', '--delete', 'v1.0.1');
    r.write('later.txt', 'later');
    r.commit('later work');
    const again = await r.cli(['release']);
    expect(again.status, again.out).toBe(0);
    expect(r.git('rev-parse', 'v1.0.1')).toBe(release);
  });

  it('is reported by an unattended run as waiting', async () => {
    const r = make({ config: { release: afterMerge } });
    const id = r.ticket(1);
    r.plan(writes([id]));
    const run = await r.cli(['run', '--unattended']);
    expect(run.status, run.out).toBe(0);
    const summary = JSON.parse((await r.cli(['summary', '--json'])).stdout) as Summary;
    expect(summary.tickets).toMatchObject([{ id, outcome: 'waiting-release' }]);
    const text = (await r.cli(['summary'])).out;
    expect(text).toContain('0 released, 1 merged and waiting for release');
    expect(text).toContain(`- ${id} Sample 1: merged, waiting for release`);
  });
});

describe.concurrent('a parallel run that runs short', { timeout: 120_000 }, () => {
  it('starts nothing more on an agent out of usage, and goes on with the others', async () => {
    const r = make();
    const codex = { agent: 'codex', model: 'sol', why: 'Another agent.' };
    const ids = [r.ticket(1), r.ticket(2), r.ticket(3, { recommended: codex })];
    r.plan({ [ids[0]!]: [{ limit: { resetsInSeconds: 3600 } }] });
    // No codex here (CODEX_BIN names nothing), so its ticket stops, which shows that it was started.
    const run = await r.cli(['run', '--parallel', '1']);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain('T-001  stopped: Stopped at T-001');
    expect(run.out).toMatch(/T-002 {2}not run: stub is out of usage until (\d+ \w+ )?\d\d:\d\d/);
    expect(run.out).toContain('T-003  stopped:');
  });

  it('shares one --budget between its tickets', async () => {
    const r = make({ config: { budget: { assume: 2 } } });
    const ids = [r.ticket(1), r.ticket(2), r.ticket(3)];
    r.plan(writes(ids, 500));
    const run = await r.cli(['run', '--parallel', '3', '--budget', '5']);
    expect(run.status, run.out).toBe(3);
    expect(ids.filter((id) => onMain(r, id).status === 'done')).toHaveLength(2);
    expect(run.out.match(/The budget of \$5\.00 does not cover it/g)!.length).toBeGreaterThan(0);
  });
});
