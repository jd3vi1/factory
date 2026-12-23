/** How the board's page reads a run's output and names a job, with invented output. */
import { describe, expect, it } from 'vitest';
// @ts-expect-error The page's modules are plain JavaScript.
import { drafted, glance, jobTitle, readable, tail } from '../templates/ui/glance.js';

type Row = { id: string; at?: string; tone: string; words: string };
const rows = (...lines: string[]) => (glance(lines.join('\n')) as Row[]).map(({ id, tone, words }) => ({ id, tone, words }));
const at = (second: number) => `2026-01-01T10:00:${String(second).padStart(2, '0')}Z  `;

describe('glance', () => {
  it('keeps what the agent said and changed, and how commands ended', () => {
    expect(rows(
      'Running T-001 — Add a basket (stub, echo)',
      `${at(1)}Looked at package.json`,
      `${at(2)}The ticket is clear.`,
      `${at(3)}Changed src/basket.js`,
      `${at(4)}Changed src/total.js`,
      `${at(5)}Running node --test`,
      `${at(7)}  → Finished after 2s: 4 tests passed`,
      `${at(8)}Running npm run lint`,
      `${at(9)}  ✖ Failed after 1m 2s`,
    ).map(({ tone, words }) => `${tone}: ${words}`)).toEqual([
      'head: Running T-001 — Add a basket (stub, echo)',
      'note: The ticket is clear.',
      'file: Changed src/basket.js, src/total.js',
      'good: node --test: 4 tests passed (2s)',
      'bad: npm run lint failed (1m 2s)',
    ]);
  });

  it('tells the checks, the ways a run ends, and which ticket a line is of', () => {
    expect(rows(
      `[T-002] ${at(1)}› test…`,
      `[T-002] ${at(2)}  passed after 3s`,
      '[T-002] ✔ Gate passed in 3s.',
      '[T-003] ✖ Gate failed at test in 1s.',
      '! The agent is at 71% of its weekly limit.',
      '✖ T-004  needs you: Which colour?',
      '  an indented line of a tool',
    )).toEqual([
      { id: 'T-002', tone: 'check', words: 'Check test, passed after 3s' },
      { id: 'T-002', tone: 'good', words: 'Gate passed in 3s.' },
      { id: 'T-003', tone: 'bad', words: 'Gate failed at test in 1s.' },
      { id: '', tone: 'warn', words: 'The agent is at 71% of its weekly limit.' },
      { id: '', tone: 'warn', words: 'T-004  needs you: Which colour?' },
    ]);
  });

  it('keeps the further lines of what the agent said with it', () => {
    expect(rows(`${at(1)}Two things:`, '       the second one')).toEqual([{ id: '', tone: 'note', words: 'Two things:\nthe second one' }]);
  });
});

describe('readable', () => {
  it('puts the times of a run in this time zone, and leaves other text', () => {
    const shown = readable('2026-01-01T10:00:00Z  Started\nresets 2026-01-01 12:30 UTC, see 2026-01-01T10:00:00Z.') as string;
    expect(shown).not.toContain('UTC');
    expect(shown).toContain('  Started');
    expect(shown).toContain('see 2026-01-01T10:00:00Z.');
  });
});

describe('the output and the job in words', () => {
  it('draws only the last lines, and says how many are left out', () => {
    expect(tail('a\nb\nc\n', 2)).toEqual({ hidden: 1, text: 'b\nc' });
    expect(tail('a', 2)).toEqual({ hidden: 0, text: 'a' });
  });

  it('finds the ticket a drafting run wrote', () => {
    expect(drafted('Drafting…\nDrafted docs/tickets/T-021-search.json. It cost $0.10.')).toBe('T-021');
    expect(drafted('Revised docs/tickets/T-002-basket.json.')).toBe('T-002');
    expect(drafted('No ticket was written.')).toBeNull();
  });

  it('names each kind of job', () => {
    const name = (kind: string, ids: string[] = [], epic?: string) => jobTitle({ kind, ids, epic }) as string;
    expect([name('run', ['T-001']), name('run', ['T-001', 'T-002']), name('run', [], 'Reports'), name('draft'), name('verify-main'), name('merge', ['T-011'])])
      .toEqual(['Building T-001', 'Building 2 tickets', 'Building the queue, Reports', 'Drafting a ticket', 'Checks on main', 'Merging T-011']);
  });
});
