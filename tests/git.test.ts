/** Branches, syncing main, handoff, parking and rebasing on real temp repos. */
import { afterAll, describe, expect, it } from 'vitest';
import { describeSync, isTicketEdit, changedPaths, planTicketBranch, readTicketBranches, syncMain, ticketCommitSubject } from '../src/git/branches.ts';
import { parkBranch, rebaseOntoMain, unparkBranch } from '../src/git/rebase.ts';
import { limitHint, parseHandoff, performHandoff, planHandoff } from '../src/runner/handoff.ts';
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

  it('knows which changes are only ticket bookkeeping', () => {
    const ctx = make({ remote: false }).context();
    const paths = changedPaths(' M docs/tickets/T-002-b.json\n?? docs/tickets/BOARD.md\nR  old.txt -> new.txt\n');
    expect(paths).toEqual(expect.arrayContaining(['docs/tickets/T-002-b.json', 'new.txt']));
    expect(paths.filter((p) => isTicketEdit(ctx, p))).toEqual(['docs/tickets/T-002-b.json', 'docs/tickets/BOARD.md']);
    expect(ticketCommitSubject(ctx, paths)).toContain('T-002');
  });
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
