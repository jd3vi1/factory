/** A run that asks a person a question, and what happens until they answer. */
import { afterAll, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config/load.ts';
import { writeRecord } from '../src/tickets/records.ts';
import { asksChoice } from '../src/tickets/review.ts';
import type { TicketData } from '../src/tickets/schema.ts';
import { readTicket } from '../src/tickets/store.ts';
import { uiState } from '../src/state/state.ts';
import { tempRepo, type Repo, type RepoOptions, type Step } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const ask = { status: 'blocked' as const, question: 'Which colour?', write: { 'half.txt': 'half' } };

describe('needs-human status', () => {
  it('is added to a config that lists the other statuses', () => {
    const label = (id: string) => ({ id, label: id });
    const config = parseConfig({ project: { ticketPrefix: 'T' }, tickets: { statuses: { inProgress: label('a'), ready: label('b'), backlog: label('c'), done: label('d'), wontfix: label('e') } } });
    expect(config.tickets.statuses.needsHuman).toEqual({ id: 'needs-human', label: 'Needs you' });
  });
});

describe.concurrent('a question from the agent', () => {
  it('parks the ticket and runs the next one, and main sees the question', async () => {
    const r = make();
    const one = r.ticket(1);
    const two = r.ticket(2);
    r.plan({ [one]: [ask], [two]: [{ write: { 'two.txt': 'two' } }] });
    const run = await r.cli(['run']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('T-001 needs you: Which colour?');
    expect(run.out).toContain('factory answer T-001 "<text>"');
    expect(r.git('show', 'main:two.txt')).toBe('two');
    expect(r.git('branch', '--show-current')).toBe('main');

    // Main sees the record on the branch.
    expect(r.tickets('next')).toContain('T-001 needs you: Which colour?');
    expect(r.tickets('list')).toContain('Needs you (1)');
    expect(r.read('docs/tickets/BOARD.md').indexOf('## Needs you (1)')).toBeGreaterThan(0);
    expect((await r.cli(['run', one])).out).toContain('No agent was run.');
    expect((await r.cli(['run', one, '--worktree'])).out).toContain('needs you');
  });

  it('next also names an approval nobody asked about, and work that waits to be merged', async () => {
    const r = make({ config: { git: { mode: 'local' } } });
    r.ticket(1, { status: 'in-progress', criteria: [{ checked: true, text: 'Drawn.' }, { checked: false, text: 'The owner approves the drawing.' }] });
    const two = r.ticket(2);
    r.plan({ [two]: [{ write: { 'two.txt': 'two' } }] });
    expect((await r.cli(['run', two])).status).toBe(0);
    const said = r.tickets('next');
    expect(said).toContain('T-001 needs your approval: ');
    expect(said).toContain('approve T-001');
    expect(said).toContain('T-002 is finished on stub/T-002.');
    expect(said).toContain('merge T-002');
  });

  it('a run in a worktree that stops for an approval is seen, approved and finished from main', async () => {
    const r = make({ remote: false, config: { git: { mode: 'local' } } });
    const id = r.ticket(1, { criteria: [{ checked: true, text: 'Drawn.' }, { checked: false, text: 'The owner approves the drawing.' }] });
    r.plan({ [id]: [{ write: { 'drawn.txt': 'x' }, status: 'approve' }, { write: { 'more.txt': 'y' } }] });
    await r.cli(['run', id, '--parallel', '1']);
    // Nothing is committed on its branch: the record is only in the worktree.
    expect(r.git('rev-parse', 'stub/T-001')).toBe(r.git('rev-parse', 'main'));
    expect(r.tickets('next')).toContain('T-001 needs your approval: ');
    expect(r.tickets('usage')).toContain('1 run on 1 ticket');
    r.tickets('approve', id);
    // Written where the work is. In main's copy it would be a conflict for the next run.
    expect(r.git('status', '--porcelain', '--', `docs/tickets/T-001-sample.json`)).toBe('');
    expect(r.tickets('next')).not.toContain('T-001 needs');
    const again = await r.cli(['run', id, '--parallel', '1']);
    expect(again.status, again.out).toBe(0);
    expect(r.git('show', 'stub/T-001:drawn.txt')).toBe('x');
  });

  it('uses the answer later, on the branch that asked', async () => {
    const r = make();
    const one = r.ticket(1);
    r.plan({ [one]: [ask, { write: { 'rest.txt': 'blue' } }] });
    expect((await r.cli(['run', '--once'])).status).toBe(0);
    // The one answer given through the CLI; other tests call the command directly.
    const answered = await r.cli(['answer', one, 'Blue']);
    expect(answered.status, answered.out).toBe(0);
    expect(r.tickets('next')).toContain('T-001');
    const resumed = await r.cli(['run', '--once']);
    expect(resumed.status, resumed.out).toBe(0);
    const prompt = r.read('.cache/ticket-runs/T-001/attempt-2.prompt.txt');
    expect(prompt).toContain('You asked: Which colour?');
    expect(prompt).toContain('The owner answered: Blue');
    expect(r.git('show', 'main:half.txt')).toBe('half');
    expect(r.git('show', 'main:rest.txt')).toBe('blue');
    expect(r.readTicket(one).status).toBe('done');
  });

  it('is listed by an unattended run until answered', async () => {
    const r = make();
    const one = r.ticket(1);
    r.plan({ [one]: [ask] });
    expect((await r.cli(['run', '--unattended'])).status).toBe(2);
    const waiting = await r.cli(['run', '--unattended']);
    expect(waiting.status, waiting.out).toBe(2);
    expect(waiting.out).toContain('Which colour?');
  });

  it('is run by the next unattended run once answered', async () => {
    const r = make();
    const one = r.ticket(1);
    r.plan({ [one]: [ask, { write: { 'rest.txt': 'blue' } }] });
    expect((await r.cli(['run', '--once'])).status).toBe(0);
    r.tickets('answer', one, 'Blue');
    const resumed = await r.cli(['run', '--unattended']);
    expect(resumed.status, resumed.out).toBe(0);
    expect(r.git('show', 'main:rest.txt')).toBe('blue');
  });

  it('goes on to the next ticket of a worktree batch', async () => {
    const r = make();
    const one = r.ticket(1);
    const two = r.ticket(2);
    r.plan({ [one]: [ask], [two]: [{ write: { 'two.txt': 'two' } }] });
    const run = await r.cli(['run', '1,2', '--worktree']);
    expect(run.status, run.out).toBe(0);
    expect(r.git('show', 'main:two.txt')).toBe('two');
    expect(r.git('show', `stub/${one}:half.txt`)).toBe('half');
  });

  it('is resumed in a worktree batch once answered', async () => {
    const r = make();
    const one = r.ticket(1);
    r.plan({ [one]: [ask, {}] });
    expect((await r.cli(['run', '--once'])).status).toBe(0);
    r.tickets('answer', one, 'Blue');
    const resumed = await r.cli(['run', '1', '--worktree']);
    expect(resumed.status, resumed.out).toBe(0);
    expect(r.git('show', 'main:half.txt')).toBe('half');
  });

  it('can be moved on by hand, and refuses an answer nothing waits for', async () => {
    const r = make();
    const one = r.ticket(1);
    r.plan({ [one]: [ask] });
    await r.cli(['run', '--once']);
    r.tickets('move', one, 'wontfix');
    expect(() => r.tickets('answer', one, 'x')).toThrow('is not waiting for an answer');
    expect(r.tickets('next')).toContain('Nothing in progress or ready');
  });
});

describe.concurrent('owner approval', () => {
  const criteria = [{ checked: false, text: 'It is done.' }, { checked: false, text: 'The owner approved it.' }];
  const built = JSON.stringify({ criteria: [{ checked: true, text: 'It is done.' }, criteria[1]] });

  it('runs the gate before asking, so a failure goes to the agent first', async () => {
    const r = make({ config: { paths: { log: undefined, logArchive: undefined } } });
    const id = r.ticket(1, { criteria });
    const ticket = JSON.stringify({ ...r.readTicket(id), status: 'in-progress', ...JSON.parse(built) as object });
    const file = 'docs/tickets/T-001-sample.json';
    r.plan({ [id]: [{ status: 'blocked', write: { [file]: ticket, 'bad.txt': 'x' } }, { status: 'blocked', remove: ['bad.txt'], write: { 'ok.txt': 'ok' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status).toBe(1);
    expect(run.out).toContain('Gate failed at check');
    expect(run.out).toContain('needs your approval');
    expect(run.out.indexOf('Gate passed')).toBeLessThan(run.out.indexOf('needs your approval'));
    expect(r.readTicket(id).status).toBe('in-progress');
    r.tickets('approve', id);
    const done = await r.cli(['run', '--once']);
    expect(done.status, done.out).toBe(0);
    expect(r.git('show', 'main:ok.txt')).toBe('ok');
  });
});

describe.concurrent('an approval asked for as a question', () => {
  const criteria = [{ checked: false, text: 'The owner approved the sample.' }];
  const asks = { status: 'blocked' as const, question: 'Do you approve the sample?', write: { 'drawn.txt': 'drawn' } };
  /** A ticket whose run has just asked for the approval. */
  const asked = async (options: RepoOptions, ...more: Step[]) => {
    const r = make(options);
    const id = r.ticket(1, { criteria });
    r.plan({ [id]: [asks, ...more] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('factory approve T-001');
    return { r, id, card: () => uiState(r.context()).tickets[0]! };
  };
  /** Without a log there is nothing left to write once the work is approved. */
  const plain = { config: { paths: { log: undefined, logArchive: undefined } } };
  const released = async (r: Repo, id: string) => {
    const run = await r.cli(['run', id]);
    expect(run.status, run.out).toBe(0);
    expect(r.git('show', 'main:drawn.txt')).toBe('drawn');
    expect(r.readTicket(id).status).toBe('done');
    // Nothing was left for an agent to do.
    expect(r.exists('.cache/ticket-runs/T-001/attempt-2.prompt.txt')).toBe(false);
  };

  it('is given by a plain yes, and the next run releases the work', async () => {
    const { r, id, card } = await asked(plain);
    expect(card()).toMatchObject({ needs: { kind: 'approve', question: 'Do you approve the sample?' } });
    expect(card().can).toEqual(expect.arrayContaining(['answer', 'approve', 'changes']));
    expect(r.tickets('answer', id, 'Looks good')).toContain('Approved T-001');
    expect(card()).toMatchObject({ needs: null, criteria: [{ checked: true }] });
    expect(card().can).toContain('run');
    await released(r, id);
  });

  it('is given by approving, which answers the question too', async () => {
    const { r, id, card } = await asked(plain);
    r.tickets('approve', id);
    expect(card()).toMatchObject({ needs: null, status: 'ready' });
    expect(card().can).toContain('run');
    await released(r, id);
  });

  it('is found in an answer that an older version only recorded', async () => {
    const { r, id, card } = await asked(plain);
    writeRecord(r.context(), readTicket(r.context(), id), () => ({ status: 'ready', answer: 'Looks good' }));
    expect(card()).toMatchObject({ needs: null, criteria: [{ checked: false }] });
    expect(card().can).toContain('run');
    await released(r, id);
  });

  it('goes back to the agent for its unfinished log entry only, and says so', async () => {
    const { r, id } = await asked({}, {});
    r.tickets('approve', id);
    const run = await r.cli(['run', id]);
    expect(run.status, run.out).toBe(0);
    expect(r.read('.cache/ticket-runs/T-001/attempt-2.prompt.txt')).toContain('only finish this and return ready');
    expect(r.readTicket(id).status).toBe('done');
  });

  it.each(['answer', 'changes'])('is not given by other words (%s): the agent gets them, and then it is asked for again', async (command) => {
    const { r, id, card } = await asked({}, { status: 'blocked', write: { 'drawn.txt': 'bigger' } });
    // The terminal names what the board does, whether or not a question was asked.
    expect(r.tickets('next')).toMatch(/T-001 needs (your approval|you): /);
    r.tickets(command, id, 'Looks good, but make it bigger');
    expect(r.tickets('next')).not.toMatch(/T-001 needs/);
    expect(card().can).toContain('run');
    const run = await r.cli(['run', id]);
    expect(run.out).toContain('needs your approval');
    expect(r.read('.cache/ticket-runs/T-001/attempt-2.prompt.txt')).toContain('Looks good, but make it bigger');
    expect(card()).toMatchObject({ needs: { kind: 'approve' }, criteria: [{ checked: false }] });
    expect(card().can).not.toContain('run');
  });
});

describe.concurrent('an approval of one of several', () => {
  const open = 'The owner approves one of the options.', file = 'docs/tickets/T-001-sample.json';
  const which = 'Which design do you approve: A (fireworks), B (sunrise, our recommendation) or C (party)?';
  const noLog = { config: { paths: { log: undefined, logArchive: undefined } } };
  const asked = async (question: string | undefined, text = open) => {
    const r = make(noLog);
    const id = r.ticket(1, { criteria: [{ checked: false, text }] });
    const chosen = JSON.stringify({ ...r.readTicket(id), status: 'in-progress', criteria: [{ checked: true, text }] });
    r.plan({ [id]: [{ status: 'blocked', ...question && { question }, write: { 'drawn.txt': 'A, B and C' } }, { write: { [file]: chosen, 'drawn.txt': 'B' } }] });
    const run = await r.cli(['run', '--once']);
    return { r, id, run, card: () => uiState(r.context()).tickets[0]! };
  };

  it.each([[which, open], [which, 'The owner approves the result.'], ['Do you approve the designs?', open]])('asks which one instead of offering a yes: %s %s', async (question, text) => {
    const { r, id, run, card } = await asked(question, text);
    expect(run.out).toContain('factory answer T-001');
    expect(run.out).not.toContain('factory approve T-001');
    expect(card()).toMatchObject({ needs: { kind: 'answer', question } });
    expect(card().can).toContain('answer');
    expect(card().can).not.toContain('approve');
    expect(r.tickets('review', id)).toContain('needs your choice');
  });

  it('refuses a yes that names none, and hands the choice to the agent', async () => {
    const { r, id, card } = await asked(which);
    const waits = card();
    expect(() => r.tickets('approve', id)).toThrow('say which one');
    expect(() => r.tickets('answer', id, 'Approved.')).toThrow('say which one');
    expect(card()).toEqual(waits);
    r.tickets('answer', id, 'B, with a smaller sun');
    const run = await r.cli(['run', id]);
    expect(run.status, run.out).toBe(0);
    expect(r.read('.cache/ticket-runs/T-001/attempt-2.prompt.txt')).toContain('B, with a smaller sun');
    expect(r.readTicket(id).status).toBe('done');
    expect(r.git('show', 'main:drawn.txt')).toBe('B');
  });

  it('is asked by the runner when the agent did not', async () => {
    const { card } = await asked(undefined);
    expect(card()).toMatchObject({ status: 'needs-human', needs: { kind: 'answer', question: 'Which of the options do you approve? Say if anything should change too.' } });
  });

  it('is told apart from a yes or no', () => {
    const choice = (question: string) => asksChoice({ criteria: [], question } as unknown as TicketData);
    for (const question of [which, 'Which is best?', 'Please choose a colour.', 'Do you want A or B?', 'All drawn. Which one do you approve?']) expect(choice(question), question).toBe(true);
    for (const question of ['Do you approve the sample?', 'Do you approve the page, which is new?', 'Do you approve the form where people choose a size?', 'Is A right?']) expect(choice(question), question).toBe(false);
  });
});
