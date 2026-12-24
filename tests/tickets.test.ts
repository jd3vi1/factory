import { afterAll, describe, expect, it } from 'vitest';
import { openCommand, openFiles } from '../src/cli/open.ts';
import { buildPrompt } from '../src/runner/prompt.ts';
import { decorate, painter, useColor } from '../src/style.ts';
import { renderBoard } from '../src/tickets/board.ts';
import { renderTicketList } from '../src/tickets/list.ts';
import { matchesEpic, missingDesigns, nextTicket, stuckReason } from '../src/tickets/queue.ts';
import { approvalCriteria, approvesWith, asksApproval, renderReview, reviewItems, waitingOnOwner } from '../src/tickets/review.ts';
import { parseTicket, readTicket } from '../src/tickets/store.ts';
import { brief, renderTicket, ticketDetails } from '../src/tickets/views.ts';
import { renderUsageReport } from '../src/usage/report.ts';
import { tempRepo } from './helpers/repo.ts';

const repo = tempRepo({ remote: false, config: { designs: { folder: 'designs', command: 'export it' } }, files: { 'designs/made/Main.png': '' } });
const ctx = repo.context();
afterAll(() => repo.done());

const fixture = {
  id: 'T-999', title: 'Example', type: 'chore', priority: 'P3', status: 'in-progress', epic: 'Tooling', created: '2026-01-04',
  what: 'Short description.\n\nLong detail.\nSource files: example.ts',
  startHere: ['example.ts'],
  criteria: [{ checked: true, text: 'Completed prerequisite' }, { checked: false, text: 'Open criterion\n  with a continuation' }],
  verify: ['npm test'],
  scope: 'Keep both themes.',
  notes: [{ date: '2026-01-01', text: 'Older decision' }, { date: '2026-01-02', text: 'Tests passed' }, { date: '2026-01-03', text: 'Run browser test next' }],
  agentUsage: [{
    startedAt: '2026-01-04T00:00:00.000Z', provider: 'codex', agent: 'Codex CLI', model: 'example-model', effort: 'medium',
    outcome: 'Check passed', seconds: 9, promptBytes: 172,
    tokens: { input: 100, cachedInput: 50, output: 20, reasoning: 7 },
    cost: { amount: 0.25, unit: 'credits', source: 'estimated', basis: 'Example rates' },
  }],
};
const FILE = 'T-999-example.json';
const parse = (fields: object = {}) => parseTicket(ctx, FILE, JSON.stringify({ ...fixture, ...fields }));
const ticket = parse();
const run = ticket.agentUsage![0]!;

describe('ticket files', () => {
  it('validates JSON and names the invalid file and field', () => {
    expect(ticket).toEqual({ ...fixture, file: FILE });
    expect(() => parseTicket(ctx, FILE, '{')).toThrow('invalid JSON');
    expect(() => parse({ criteria: [{ checked: 'yes', text: 'Work' }] })).toThrow('criteria.0.checked');
    expect(() => parseTicket(ctx, 'T-123-example.json', JSON.stringify(fixture))).toThrow('must start with T-999-');
    expect(() => parse({ dependsOn: ['268'] })).toThrow('dependsOn.0');
    expect(() => readTicket(ctx, '../BOARD')).toThrow('No ticket');
  });

  it('accepts only an agent’s own models and efforts', () => {
    const recommended = { agent: 'claude', model: 'opus', effort: 'high', why: 'Profiling.' };
    expect(() => parse({ recommended: { ...recommended, model: 'sol' } })).toThrow(/claude models are/);
    expect(() => parse({ recommended: { ...recommended, effort: 'huge' } })).toThrow(/claude efforts are/);
    expect(() => parse({ recommended: { ...recommended, agent: 'other' } })).toThrow();
    expect(brief(ctx, parse({ recommended }))).toContain('Recommended: claude opus, high effort: Profiling.');
  });
});

