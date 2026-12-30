/** Tickets that follow from a plan: approving it makes them, linked, and nothing approved is left without them. */
import { afterAll, describe, expect, it } from 'vitest';
import { linkTickets, modeOf } from '../src/tickets/links.ts';
import { answerTicket } from '../src/tickets/human.ts';
import { asksForTickets, looseEnd, splitPlan } from '../src/tickets/proposals.ts';
import { releaseGaps } from '../src/runner/gaps.ts';
import { approveTicket } from '../src/tickets/review.ts';
import { loadTickets, readTicket, updateTicket } from '../src/tickets/store.ts';
import { uiState } from '../src/state/state.ts';
import { today } from '../src/ui/views.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = () => { const repo = tempRepo({ remote: false }); repos.push(repo); return repo; };
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const criteria = [{ checked: true, text: 'The build tickets are proposed.' }, { checked: false, text: 'The owner approves the plan.' }];
const proposes = [
  { key: 'B', title: 'Show the shelf', criteria: ['The shelf lists every book'], dependsOn: ['A'], priority: 'P1' },
  { key: 'A', title: 'Store the books', what: 'Keep them in one file.', startHere: ['plan.md'] },
  { key: 'C', title: 'Sort the shelf', dependsOn: ['B'] },
];
const plan = (r: Repo, fields = {}) => r.ticket(1, { title: 'Plan: a book shelf', status: 'in-progress', criteria, proposes, ...fields });
const titles = (r: Repo) => loadTickets(r.context()).map(({ title }) => title);

describe('approving a plan', () => {
  it('makes every ticket it proposes, linked to it and to each other', () => {
    const r = make();
    const id = plan(r);
    expect(r.tickets('approve', id)).toContain('Created T-002, T-003, T-004');
    const [a, b, c] = ['T-002', 'T-003', 'T-004'].map((one) => readTicket(r.context(), one));
    expect(a).toMatchObject({ title: 'Store the books', from: id, status: 'ready', what: 'Keep them in one file.', startHere: ['plan.md'], epic: 'Sample', priority: 'P2', dependsOn: [id] });
    expect(b).toMatchObject({ title: 'Show the shelf', priority: 'P1', dependsOn: [id, 'T-002'], criteria: [{ checked: false, text: 'The shelf lists every book' }] });
    expect(c!.dependsOn).toEqual([id, 'T-003']);
    expect(readTicket(r.context(), id).proposes!.map(({ key, ticket }) => [key, ticket])).toEqual([['B', 'T-003'], ['A', 'T-002'], ['C', 'T-004']]);
  });

  it('makes only those chosen, and none when one is left out that they need', () => {
    const r = make();
    const id = plan(r), ctx = r.context();
    expect(() => approveTicket(ctx, readTicket(ctx, id), { only: ['B'] })).toThrow('B needs A, which you left out');
    expect(() => approveTicket(ctx, readTicket(ctx, id), { only: ['Z'] })).toThrow('proposes no open ticket Z');
    expect(titles(r)).toHaveLength(1);
    // Not approved either.
    expect(readTicket(ctx, id).criteria.at(-1)!.checked).toBe(false);
    expect(approveTicket(ctx, readTicket(ctx, id), { only: ['A', 'B'] }).made).toHaveLength(2);
    expect(readTicket(ctx, id).proposes!.find(({ key }) => key === 'C')).toMatchObject({ dropped: true });
  });

  it('then only waits for the run that finishes it', () => {
    const r = make();
    const attempt = { startedAt: '2026-01-01T10:00:00Z', provider: 'stub', agent: 'stub', model: 'echo', effort: 'low', outcome: 'Blocked', seconds: 30, promptBytes: 10, tokens: null, cost: null };
    const id = plan(r, { status: 'needs-human', question: 'Do you approve this plan?', agentUsage: [attempt] });
    const card = () => today(uiState(r.context())).needs.find((one) => one.id === id)!;
    expect(card()).toMatchObject({ mode: 'plan', unmade: 3, needs: { kind: 'approve' } });
    r.tickets('approve', id);
    expect(card()).toMatchObject({ needs: null, stopped: { kind: 'answered', approved: true }, step: 4, next: ['T-002'] });
  });

  it('is also what a plain yes does', () => {
    const r = make();
    const id = plan(r, { status: 'needs-human', question: 'Do you approve this plan?' }), ctx = r.context();
    expect(answerTicket(ctx, readTicket(ctx, id), 'Looks good')).toHaveLength(3);
    expect(titles(r)).toHaveLength(4);
  });

  it('uses the tickets of an earlier try again', () => {
    const r = make();
    const id = plan(r), ctx = r.context();
    r.ticket(2, { title: 'Store the books', from: id });
    approveTicket(ctx, readTicket(ctx, id));
    expect(titles(r).filter((title) => title === 'Store the books')).toHaveLength(1);
    expect(titles(r)).toHaveLength(4);
  });

  it('makes nothing for a ticket that proposes nothing', () => {
    const r = make();
    const id = plan(r, { proposes: undefined, criteria: [criteria[1]] }), ctx = r.context();
    expect(approveTicket(ctx, readTicket(ctx, id))).toEqual({ count: 1, made: [] });
    expect(readTicket(ctx, id)).not.toHaveProperty('proposes');
  });

  it('refuses a list that cannot be made', () => {
    const r = make();
    const id = plan(r), ctx = r.context(), file = readTicket(ctx, id).file;
    const set = (list: object[]) => () => updateTicket(ctx, file, () => ({ proposes: list as never }));
    expect(set([{ key: 'A', title: 'One', dependsOn: ['X'] }])).toThrow('A depends on X, which is neither a proposal nor a ticket id');
    expect(set([{ key: 'A', title: 'One', dependsOn: ['B'] }, { key: 'B', title: 'Two', dependsOn: ['A'] }])).toThrow('A waits for itself');
    expect(set([{ key: 'A', title: 'One' }, { key: 'A', title: 'Two' }])).toThrow('key A is used twice');
  });
});

