/** Design tickets: making them, and drawing, reviewing and releasing one in whole runs with the stub agent. */
import { afterAll, describe, expect, it } from 'vitest';
import { missingDesigns } from '../src/tickets/queue.ts';
import { designMissing } from '../src/tickets/design.ts';
import { loadTickets, readTicket } from '../src/tickets/store.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const designs = { folder: 'designs', command: 'export <name>' };
const make = (options: RepoOptions = {}) => {
  const repo = tempRepo({ ...options, config: { designs, ...options.config } });
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const needs = (name: string) => [{ checked: false, text: `The design is exported to designs/${name}/ and the screen matches it.` }];
const drawing = { write: { 'designs/home/Main.html': '<p>Home</p>', 'designs/home/Main.png': 'png', 'designs/home/README.md': 'Home.' } };
/** By id: a design ticket's file is named after its title. */
const get = (r: Repo, id: string) => readTicket(r.context(), id);

describe('making a design ticket', () => {
  it('draws what is missing, and the ticket waits for it', () => {
    const r = make();
    const id = r.ticket(1, { criteria: needs('home'), what: 'Show the total.', startHere: ['app.js'] });
    expect(() => r.tickets('design')).toThrow('Name one ticket');
    expect(r.tickets('design', id)).toContain('Created T-002');
    const made = get(r, 'T-002');
    expect(made).toMatchObject({ design: 'designs/home/', status: 'ready', startHere: ['app.js'] });
    expect(made.what).toContain('Show the total.');
    expect(made.criteria.at(-1)!.text).toBe('The owner approves the design.');
    expect(missingDesigns(r.context(), made)).toEqual([]);
    expect(get(r, id)).toMatchObject({ dependsOn: ['T-002'], startHere: ['designs/home/', 'app.js'] });
    // Asked again, there is still one ticket for the folder.
    expect(r.tickets('design', id)).toContain('T-002 draws designs/home/ already');
    expect(() => r.tickets('design', id, 'Bigger')).toThrow('factory changes T-002');
    expect(() => r.tickets('design', 'T-002')).toThrow('is a design ticket itself');
  });

  it('redoes a design that is there only when told what to change', () => {
    const r = make({ files: { 'designs/home/Main.png': 'old' } });
    const id = r.ticket(1, { criteria: needs('home') });
    expect(() => r.tickets('design', id)).toThrow('To redo it, say what to change');
    r.tickets('design', id, 'Lead with the total');
    const made = get(r, 'T-002');
    expect(made.what).toContain('What to change: Lead with the total');
    expect(made.startHere).toEqual(['designs/home/']);
    expect(get(r, id).dependsOn).toEqual(['T-002']);
  });

  it('gives a ticket that names no design a folder and a criterion', () => {
    const r = make();
    const id = r.ticket(1);
    r.tickets('design', id);
    const folder = get(r, 'T-002').design!;
    expect(folder).toMatch(/^designs\/t-001-[\w-]+\/$/);
    expect(missingDesigns(r.context(), get(r, id))).toEqual([folder]);
  });

  it('makes all that are missing, and draws what others build on first', () => {
    const r = make({ files: { 'designs/made/Main.png': 'x' } });
    r.ticket(1, { criteria: needs('screen'), dependsOn: ['T-002'], status: 'backlog' });
    r.ticket(2, { criteria: needs('kit') });
    r.ticket(3, { criteria: needs('made') });
    const ctx = r.context();
    expect(designMissing(ctx, () => loadTickets(ctx)).made.map(({ id }) => id)).toEqual(['T-004', 'T-005']);
    expect(get(r, 'T-004').design).toBe('designs/kit/');
    expect(get(r, 'T-005')).toMatchObject({ design: 'designs/screen/', dependsOn: ['T-004'], status: 'backlog' });
    expect(get(r, 'T-001').dependsOn).toEqual(['T-002', 'T-005']);
    expect(designMissing(ctx, () => loadTickets(ctx))).toEqual({ made: [], joined: [] });
  });

  it('is off without a designs folder', () => {
    const r = make({ config: { designs: undefined } });
    const id = r.ticket(1, { criteria: needs('home') });
    expect(missingDesigns(r.context(), get(r, id))).toEqual([]);
    expect(() => r.tickets('design', id)).toThrow('has no designs folder');
  });
});

describe.concurrent('running a design ticket', () => {
  const ready = (r: Repo) => {
    r.ticket(1, { criteria: needs('home') });
    r.tickets('design', 'T-001');
    r.git('add', '-A');
    r.git('commit', '--quiet', '-m', 'Tickets');
    r.git('push', '--quiet', 'origin', 'main');
  };
  const file = (r: Repo) => `docs/tickets/${get(r, 'T-002').file}`;

  it('checks the drawing, waits for the owner, takes changes, and is released once approved', async () => {
    const r = make({ config: { designs: { ...designs, check: [{ name: 'pictures', run: ['node', '-e', 'require("fs").writeFileSync(process.argv[1] + "Drawn.png", process.argv[2])', '{folder}', '{name}'] }] }, gate: [{ name: 'never', run: ['node', '-e', 'process.exit(1)'] }], quickCheck: [{ name: 'never-too', run: ['node', '-e', 'process.exit(1)'] }] } });
    ready(r);
    const ticket = { ticketFile: file(r) };
    // The agent ticks everything, the approval too, and first leaves a file where it may not.
    r.plan({ 'T-002': [{ ...drawing, ...ticket, write: { ...drawing.write, 'app.js': 'x' } }, { ...ticket, remove: ['app.js'] }, { ...ticket, write: { 'designs/home/Main.png': 'bigger' } }] });
    const first = await r.cli(['run', 'T-002', '--once']);
    expect(first.status, first.out).toBe(1);
    expect(first.out).toContain('Design check failed at design');
    expect(first.out).toContain('needs your approval');
    const prompt = r.read('.cache/ticket-runs/T-002/attempt-1.prompt.txt');
    expect(prompt).toContain('a design, not a build');
    expect(prompt).toContain('`export home`');
    expect(get(r, 'T-002')).toMatchObject({ status: 'in-progress', review: [{ path: 'designs/home/Drawn.png' }, { path: 'designs/home/Main.png' }] });
    expect(get(r, 'T-002').criteria.map(({ checked }) => checked)).toEqual([true, true, false]);
    expect(r.read('designs/home/Drawn.png')).toBe('home');

    r.tickets('changes', 'T-002', 'Make it bigger');
    const second = await r.cli(['run', '--once']);
    expect(second.status, second.out).toBe(1);
    expect(get(r, 'T-002').criteria.at(-1)!.checked).toBe(false);

    r.tickets('approve', 'T-002');
    const done = await r.cli(['run', '--once']);
    expect(done.status, done.out).toBe(0);
    expect(r.git('show', 'main:designs/home/Main.png')).toBe('bigger');
    expect(get(r, 'T-002').status).toBe('done');
    expect(missingDesigns(r.context(), get(r, 'T-001'))).toEqual([]);
  });

  it('sends back a drawing with nothing to look at', async () => {
    const r = make();
    ready(r);
    const ticket = { ticketFile: file(r) };
    r.plan({ 'T-002': [{ ...ticket, write: { 'designs/home/README.md': 'Nothing yet.' } }, { ...ticket, write: { 'designs/home/Main.html': '<p>' } }] });
    const run = await r.cli(['run', 'T-002', '--once']);
    expect(run.out).toContain('There is nothing to look at');
    expect(run.out).toContain('needs your approval');
    expect(get(r, 'T-002').review).toMatchObject([{ path: 'designs/home/Main.html' }]);
  });

  it('keeps the gate for a ticket whose agent calls it a design', async () => {
    const r = make();
    const id = r.ticket(1);
    const own = JSON.stringify({ ...get(r, id), file: undefined, status: 'in-progress', design: 'designs/home/' });
    r.plan({ [id]: [{ ...drawing, write: { ...drawing.write, 'bad.txt': 'x', [`docs/tickets/${get(r, id).file}`]: own } }] });
    const run = await r.cli(['run', id, '--once', '--retries', '0']);
    expect(run.status).toBe(1);
    expect(run.out).toContain('failed the gate');
  });
});
