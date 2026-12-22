/** Whole runs with the stub agent against a temp repo and a bare remote. */
import { afterAll, describe, expect, it } from 'vitest';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

describe.concurrent('factory run', () => {
  it('builds a ticket, gates it, merges, tags and pushes', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'feature.txt': 'done' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain(`${id} was merged into main and tagged v1.0.1 and pushed to origin.`);
    expect(r.git('branch', '--show-current')).toBe('main');
    expect(r.git('status', '--porcelain')).toBe('');
    expect(r.git('log', '-1', '--format=%s')).toBe('Merge stub/T-001: 1.0.1');
    expect(r.git('log', '-1', '--format=%s', 'stub/T-001')).toBe('1.0.1: Sample 1');
    expect(r.remoteGit('rev-parse', 'refs/heads/main')).toBe(r.git('rev-parse', 'main'));
    expect(r.remoteGit('rev-parse', 'refs/tags/v1.0.1')).toBe(r.git('rev-parse', 'main'));
    expect(r.readTicket(id)).toMatchObject({ status: 'done', version: '1.0.1', agentUsage: [{ outcome: 'Check passed' }] });
    expect(r.read('LOG.md')).toContain('- Built: the sample.');
    expect(r.read('LOG.md')).toContain('| Version | `1.0.1` |');
    // The runner's logs stay out of commits without any .gitignore of the project's.
    expect(r.git('ls-files', '.cache')).toBe('');
    expect((await r.cli(['run', '--once'])).out).toContain('No runnable tickets');
  });

  it('gives a failed gate to a second attempt, which passes', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'bad.txt': 'x' } }, { remove: ['bad.txt'], write: { 'feature.txt': 'y' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('Gate failed at check');
    expect(r.readTicket(id).agentUsage?.map(({ outcome }) => outcome)).toEqual(['Check failed', 'Check passed']);
    expect(r.read('.cache/ticket-runs/T-001/attempt-2.prompt.txt')).toContain('bad.txt is present');
  });

  it('stops when the agent is blocked, and skips the ticket afterwards', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ status: 'blocked', handoff: 'Needs a key.' }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status).toBe(1);
    expect(run.out).toContain('Stopped at T-001 (Needs a key.)');
    expect(r.git('branch', '--show-current')).toBe('stub/T-001');
    expect(r.readTicket(id)).toMatchObject({ status: 'in-progress', agentUsage: [{ outcome: 'Blocked' }] });
    const again = await r.cli(['run', '--once']);
    expect(again.status).toBe(1);
    expect(again.out).toContain('T-001 is still blocked. No agent was run.');
    expect(again.out).toContain('factory run T-001 --rerun');
  });

  it('records a failed CLI and an agent that returns ready with open criteria', async () => {
    const r = make();
    const one = r.ticket(1);
    const two = r.ticket(2);
    r.plan({ [one]: [{ exit: 2 }], [two]: [{ noTick: true, write: { a: 'a' } }, { noTick: true }] });
    expect((await r.cli(['run', one])).out).toContain('Stopped at T-001 (exit 2)');
    r.git('checkout', '--quiet', '--', '.');
    r.git('switch', '--quiet', 'main');
    const run = await r.cli(['run', two]);
    expect(run.out).toContain('acceptance criteria are not checked');
    expect(r.readTicket(two).agentUsage?.map(({ outcome }) => outcome)).toEqual(['Incomplete release', 'Incomplete release']);
  });

  it('stops a hung agent at its time cap and carries on with its work', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'half.txt': 'half' }, hang: true }, { write: { 'rest.txt': 'rest' } }] });
    const stopped = await r.cli(['run', '--once', '--retries', '0'], { FACTORY_STUB_TIMEOUT_MS: '1500' });
    expect(stopped.status).toBe(1);
    expect(stopped.out).toContain('timed out after');
    expect(r.readTicket(id).agentUsage?.at(-1)?.outcome).toBe('Timed out');
    expect(r.read('half.txt')).toBe('half');
    const resumed = await r.cli(['run', '--once']);
    expect(resumed.status, resumed.out).toBe(0);
    expect(r.git('show', 'main:half.txt')).toBe('half');
    expect(r.git('show', 'main:rest.txt')).toBe('rest');
  });

  it('runs the rest of a named list when one ticket stops', async () => {
    const r = make();
    const one = r.ticket(1);
    const two = r.ticket(2);
    r.plan({ [one]: [{ status: 'blocked' }], [two]: [{ write: { 'two.txt': 'two' } }] });
    const run = await r.cli(['run', '1,2']);
    expect(run.status).toBe(1);
    expect(run.out).toContain('Stopped on 1; the other tickets in the list ran.');
    expect(r.git('show', 'main:two.txt')).toBe('two');
    expect(r.git('log', '-1', '--format=%s', 'stub/T-001')).toContain('WIP: parked by factory run');
    expect(one).toBe('T-001');
    expect(r.readTicket(two).status).toBe('done');
  });

  it('runs a batch in one worktree, installing once, and removes it', async () => {
    const r = make({ config: { install: ['node', '-e', "require('node:fs').appendFileSync('../installs.txt', 'x')"] } });
    const one = r.ticket(1);
    const two = r.ticket(2);
    r.plan({ [one]: [{ write: { 'one.txt': 'one' } }], [two]: [{ write: { 'two.txt': 'two' } }] });
    r.git('switch', '--quiet', '-c', 'mine');
    const run = await r.cli(['run', '1,2', '--worktree']);
    expect(run.status, run.out).toBe(0);
    expect(r.git('branch', '--show-current')).toBe('mine');
    expect(r.git('show', 'main:one.txt')).toBe('one');
    expect(r.git('show', 'main:two.txt')).toBe('two');
    expect(r.git('tag', '--list')).toBe('v1.0.1\nv1.0.2');
    expect(r.git('worktree', 'list').split('\n')).toHaveLength(1);
    expect(r.read('.claude/worktrees/installs.txt')).toBe('x');
    expect(r.remoteGit('rev-parse', 'refs/heads/main')).toBe(r.git('rev-parse', 'main'));
  });

  it('keeps the worktree of a batch that stopped, and resumes there', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ status: 'blocked', write: { 'draft.txt': 'draft' } }, { write: { 'final.txt': 'final' } }] });
    const stopped = await r.cli(['run', '1', '--worktree']);
    expect(stopped.status).toBe(1);
    expect(stopped.out).toContain('stopped the batch');
    const resumed = await r.cli(['run', '1', '--worktree', '--rerun']);
    expect(resumed.status, resumed.out).toBe(0);
    expect(resumed.out).toContain('Resuming in');
    expect(r.git('show', 'main:draft.txt')).toBe('draft');
    expect(r.git('show', 'main:final.txt')).toBe('final');
  });

  it('passes over a ticket that waits on another', async () => {
    const r = make();
    r.ticket(1, { status: 'backlog', priority: 'P3' });
    const two = r.ticket(2, { dependsOn: ['T-001'] });
    r.plan({ 'T-001': [{ write: { 'one.txt': 'one' } }] });
    const named = await r.cli(['run', two]);
    expect(named.out).toContain('T-002 waits on T-001, which is still open. No agent was run.');
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('Skipping T-002 (Sample 2): waits on T-001.');
    expect(run.out).toContain('T-001 was merged into main');
  });

  it('rebases a branch left behind main, keeping its uncommitted work', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ status: 'blocked', write: { 'mine.txt': 'mine' } }, {}] });
    expect((await r.cli(['run', id])).status).toBe(1);
    // Main releases something else meanwhile, taking the version this branch had picked.
    const main = `${r.root}/main-checkout`;
    r.git('worktree', 'add', '--quiet', main, 'main');
    r.write('package.json', '{\n  "name": "sample",\n  "version": "1.0.1",\n  "private": true\n}\n', main);
    r.write('theirs.txt', 'theirs', main);
    r.commit('release elsewhere', main);
    r.git('worktree', 'remove', '--force', main);
    r.git('tag', 'v1.0.1', 'main');
    const run = await r.cli(['run', id, '--rerun']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('rebasing it onto');
    expect(r.git('show', 'main:mine.txt')).toBe('mine');
    expect(r.git('show', 'main:theirs.txt')).toBe('theirs');
    expect(r.git('tag', '--list')).toContain('v1.0.2');
  });

  it('runs with no log, no version source and no remote', async () => {
    const r = make({ remote: false, config: { paths: { log: undefined, logArchive: undefined }, version: undefined } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'feature.txt': 'done' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('T-001 was merged into main. Nothing was pushed.');
    expect(r.git('tag', '--list')).toBe('');
    expect(r.git('log', '-1', '--format=%s')).toBe('Merge stub/T-001: T-001');
    expect(r.git('log', '-1', '--format=%s', 'stub/T-001')).toBe('T-001: Sample 1');
    expect(r.read('package.json')).toContain('1.0.0');
    expect(r.readTicket(id).status).toBe('done');
    expect(r.readTicket(id).version).toBeUndefined();
  });

  it('runs the agent on a new ticket even when nothing else would stop a release', async () => {
    const r = make({ config: { version: undefined, paths: { log: undefined, logArchive: undefined } } });
    const id = r.ticket(1, { criteria: [{ checked: true, text: 'Already ticked.' }] });
    r.plan({ [id]: [{ write: { 'feature.txt': 'done' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(r.readTicket(id).agentUsage).toHaveLength(1);
  });

  it('commits ticket edits left on main, and refuses other changes', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'feature.txt': 'done' } }] });
    r.write('other.txt', 'mine');
    expect((await r.cli(['run', '--once'])).out).toContain('other.txt');
    r.git('clean', '-fdq', '-e', 'docs');
    await r.cli(['note', id, 'A note.']);
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('Committed ticket edits on main');
  });

  it('refuses settings it cannot honour before running an agent', async () => {
    const r = make({ remote: false, config: { git: { mode: 'pr' }, review: { enabled: true, agent: 'nobody' } } });
    r.ticket(1);
    const run = await r.cli(['run', '--once']);
    expect(run.status).toBe(1);
    expect(run.out).toContain('git.mode is "pr" but there is no "origin" remote');
    expect(run.out).toContain('review.agent: --provider must be one of');
    expect(r.git('branch', '--list', 'stub/*')).toBe('');
  });

  it('types the project\'s own command names in its messages', async () => {
    const r = make({ config: { commands: { tickets: 'make tickets', run: 'make run', verify: 'make verify' } } });
    const id = r.ticket(1, { criteria: [{ checked: false, text: 'The owner approved it.' }, { checked: false, text: 'It is done.' }] });
    r.plan({ [id]: [{ status: 'blocked' }] });
    expect((await r.cli(['run', '--once'])).out).toContain('Rerun from stub/T-001 with make run');
    expect((await r.cli(['show', id, '--brief'])).out).toContain('Full ticket: make tickets show T-001');
    const prompt = r.read('.cache/ticket-runs/T-001/attempt-1.prompt.txt');
    expect(prompt).toContain('make tickets review T-001 add');
    expect(prompt).not.toContain('factory ');
    expect((await r.cli(['run', '--help'])).out).toContain('make run [id…]');
  });
});