describe('views', () => {
  it('lists groups in board order and filters by epic and status', () => {
    const done = { ...ticket, id: 'T-998', status: 'done', epic: 'Design', version: '1.6.95-dev' };
    const all = renderTicketList(ctx, [done, ticket]);
    expect(all).toContain('2 tickets · 1 open · 1 closed');
    expect(all.indexOf(ticket.id)).toBeLessThan(all.indexOf(done.id));
    expect(all).toMatch(/T-998\s+P3\s+Example\s+chore\s+Design\s+1\.6\.95-dev/);
    expect(renderTicketList(ctx, [done, ticket], { epic: 'DESIGN', status: 'done' })).not.toContain(ticket.id);
    expect(renderTicketList(ctx, [ticket], { epic: 'unknown' })).toBe('No tickets in epics matching "unknown".');
    for (const columns of [40, 80, 112]) {
      expect(renderTicketList(ctx, [ticket], { columns }).split('\n').every((line) => line.length <= columns)).toBe(true);
    }
    expect(renderBoard(ctx, [done, ticket])).toContain('| [T-999](T-999-example.json) | Example | chore | P3 | Tooling |');
  });

  it('reports usage by ticket, agent and profile within the terminal width', () => {
    const other = { ...ticket, id: 'T-998', agentUsage: [{ ...run, provider: 'claude', model: 'm', outcome: 'Blocked' }] };
    const report = renderUsageReport(ctx, [ticket, other]);
    expect(report).toContain('Agent usage: 2 runs on 2 tickets');
    expect(report).toMatch(/Total\s+2\s+1\s+18s/);
    for (const columns of [60, 80]) {
      expect(renderUsageReport(ctx, [ticket, other], { columns }).split('\n').every((line) => line.length <= columns)).toBe(true);
    }
    expect(renderUsageReport(ctx, [ticket], { epic: 'none' })).toBe('No agent usage recorded in epics matching "none".');
  });

  it('keeps links, starting points and open items in the brief, and everything in the full view', () => {
    const out = brief(ctx, ticket);
    for (const part of ['Short description.', 'Source files: example.ts', 'Start here\n- example.ts', 'Verify\n- npm test', '1 open, 1 ticked', 'Latest note: 2026-01-03']) expect(out).toContain(part);
    expect(out).not.toMatch(/Long detail|Completed prerequisite|Older decision|example-model/);
    const full = renderTicket(ticket);
    expect(full).toContain('Older decision');
    expect(full).toContain('#1  2026-01-04 00:00 UTC · Codex CLI · example-model · medium effort → Check passed');
    expect(ticketDetails(ctx, ticket)).toMatchObject({ path: 'docs/tickets/T-999-example.json', recentNotes: fixture.notes.slice(1) });
  });

  it('puts the contract, the state and the failure in the prompt, without history or usage', () => {
    const prompt = buildPrompt(ctx, ticket, { progress: '## Current state\n\nVersion 1.0.0\n\n## Log\n\nOld notes.', version: '1.0.1', gateFailure: 'Regression in a.test.ts' });
    for (const part of ['You are working on ticket T-999, and only on it', 'docs/tickets/T-999-example.json', 'Keep both themes', 'Current state\nVersion 1.0.0', 'Regression in a.test.ts', 'package.json is already 1.0.1', 'LOG.md has']) expect(prompt).toContain(part);
    expect(prompt).not.toMatch(/Completed prerequisite|Older decision|example-model|Old notes/);
  });

  it('fills the project\'s own rules, port names included', () => {
    const own = tempRepo({ remote: false, config: { ports: { reserved: [3000], probe: { web: 3100 } }, prompt: { rules: ['{ticketId} on {port:web}, not {reservedPorts}; {unknown}; {verify}.'] } } });
    try {
      expect(buildPrompt(own.context(), ticket, {}).split('\n\n')[0]).toBe('T-999 on 3100, not 3000; {unknown}; factory verify.');
    } finally {
      own.done();
    }
  });
});

describe('queue', () => {
  const ready = { ...ticket, id: 'T-998', status: 'ready' };
  const options = { includeBacklog: true };

  it('takes in-progress, then ready, then backlog, by epic', () => {
    const backlog = { ...ticket, status: 'backlog', priority: 'P1' };
    expect(nextTicket(ctx, [backlog, ready, ticket], undefined, options)).toBe(ticket);
    expect(nextTicket(ctx, [backlog, ready], undefined, options)).toBe(ready);
    expect(nextTicket(ctx, [backlog])).toBeUndefined();
    expect(nextTicket(ctx, [{ ...ready, epic: 'Other' }, backlog], 'tooling', options)).toBe(backlog);
    expect(matchesEpic({ ...ticket, epic: 'Search' }, 'design, search')).toBe(true);
    expect(matchesEpic(ticket, ',')).toBe(true);
  });

  it('skips a ticket whose last run stopped blocked, until the owner asks for changes', () => {
    const stuck = { ...ticket, agentUsage: [{ ...run, outcome: 'Blocked' }] };
    const skipped: string[] = [];
    expect(nextTicket(ctx, [stuck, ready], undefined, { onSkip: (t, why) => skipped.push(`${t.id}: ${why}`) })).toBe(ready);
    expect(skipped).toEqual(['T-999: its last run stopped blocked; name it to run it again']);
    expect(nextTicket(ctx, [{ ...stuck, changes: 'Use other weights' }, ready])?.id).toBe('T-999');
    expect(stuckReason(ctx, { ...stuck, agentUsage: [...stuck.agentUsage, run] }, [])).toBeUndefined();
  });

  it('holds a ticket until its dependencies close and its design is exported', () => {
    const waiting = { ...ready, id: 'T-101', dependsOn: ['T-999'] };
    expect(stuckReason(ctx, waiting, [ticket, waiting])).toBe('waits on T-999');
    expect(stuckReason(ctx, waiting, [{ ...ticket, status: 'wontfix' }, waiting])).toBeUndefined();
    const needs = (text: string) => ({ ...ticket, criteria: [{ checked: false, text }] });
    expect(missingDesigns(ctx, needs('Made with /design and exported to designs/absent/'))).toEqual(['designs/absent/']);
    expect(missingDesigns(ctx, needs('Made with /design and exported to designs/made/'))).toEqual([]);
    expect(missingDesigns(ctx, needs('Matches designs/absent/Main.png'))).toEqual([]);
  });
});

