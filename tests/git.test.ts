/** Branches, syncing main, handoff, parking and rebasing on real temp repos. */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { describeSync, isTicketEdit, changedPaths, planTicketBranch, readTicketBranches, syncMain, ticketCommitSubject } from '../src/git/branches.ts';
import { parkBranch, rebaseOntoMain, unparkBranch } from '../src/git/rebase.ts';
import { limitHint, parseHandoff, performHandoff, planHandoff } from '../src/runner/handoff.ts';
import { renumberClashes } from '../src/tickets/renumber.ts';
import { mergeTicket } from '../src/tickets/settle.ts';
import { readTicket } from '../src/tickets/store.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
afterAll(() => { for (const repo of repos) repo.done(); });
function make(options: RepoOptions = {}) {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
}
/** A commit on a new branch off main, leaving the checkout on main. */
function branchWith(r: Repo, branch: string, file: string, text = file) {
  r.git('switch', '--quiet', '-c', branch, 'main');
  r.write(file, text);
  r.commit(file);
  r.git('switch', '--quiet', 'main');
}
const branches = (r: Repo, id = 'T-001') => readTicketBranches(r.context().git, ['codex', 'claude'], id, r.git('rev-parse', 'main'));

describe.concurrent('ticket branches', () => {
  it('starts, resumes and refuses the right ones', () => {
    const r = make({ remote: false });
    const ctx = r.context();
    const plan = (target: string, requested?: string) => planTicketBranch(ctx, branches(r), target, requested);
    expect(plan('codex/T-001')).toEqual({ action: 'create', branch: 'codex/T-001', replaces: false });
    r.git('branch', 'codex/T-001');
    expect(plan('codex/T-001')).toMatchObject({ action: 'create', replaces: true });
    branchWith(r, 'claude/T-001', 'work.txt');
    expect(plan('codex/T-001')).toEqual({ action: 'resume', branch: 'claude/T-001', provider: 'claude', behind: false });
    expect(plan('codex/T-001', 'codex')).toMatchObject({ action: 'stop' });
  });

  it('hands a branch to another agent with its commits', () => {
    const r = make({ remote: false });
    r.ticket(1);
    branchWith(r, 'codex/T-001', 'work.txt');
    r.git('switch', '--quiet', 'codex/T-001');
    const ctx = r.context();
    expect(parseHandoff(ctx.providers, 'claude/opus/high')).toEqual({ provider: 'claude', model: 'opus', effort: 'high' });
    expect(() => parseHandoff(ctx.providers, 'nobody')).toThrow();
    const plan = performHandoff(ctx, 'T-001', 'claude', 'codex/T-001');
    expect(plan).not.toMatchObject({ action: 'stop' });
    expect(r.git('branch', '--show-current')).toBe('claude/T-001');
    expect(r.git('branch', '--list', 'codex/*')).toBe('');
    expect(r.read('work.txt')).toBe('work.txt');
    expect(planHandoff(branches(r), 'main', 'claude', 'T-002', 'make run')).toBeDefined();
    expect(limitHint(ctx, 'usage limit reached', 'claude')).toContain('factory run --handoff');
  });
});

it('waits a moment for another process that has the index, and gives up on one that keeps it', () => {
  const r = make({ remote: false });
  r.write('one.txt', '1');
  const lock = `${r.dir}/.git/index.lock`, { git } = r.context();
  writeFileSync(lock, '');
  spawn(process.execPath, ['-e', `setTimeout(() => require('node:fs').rmSync(${JSON.stringify(lock)}), 100)`]);
  git('add', 'one.txt');
  expect(git('status', '--porcelain')).toBe('A  one.txt');
  writeFileSync(lock, '');
  expect(() => git('reset', '--quiet')).toThrow('index.lock');
});