describe('a finished plan without its tickets', () => {
  const closed = { status: 'done', version: '1.0.1', criteria: criteria.map((one) => ({ ...one, checked: true })) };

  it('stays a loose end until they are made', () => {
    const r = make();
    const id = plan(r, closed), ctx = r.context();
    expect(today(uiState(ctx)).loose).toEqual([{ id, title: 'Plan: a book shelf', count: 3 }]);
    expect(splitPlan(ctx, readTicket(ctx, id)).map((one) => one.dependsOn)).toEqual([[], ['T-002'], ['T-003']]);
    expect(today(uiState(ctx)).loose).toBeUndefined();
    expect(() => splitPlan(ctx, readTicket(ctx, id))).toThrow('proposes no ticket that is not made');
  });

  it('that lists none gets a ticket to list them, or is settled', () => {
    const r = make();
    const first = plan(r, { ...closed, proposes: undefined });
    const second = r.ticket(2, { ...closed, title: 'Another plan' });
    const ctx = r.context(), loose = (id: string) => looseEnd(ctx, readTicket(ctx, id), loadTickets(ctx));
    expect(loose(first)).toEqual({ count: null });
    const [made] = splitPlan(ctx, readTicket(ctx, first));
    expect(made).toMatchObject({ from: first, status: 'ready' });
    expect(asksForTickets(made!)).toBe(true);
    expect(loose(first)).toBeUndefined();
    splitPlan(ctx, readTicket(ctx, second), []);
    expect(readTicket(ctx, second).proposes).toEqual([]);
    expect(loose(second)).toBeUndefined();
  });
});

describe('a run of a plan', () => {
  it('is not finished before the tickets are listed, or none are wanted', () => {
    const r = make();
    const id = plan(r, { proposes: undefined, criteria: criteria.map((one) => ({ ...one, checked: true })) }), ctx = r.context();
    const gaps = () => releaseGaps(ctx, readTicket(ctx, id), { sha: 'main', version: '0.9.0' }, true).filter((gap) => gap.includes('"proposes"'));
    expect(gaps()).toHaveLength(1);
    updateTicket(ctx, readTicket(ctx, id).file, () => ({ proposes: [] }));
    expect(gaps()).toEqual([]);
  });

  it('is told of only by criteria that ask for tickets to follow', () => {
    const asks = (text: string) => asksForTickets({ criteria: [{ checked: false, text }] });
    for (const text of ['The build tickets are proposed', 'It ends with a list of proposed tickets', 'The README lists the follow-up tickets']) expect(asks(text), text).toBe(true);
    for (const text of ['The ticket list loads in a second', 'What is left is filed as follow-up tickets', 'It is done.']) expect(asks(text), text).toBe(false);
  });
});

describe('links', () => {
  it('go both ways, and group what belongs together', () => {
    const r = make();
    const id = plan(r);
    r.tickets('approve', id);
    r.ticket(5, { title: 'Design: Sort the shelf', design: 'designs/sort/' });
    r.ticket(6, { title: 'Sort it', dependsOn: ['T-005'], startHere: ['designs/sort/'], epic: 'Other' });
    r.ticket(7, { title: 'Alone' });
    const all = loadTickets(r.context()), links = linkTickets(r.context(), all);
    const kinds = (of: string) => links.of(of).map(({ kind, id: other }) => `${kind} ${other}`);
    expect(kinds(id)).toEqual(['made T-003', 'made T-002', 'made T-004']);
    expect(kinds('T-003')).toEqual([`plan ${id}`, 'needs T-002', 'unlocks T-004']);
    expect([kinds('T-005'), kinds('T-006')]).toEqual([['builds T-006'], ['design T-005']]);
    expect(links.frees('T-002').sort()).toEqual(['T-003', 'T-004']);
    expect(links.work('T-004')).toEqual({ id, title: 'A book shelf' });
    expect(links.work('T-005')).toEqual({ id: 'T-005', title: 'Sort it' });
    expect(links.work('T-007')).toBeNull();
    expect([id, 'T-005', 'T-006'].map((one) => modeOf(all.find((ticket) => ticket.id === one)!))).toEqual(['plan', 'design', 'build']);
  });
});
