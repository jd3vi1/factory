import { describe, expect, it } from 'vitest';
import { renderSuggestions, suggest, type AttemptRecord } from '../src/usage/suggest.ts';

const small = { agent: 'stub', model: 'small', effort: 'low' };
const big = { agent: 'stub', model: 'big', effort: 'high' };
let next = 0;

/** `count` tickets run by one setup, the first `passing` of them passing first time. */
function runs(config: typeof small, count: number, passing: number, extra: Partial<AttemptRecord> = {}): AttemptRecord[] {
  return Array.from({ length: count }, (_, index) => ({
    ...config, ticket: `T-${++next}`, epic: 'ui', passed: index < passing, seconds: 100, cost: { amount: 1, unit: 'usd' }, ...extra,
  }));
}

describe('suggest', () => {
  it('counts per ticket, attributing it to the setup that took it first', () => {
    const attempts: AttemptRecord[] = [
      { ...big, ticket: 'T-a', epic: 'ui', startedAt: '2026-01-01T02:00:00Z', passed: true, seconds: 30, cost: { amount: 2, unit: 'usd' } },
      { ...small, ticket: 'T-a', epic: 'ui', startedAt: '2026-01-01T01:00:00Z', passed: false, seconds: 10, cost: { amount: 1, unit: 'usd' } },
      { ...small, ticket: 'T-b', epic: 'ui', passed: true, seconds: 20, cost: { amount: 1, unit: 'usd' } },
    ];
    expect(suggest(attempts).workTypes).toEqual([{ workType: 'ui', configs: [{ ...small, sample: 2, firstPassRate: 0.5, retries: 0.5, seconds: 30, cost: { amount: 2, unit: 'usd', sample: 2 } }] }]);
  });

  it('proposes a switch only with enough tickets and a real difference', () => {
    expect(suggest([...runs(small, 8, 3), ...runs(big, 4, 4)]).changes).toEqual([]);
    expect(suggest([...runs(small, 8, 6), ...runs(big, 5, 4)]).changes).toEqual([]);
    const [change] = suggest([...runs(small, 8, 3), ...runs(big, 5, 5)]).changes;
    expect(change).toMatchObject({ workType: 'ui', from: { model: 'small' }, to: { model: 'big' } });
    expect(change!.why).toContain('first-pass 100% (5 tickets) against 38% (8)');
    expect(suggest([...runs(small, 8, 3), ...runs(big, 4, 4)], { minSample: 4 }).changes).toHaveLength(1);
  });

  it('switches for a saving at no worse a pass rate, never across cost units', () => {
    const current = { ui: big };
    const cheap = suggest([...runs(big, 5, 4), ...runs(small, 5, 4, { cost: { amount: 0.5, unit: 'usd' } })], { current });
    expect(cheap.changes[0]?.why).toContain('median cost 0.5 against 1 usd');
    const credits = runs(small, 5, 4, { cost: { amount: 0.1, unit: 'credits' } });
    expect(suggest([...runs(big, 5, 4), ...credits], { current }).changes).toEqual([]);
    const faster = suggest([...runs(big, 5, 4), ...runs(small, 5, 4, { seconds: 50, cost: { amount: 9, unit: 'credits' } })], { current });
    expect(faster.changes[0]?.why).toMatch(/median time 50s against 100s; costs not comparable/);
    expect(suggest([...runs(big, 5, 4), ...runs(small, 5, 4, { seconds: 50, cost: { amount: 3, unit: 'usd' } })], { current }).changes).toEqual([]);
    expect(suggest([...runs(big, 5, 4), ...runs(small, 5, 3, { seconds: 1, cost: { amount: 0.1, unit: 'usd' } })], { current }).changes).toEqual([]);
  });

  it('proposes nothing when the recommendation in force has too few runs', () => {
    expect(suggest([...runs(small, 8, 1), ...runs(big, 8, 8)], { current: { ui: { ...big, effort: 'low' } } }).changes).toEqual([]);
  });

  it('groups by epic or type', () => {
    const attempts = [...runs(small, 1, 1, { type: 'bug' }), ...runs(small, 1, 1, { epic: undefined, type: 'chore' }), ...runs(small, 1, 1, { epic: undefined })];
    expect(suggest(attempts).workTypes.map(({ workType }) => workType)).toEqual(['chore', 'other', 'ui']);
    expect(suggest(attempts, { by: 'type' }).workTypes.map(({ workType }) => workType)).toEqual(['bug', 'chore', 'other']);
  });

  it('turns repeats across tickets into rules', () => {
    const attempt = (ticket: string, extra: Partial<AttemptRecord>): AttemptRecord => ({ ...small, ticket, passed: false, seconds: 1, ...extra });
    const { rules } = suggest([
      attempt('T-1', { gateFailure: 'a.test.ts > adds; b.test.ts > waits; then stops', reviewNotes: ['Add a test.'] }),
      attempt('T-1', { gateFailure: 'a.test.ts > adds' }),
      attempt('T-2', { gateFailure: 'a.test.ts > adds; c.test.ts > x', reviewNotes: ['add a  test'] }),
      attempt('T-3', { gateFailure: 'a.test.ts > adds', reviewNotes: ['ADD A TEST!'] }),
      attempt('T-4', { gateFailure: 'lint', reviewNotes: ['name it better'] }),
      attempt('T-4', { gateFailure: 'lint' }),
      attempt('T-5', { gateFailure: 'lint' }),
    ]);
    expect(rules).toEqual([
      { kind: 'gate', tickets: ['T-1', 'T-2', 'T-3'], text: 'Before finishing, check that this passes: a.test.ts > adds' },
      { kind: 'review', tickets: ['T-1', 'T-2', 'T-3'], text: 'Reviews keep asking: Add a test.' },
    ]);
    expect(suggest([attempt('T-4', { gateFailure: 'lint' }), attempt('T-5', { gateFailure: 'lint' })], { minTickets: 2 }).rules).toHaveLength(1);
  });

  it('renders the figures, proposals and rules without changing its input', () => {
    const attempts = [...runs(small, 8, 3), ...runs(big, 5, 5), ...runs(small, 1, 0, { epic: 'api', cost: null, gateFailure: 'lint' })];
    const before = JSON.stringify(attempts);
    const text = renderSuggestions(suggest(attempts, { minTickets: 1 }));
    expect(JSON.stringify(attempts)).toBe(before);
    expect(text).toContain('stub/small/low: 8 tickets · first-pass 38% · 0.0 retries · median 1 usd · median 100s');
    expect(text).toContain('cost not comparable · median 100s · too few to compare');
    expect(text).toContain('ui: stub/small/low → stub/big/high (');
    expect(text).toContain('Before finishing, check that this passes: lint [T-');
    expect(renderSuggestions(suggest([]))).toBe('No recorded runs to learn from yet.');
  });
});