describe.concurrent('main and origin', () => {
  it('runs on without a remote, and fast-forwards a main that is only behind', () => {
    expect(describeSync(make({ remote: false }).context(), syncMain(make({ remote: false }).context()))).toBeUndefined();
    const r = make();
    const other = `${r.root}/other`;
    r.sh(r.root, 'clone', '--quiet', r.origin, other);
    r.identify(other);
    r.write('theirs.txt', 'theirs', other);
    r.commit('theirs', other);
    r.sh(other, 'push', '--quiet', 'origin', 'main');
    const ctx = r.context();
    expect(describeSync(ctx, syncMain(ctx))).toBeTruthy();
    expect(r.read('theirs.txt')).toBe('theirs');
  });

  it('settles a clash in the generated board by itself, and stops on any other with main as it was', () => {
    const r = make();
    const other = `${r.root}/other`;
    r.ticket(1);
    r.tickets('list');
    r.commit('first');
    r.git('push', '--quiet', 'origin', 'main');
    r.sh(r.root, 'clone', '--quiet', r.origin, other);
    r.identify(other);
    // Each side adds a ticket of its own, so the same table changes on both.
    const add = (n: number, dir?: string) => {
      const id = `T-00${n}`, board = 'docs/tickets/BOARD.md', ticket = { ...JSON.parse(r.read('docs/tickets/T-001-sample.json', dir)) as object, id, title: `Added ${n}` };
      r.write(`docs/tickets/${id}-sample.json`, `${JSON.stringify(ticket, null, 2)}\n`, dir);
      r.write(board, r.read(board, dir).replace(/^(\| \[T-001\].*)$/m, `$1\n| [${id}](${id}-sample.json) | Added ${n} |`), dir);
      r.commit(id, dir);
    };
    add(2, other);
    r.sh(other, 'push', '--quiet', 'origin', 'main');
    add(3);
    const ctx = r.context();
    expect(syncMain(ctx)).toEqual({ action: 'merged', commits: 1, ahead: 1 });
    const board = r.read('docs/tickets/BOARD.md');
    expect(['T-001', 'T-002', 'T-003'].map((id) => board.includes(`[${id}]`))).toEqual([true, true, true]);
    expect(board).not.toMatch(/^[<=>]{7}/m);
    expect(r.git('status', '--porcelain')).toBe('');
    expect(syncMain(ctx)).toEqual({ action: 'current' });

    r.write('same.txt', 'theirs', other);
    add(4, other);
    r.sh(other, 'pull', '--quiet', '--no-rebase', '-X', 'ours', 'origin', 'main');
    r.sh(other, 'push', '--quiet', 'origin', 'main');
    r.write('same.txt', 'ours');
    add(5);
    const before = r.git('rev-parse', 'main');
    expect(syncMain(ctx)).toMatchObject({ action: 'stop', message: expect.stringContaining('same.txt') as string });
    expect([r.git('rev-parse', 'main'), r.git('status', '--porcelain')]).toEqual([before, '']);
  });

  it('puts a ticket changed on both sides together, whether or not main is checked out', () => {
    for (const away of [false, true]) {
      const r = make();
      const other = `${r.root}/other`, path = 'docs/tickets/T-001-sample.json';
      const change = (fields: object, dir?: string) => { r.write(path, `${JSON.stringify({ ...JSON.parse(r.read(path, dir)) as object, ...fields }, null, 2)}\n`, dir); r.commit('change', dir); };
      const note = (text: string) => ({ date: '2026-01-02', text });
      r.ticket(1);
      r.tickets('list');
      r.commit('first');
      r.git('push', '--quiet', 'origin', 'main');
      r.sh(r.root, 'clone', '--quiet', r.origin, other);
      r.identify(other);
      change({ status: 'done', notes: [note('Merged.')] }, other);
      r.sh(other, 'push', '--quiet', 'origin', 'main');
      change({ status: 'in-progress', priority: 'P1', notes: [note('Looked at.')] });
      if (away) r.git('switch', '--quiet', '-c', 'elsewhere');
      const ctx = r.context();
      expect(syncMain(ctx)).toEqual({ action: 'merged', commits: 1, ahead: 1 });
      expect(JSON.parse(r.git('show', `main:${path}`))).toMatchObject({ status: 'done', priority: 'P1', notes: [note('Merged.'), note('Looked at.')] });
      expect(r.git('show', 'main:docs/tickets/BOARD.md')).not.toMatch(/^[<=>]{7}/m);
      expect(r.git('worktree', 'list').split('\n')).toHaveLength(1);
      expect(r.git('status', '--porcelain')).toBe('');
    }
  });

  it('gives the ticket the remote does not have a new number when two took the same one', () => {
    const r = make();
    const other = `${r.root}/other`;
    r.git('push', '--quiet', 'origin', 'main');
    r.sh(r.root, 'clone', '--quiet', r.origin, other);
    r.identify(other);
    const file = (id: string, name: string, dir?: string, more = {}) => {
      const ticket = { id, title: name, type: 'feature', status: 'ready', priority: 'P2', epic: 'Sample', created: '2026-01-01', what: 'Do it.', criteria: [], ...more };
      r.write(`docs/tickets/${id}-${name}.json`, `${JSON.stringify(ticket, null, 2)}\n`, dir);
    };
    file('T-001', 'theirs', other);
    r.commit('theirs', other);
    r.sh(other, 'push', '--quiet', 'origin', 'main');
    file('T-001', 'mine');
    file('T-002', 'after', undefined, { dependsOn: ['T-001'] });
    r.commit('mine');
    const ctx = r.context();
    syncMain(ctx);
    expect(() => readTicket(ctx, 'T-001')).toThrow('Two tickets are T-001');
    expect([...renumberClashes(ctx)]).toEqual([['T-001-mine.json', 'T-003']]);
    expect(readTicket(ctx, 'T-001').title).toBe('theirs');
    expect(readTicket(ctx, 'T-003').title).toBe('mine');
    expect(readTicket(ctx, 'T-002').dependsOn).toEqual(['T-003']);
    expect(r.git('status', '--porcelain')).toBe('');
    expect(renumberClashes(ctx).size).toBe(0);
  });

  it('knows which changes are only ticket bookkeeping', () => {
    const ctx = make({ remote: false }).context();
    const paths = changedPaths(' M docs/tickets/T-002-b.json\n?? docs/tickets/BOARD.md\nR  old.txt -> new.txt\n');
    expect(paths).toEqual(expect.arrayContaining(['docs/tickets/T-002-b.json', 'new.txt']));
    expect(paths.filter((p) => isTicketEdit(ctx, p))).toEqual(['docs/tickets/T-002-b.json', 'docs/tickets/BOARD.md']);
    expect(ticketCommitSubject(ctx, paths)).toContain('T-002');
  });
});

