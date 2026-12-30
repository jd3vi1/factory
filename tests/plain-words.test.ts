/** The words for someone who does not program: who writes them, how they travel, and what the simple view makes of them. */
import { afterEach, describe, expect, it } from 'vitest';
import { draftSchema, parseDraft } from '../src/draft/shape.ts';
import { buildPrompt } from '../src/runner/prompt.ts';
import { answerTicket } from '../src/tickets/human.ts';
import { readTicket } from '../src/tickets/store.ts';
import { uiState } from '../src/state/state.ts';
import { today } from '../src/ui/views.ts';
// @ts-expect-error The page's modules are plain JavaScript.
import { afterYes, asks, headline, markOf, standing, technical, unsettled, updateLeft, updateNews } from '../templates/ui/asks.js';
import { tempRepo, type Repo } from './helpers/repo.ts';

let repo: Repo;
afterEach(() => repo?.done());
const project = (config = {}) => { repo = tempRepo({ remote: false, config: { git: { mode: 'local' }, ...config } }); };
type Item = { kind: string; id: string; name: string };
const shown = () => { const view = today(uiState(repo.context())); return { view, items: (asks(view) as Item[]).map(({ kind, id, name }) => [kind, id, name]) }; };

describe('plainWords', () => {
  it('is off: agents are asked nothing more', () => {
    project();
    repo.ticket(1);
    const ctx = repo.context();
    expect(ctx.config.plainWords).toBe(false);
    expect(draftSchema(ctx).properties).not.toHaveProperty('plain');
    expect(buildPrompt(ctx, readTicket(ctx, 'T-001'), {})).not.toContain('"plain"');
  });

  it('on, asks a run and a draft for them', () => {
    project({ plainWords: true });
    repo.ticket(1);
    const ctx = repo.context();
    expect(draftSchema(ctx).required).toContain('plain');
    expect(buildPrompt(ctx, readTicket(ctx, 'T-001'), {})).toContain('set "plain" in the ticket file');
    const draft = { title: 'A', what: 'B' };
    expect(parseDraft({ ...draft, plain: { title: 'Easy', about: 'It is easy.' } }).plain).toEqual({ title: 'Easy', about: 'It is easy.' });
    // Without them the draft is still a good one.
    expect(parseDraft({ ...draft, plain: { title: '' } }).plain).toBeUndefined();
  });

  it('forgets the choices with the question they belong to', () => {
    project();
    repo.ticket(1, { status: 'needs-human', question: 'Which one?', plain: { title: 'Easy', choices: [{ label: 'This one' }] } });
    const ctx = repo.context();
    answerTicket(ctx, readTicket(ctx, 'T-001'), 'This one');
    expect(readTicket(ctx, 'T-001')).toMatchObject({ answer: 'This one', plain: { title: 'Easy' } });
    expect(readTicket(ctx, 'T-001').plain).not.toHaveProperty('choices');
  });
});

describe('the simple view', () => {
  it('asks what a person can settle, in their words, and leaves the rest to someone technical', () => {
    project();
    repo.ticket(1, { status: 'needs-human', question: 'Which one?', plain: { title: 'Easy', choices: [{ label: 'This one' }] } });
    repo.ticket(2, { status: 'needs-human', question: 'Right?', plan: { text: '1. Do it.', approved: false } });
    repo.ticket(3, { status: 'backlog', draft: true });
    repo.ticket(4, { status: 'backlog', draft: true, source: { kind: 'github', url: 'https://github.com/example/shop/issues/1' } });
    const { view, items } = shown();
    expect(items).toEqual([['answer', 'T-001', 'Easy'], ['plan', 'T-002', 'Sample 2'], ['draft', 'T-003', 'Sample 3']]);
    expect(view.needs[0]!.words!.choices).toEqual([{ label: 'This one' }]);
    expect(technical(view)).toBe(1);
  });

  it('reads the words an agent left on its branch', () => {
    project();
    repo.ticket(1);
    repo.git('switch', '--quiet', '-c', 'stub/T-001');
    repo.write('docs/tickets/T-001-sample.json', JSON.stringify({ ...JSON.parse(repo.read('docs/tickets/T-001-sample.json')) as object, status: 'needs-human', question: 'Which?', plain: { title: 'From the branch' } }));
    repo.commit('asked');
    repo.git('switch', '--quiet', 'main');
    expect(shown().items).toEqual([['answer', 'T-001', 'From the branch']]);
  });

  it('leaves out what was just settled, until its run asks again', () => {
    const at = (kind: string, one: object) => ({ kind, id: 'T-001', one });
    const before = at('approve', { at: '10:00', attempts: 1 }), thanks = { id: 'T-001', mark: (markOf as (item: object) => string)(before) };
    const left = (item: object) => (unsettled as (items: object[], thanks: object | null) => object[])([item], thanks).length;
    expect(left(before)).toBe(0);
    expect(left(at('answered', { at: '10:00', attempts: 1 }))).toBe(0);
    expect(left(at('approve', { at: '10:05', attempts: 2 }))).toBe(1);
  });

  it('offers an update in both views', () => {
    const news = (today: object, simple: boolean) => (updateNews as (today: object, first: string, simple: boolean) => { press: string | null; words: string })({ factory: '1.0.0', installed: null, ...today }, '1.0.0', simple);
    const cases: [object, string | null][] = [
      [{ update: { latest: '1.1.0', state: 'waiting' } }, 'update'], [{ update: { latest: '1.1.0', state: 'failed' } }, 'failed'],
      [{ update: { latest: '1.1.0', state: 'installing' } }, null], [{ installed: '1.1.0' }, 'restart'], [{ factory: '1.1.0' }, 'reload'],
    ];
    for (const [today, press] of cases) for (const simple of [true, false]) {
      expect(news(today, simple).press).toBe(press);
      expect(news(today, simple).words).not.toBe('');
    }
    expect(news({}, true).words).toBe('');
  });

  it('says how long an update still takes', () => {
    const left = (seconds: number, usualMs?: number) => (updateLeft as (update: object, now: number) => string)({ startedAt: '2026-01-01T10:00:00.000Z', usualMs }, Date.parse('2026-01-01T10:00:00.000Z') + seconds * 1000);
    expect([left(0, 150_000), left(95, 150_000), left(120, 150_000), left(200, 150_000), left(5)]).toEqual(['About 3 minutes left.', 'About a minute left.', 'Less than a minute left.', 'It takes a little longer than last time.', 'It can take a few minutes.']);
  });

  it('says where work stands without the board\'s own terms', () => {
    expect([0, 1, 3, 9].map((n) => (headline as (n: number) => string)(n))).toEqual(['Nothing needs you', 'One thing needs you', 'Three things need you', '9 things need you']);
    const row = { group: 'next', needs: null, stopped: null, waitingOn: [], noDesign: false, draft: false };
    const say = (change: object) => (standing as (row: object, names: Map<string, string>) => string)({ ...row, ...change }, new Map([['T-004', 'Checkout']]));
    expect(say({})).toBe('Not started yet');
    expect(say({ waitingOn: ['T-004'] })).toBe('Comes after: Checkout');
    expect(say({ group: 'needs', needs: 'merge' })).toContain('technical');
    expect(say({ group: 'needs', stopped: 'limit' })).toContain('technical');
    // A project that merges by itself says so before the yes.
    expect(afterYes({ git: { mode: 'merge' } })).toContain('by itself');
    expect(afterYes({ git: { mode: 'local' } })).toContain('someone technical');
  });
});
