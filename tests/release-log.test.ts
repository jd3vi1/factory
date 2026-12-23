import { describe, expect, it } from 'vitest';
import { archiveLog, isNewestEntry, logEntryUnfinished, openLogEntry, type LogSettings } from '../src/release/log.ts';
import { renderStatus, statusData, type RunStatus } from '../src/runner-status/status.ts';

const log: LogSettings = { path: 'LOG.md', archivePath: 'OLD.md', keep: 40, heading: 'Log', stateHeading: 'Current state', versionRow: 'Version', archiveHeading: 'Log archive' };
const template = '```md\n### <version> — <date> — <title>\n\n- Built: TODO\n```\n';
const old = '### 1.0.0 — 2026-01-01 — Start\n\n- Built: the start.\n';
const newer = '### 1.0.1 — 2026-01-02 — Next\n\n- Built: the next.\n';
const open = (text: string) => openLogEntry(log, text, '1.0.2', '2026-01-03', { id: 'T-002', title: 'New' });
const headings = (text: string) => text.match(/^### .*$/gm)!.map((line) => line.split(' ')[1]);

describe('log entries around a template', () => {
  it.each([
    ['below the template', `# P\n\n## Log\n\n${template}\n${newer}\n${old}`, ['<version>', '1.0.2', '1.0.1', '1.0.0']],
    ['above the template', `# P\n\n## Log\n\n${newer}\n${old}\n${template}`, ['1.0.2', '1.0.1', '1.0.0', '<version>']],
    ['on both sides', `# P\n\n## Log\n\n${newer}\n${template}\n${old}`, ['1.0.2', '1.0.1', '<version>', '1.0.0']],
    ['with no template', `# P\n\n## Log\n\n${newer}\n${old}`, ['1.0.2', '1.0.1', '1.0.0']],
  ])('opens the newest entry on top: %s', (_name, text, order) => {
    const opened = open(text);
    expect(headings(opened)).toEqual(order);
    expect(isNewestEntry(log, opened, '1.0.2')).toBe(true);
    expect(logEntryUnfinished(log, opened)).toBe(true);
    expect(logEntryUnfinished(log, opened.replace('- Built: TODO\n- Checked: TODO', '- Built: x\n- Checked: y'))).toBe(false);
    expect(open(opened)).toBe(opened);
  });

  it('moves a misplaced entry to the top and keeps later sections', () => {
    const text = `# P\n\n## Log\n\n${newer}\n### 1.0.2 — 2026-01-03 — New\n\n- Built: it.\n\n## Notes\n\nKeep.\n`;
    const opened = open(text);
    expect(headings(opened)).toEqual(['1.0.2', '1.0.1']);
    expect(opened.endsWith('- Built: the next.\n\n## Notes\n\nKeep.\n')).toBe(true);
    const empty = open('# P\n\n## Log\n\n## Notes\n\nKeep.\n');
    expect(empty.indexOf('### 1.0.2')).toBeLessThan(empty.indexOf('## Notes'));
  });

  it('archives old entries but not the template', () => {
    const { progress, archive, moved } = archiveLog(log, `# P\n\n## Log\n\n${newer}\n${old}\n${template}`, '', 1);
    expect(moved).toBe(1);
    expect(progress).toContain('<version>');
    expect(archive).toContain('1.0.0');
    expect(archive).not.toContain('<version>');
    expect(headings(open(progress))).toEqual(['<version>', '1.0.2', '1.0.1']);
  });
});

describe('how a run ended', () => {
  const base: RunStatus = { ticket: 'T-1', provider: 'stub', model: 'm', pid: 1, startedAt: '2026-01-01T00:00:00.000Z', lastOutputAt: '2026-01-01T00:00:00.000Z', phase: 'agent', branch: 'b', worktree: '/w' };
  const view = (phase: string, alive: boolean) => statusData([{ ...base, phase }], { alive: () => alive })[0]!;

  it('says finished, stopped or dead', () => {
    expect(view('finished', false)).toMatchObject({ state: 'finished' });
    expect(view('finished', false).resume).toBeUndefined();
    expect(view('stopped', false)).toMatchObject({ state: 'stopped', resume: 'cd /w && factory run T-1' });
    expect(view('gate', false)).toMatchObject({ state: 'dead', resume: 'cd /w && factory run T-1' });
    // The run is over, even while its queue goes on with other tickets.
    expect(view('waiting for you', true)).toMatchObject({ state: 'stopped', resume: 'cd /w && factory run T-1' });
    expect(renderStatus([{ ...base, phase: 'waiting for you' }], { alive: () => false })).toContain('T-1  waiting for you · stub m');
    expect(view('gate', true).state).toBe('running');
    const text = renderStatus([{ ...base, phase: 'finished' }], { alive: () => false });
    expect(text).toContain('T-1  finished · stub m');
    expect(text).not.toContain('resume');
    expect(renderStatus([base], { alive: () => false })).toContain('dead · agent');
  });
});