it('leaves a ticket to a person when both sides changed the same words', () => {
  const closed = ({ status }: Record<string, unknown>) => status === 'done';
  const base = { status: 'ready', what: 'A', scope: 'S' };
  expect(mergeTicket(base, { ...base, what: 'B' }, { ...base, what: 'C' }, closed)).toBeUndefined();
  expect(mergeTicket(base, { ...base, what: 'B' }, { ...base, status: 'done' }, closed)).toEqual({ status: 'done', what: 'B', scope: 'S' });
  expect(mergeTicket(base, { status: 'ready', what: 'A' }, { ...base, what: 'C' }, closed)).toEqual({ status: 'ready', what: 'C' });
});

describe.concurrent('parking and rebasing', () => {
  it('parks uncommitted work in a marked commit and puts it back', () => {
    const r = make({ remote: false });
    r.git('switch', '--quiet', '-c', 'codex/T-001');
    r.write('draft.txt', 'draft');
    const ctx = r.context();
    expect(parkBranch(ctx, 'codex/T-001')).not.toMatchObject({ action: 'stop' });
    expect(r.git('branch', '--show-current')).toBe('main');
    expect(r.exists('draft.txt')).toBe(false);
    r.git('switch', '--quiet', 'codex/T-001');
    expect(unparkBranch(ctx.git)).toBe(true);
    expect(r.git('status', '--porcelain')).toBe('?? draft.txt');
  });

  it('rebases a branch and keeps uncommitted work, or leaves everything alone on a conflict', () => {
    const r = make({ remote: false });
    r.git('switch', '--quiet', '-c', 'codex/T-001');
    r.write('mine.txt', 'mine');
    r.commit('mine');
    r.write('loose.txt', 'loose');
    r.git('switch', '--quiet', 'main');
    r.write('theirs.txt', 'theirs');
    r.commit('theirs');
    r.git('switch', '--quiet', 'codex/T-001');
    const ctx = r.context();
    expect(rebaseOntoMain(ctx, 'codex/T-001', 'refs/heads/main')).not.toMatchObject({ action: 'stop' });
    expect(r.read('theirs.txt')).toBe('theirs');
    expect(r.read('loose.txt')).toBe('loose');

    r.git('switch', '--quiet', 'main');
    r.write('mine.txt', 'different');
    r.commit('clash');
    r.git('switch', '--quiet', 'codex/T-001');
    const before = r.git('rev-parse', 'HEAD');
    expect(rebaseOntoMain(ctx, 'codex/T-001', 'refs/heads/main')).toMatchObject({ action: 'stop' });
    expect(r.git('rev-parse', 'HEAD')).toBe(before);
    expect(r.read('loose.txt')).toBe('loose');
    expect(r.git('stash', 'list')).toBe('');
  });
});