describe('owner review', () => {
  const waiting = parse({
    criteria: [{ checked: false, text: 'The owner approved the sample.' }],
    notes: [{ date: '2026-01-09', text: 'See [sample](/tmp/sample.png), [guide](docs/guide.md) and [site](https://example.com).' }],
  });

  it('lists the files and the commands, and prefers recorded files', () => {
    expect(reviewItems(waiting).map(({ path }) => path)).toEqual(['/tmp/sample.png', 'docs/guide.md']);
    expect(reviewItems({ ...waiting, review: [{ path: 'a.md', what: 'Check a' }] })).toEqual([{ path: 'a.md', what: 'Check a' }]);
    const text = renderReview(ctx, waiting);
    for (const part of ['T-999 needs your approval', 'factory approve T-999', 'factory run --once', 'factory review T-999 --open', 'factory changes T-999']) expect(text).toContain(part);
    expect(renderReview(ctx, waiting, { styled: true })).toContain('\x1b]8;;file:///tmp/sample.png\x07');
    expect(renderReview(ctx, ticket)).toBe('T-999 is not waiting on owner approval.');
  });

  it('knows when only the owner is left', () => {
    expect(approvalCriteria(waiting)).toHaveLength(1);
    expect(waitingOnOwner(ctx, waiting)).toBe(true);
    expect(waitingOnOwner(ctx, { ...waiting, changes: 'Bigger.' })).toBe(false);
    expect(waitingOnOwner(ctx, { ...waiting, answer: 'Bigger.' })).toBe(false);
    expect(waitingOnOwner(ctx, ticket)).toBe(false);
    // Nothing was built that could be approved.
    expect(waitingOnOwner(ctx, { ...waiting, status: 'ready', agentUsage: [] })).toBe(false);
  });

  it('takes only a plain yes to an approval question as the approval', () => {
    const asked = { ...waiting, status: 'needs-human', question: 'Do you approve the sample as drawn?' };
    expect(asksApproval(ctx, asked)).toBe(true);
    for (const yes of ['Looks good', 'looks good!', 'Yes, approved.', 'LGTM', 'ok, go ahead', 'Approve it, thanks']) expect(approvesWith(asked, yes), yes).toBe(true);
    for (const no of ['', 'no', 'Looks good, but make it bigger', 'not approved', 'Yes to the first, no to the second', 'good?', 'What is the 24 px turn?']) expect(approvesWith(asked, no), no).toBe(false);
    for (const other of [{ question: 'Which colour?' }, { criteria: ticket.criteria }, { plan: { text: 'x', approved: false } }]) {
      expect(asksApproval(ctx, { ...asked, ...other })).toBe(false);
      expect(approvesWith({ ...asked, ...other }, 'yes')).toBe(false);
    }
  });
});

describe('terminal output', () => {
  it('is plain unless asked, and colors headings and the project\'s commands', () => {
    expect(painter(false).ok('Done')).toBe('✔ Done');
    expect(useColor({ isTTY: false })).toBe(false);
    expect(decorate(brief(ctx, ticket), false)).toBe(brief(ctx, ticket));
    expect(decorate('Title\nRun factory show T-1 now', true, ['factory'])).toContain('\x1b[32mfactory show T-1 now');
  });

  it('opens files with the OS default or the named app, and returns the failures', () => {
    expect(openCommand('/a.md', 'linux', undefined)).toEqual(['xdg-open', ['/a.md']]);
    expect(openCommand('/a.md', 'darwin', 'Editor')).toEqual(['open', ['-a', 'Editor', '/a.md']]);
    expect(openCommand('a.md', 'win32', undefined)).toEqual(['explorer', ['a.md']]);
    const fake = ((_c: string, args: string[]) => ({ status: args.at(-1) === '/bad' ? 1 : 0 })) as never;
    expect(openFiles(['/a', '/bad'], fake)).toEqual(['/bad']);
  });
});