describe.concurrent('a project without a remote', () => {
  it('lists, creates and edits tickets', async () => {
    const r = make({ remote: false });
    expect((await r.cli(['new', 'chore', 'P3', 'Docs', 'Write', 'them'])).out).toContain('Created docs/tickets/T-001-write-them.json');
    expect((await r.cli(['move', '1', 'ready'])).out).toContain('T-001 is ready.');
    expect((await r.cli(['recommend', 't-1', 'claude/opus/high', 'Why'])).out).toContain('T-001: claude opus');
    expect((await r.cli(['next', '--json', '--field', 'id'])).stdout).toBe('"T-001"\n');
    expect((await r.cli([])).out).toContain('Ready (1)');
    expect((await r.cli(['list', '--status', 'ready', '--epic', 'docs'])).out).toContain('Write them');
    expect((await r.cli(['usage'])).out).toContain('No agent usage recorded');
    expect(r.read('docs/tickets/BOARD.md')).toContain('[T-001](T-001-write-them.json)');
    expect((await r.cli(['list', '--once'])).out).toContain('Unknown option --once');
  });

  it('runs focused checks and the gate alone', async () => {
    const r = make({ remote: false, config: { verify: { commands: { echo: { run: ['node', '-e', 'console.log("2 passed", process.argv.slice(1).join(" "))', '--'] } } } } });
    const check = await r.cli(['verify', 'echo', 'a', '--flag']);
    expect(check.status, check.out).toBe(0);
    expect(check.out).toContain('echo passed in');
    expect(check.out).toContain('2 passed a --flag');
    expect((await r.cli(['verify', 'nope'])).status).toBe(2);
    expect((await r.cli(['gate'])).out).toContain('Gate passed');
    r.write('bad.txt', 'x');
    const failed = await r.cli(['gate']);
    expect(failed.status).toBe(1);
    expect(failed.out).toContain('bad.txt is present');
  });
});
