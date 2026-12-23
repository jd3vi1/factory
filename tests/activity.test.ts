import { describe, expect, it } from 'vitest';
import { Activity, claudeTool, telling } from '../src/providers/activity.ts';
import { readShell, withoutSecrets } from '../src/providers/shell.ts';
import { duration, humanTimes, localTime, stamp } from '../src/times.ts';

const cwd = '/work/shop';
const acts = (command: string) => Object.fromEntries(Object.entries(readShell(command, cwd)).filter(([, list]) => list.length));

describe('reading a shell command', () => {
  it('tells looking, searching, changing and running apart', () => {
    expect(acts('cat src/a.ts | head -20; sed -n 1,40p /work/shop/src/b.ts')).toEqual({ reads: ['src/a.ts', 'src/b.ts'] });
    expect(acts('grep -rn "loadBasket\\|saveBasket" src | grep -v test')).toEqual({ searches: ['loadBasket'] });
    expect(acts("sed -i '' 's/a b/c/' src/a.ts && npm test 2>&1 | tail -5")).toEqual({ changes: ['src/a.ts'], runs: ['npm test'] });
    expect(acts('cd web && CI=1 timeout 60 npm run lint > /tmp/lint.txt 2>&1; echo done; git status --short')).toEqual({ runs: ['npm run lint'], reads: ['git status'] });
    expect(acts('for i in $(seq 9); do grep -q "ready now" out.log && break; sleep 5; done')).toEqual({ searches: ['ready now'] });
  });

  it('understands here-documents, scripts, nested quotes and a login shell', () => {
    expect(acts("cat > src/new.ts <<'E'\nrm -rf / ; it's text\nE\nnpm test")).toEqual({ changes: ['src/new.ts'], runs: ['npm test'] });
    expect(acts("python3 - <<'E'\nopen('src/pages/home.css','w')\nE")).toEqual({ runs: ['a python script on pages/home.css'] });
    expect(acts('echo "$(cat x.log | grep "a)b" | head)"; npm run build')).toEqual({ runs: ['npm run build'] });
    expect(acts('/bin/zsh -lc "git diff --check; npm run \\"type check\\""')).toEqual({ reads: ['git diff'], runs: ['npm run "type check"'] });
  });

  it('survives what it cannot read', () => {
    for (const odd of ['', '"', "'", '$(', '<<E', 'a <<E\nb', '((', '>', '\\', '| |', '&& ;']) expect(() => readShell(odd, cwd)).not.toThrow();
  });

  it('leaves out what looks like a secret', () => {
    expect(withoutSecrets('API_TOKEN=abc123 curl -H "Authorization: Bearer abcdefghijkl" https://me:pw@example.com')).not.toMatch(/abc|pw@/);
    expect(acts('deploy --password=hunter22 --to staging').runs![0]).toBe('deploy --password=… --to staging');
  });
});

describe('following an agent', () => {
  const follow = () => {
    let clock = Date.parse('2026-01-01T10:00:00Z');
    const lines: string[] = [], doing: string[] = [];
    const activity = new Activity({ cwd, now: () => clock, print: (line) => lines.push(line.replace(/^\d\d:\d\d {2}/, '')), onActivity: (one) => doing.push(one) });
    return { activity, lines, doing, wait: (seconds: number) => { clock += seconds * 1000; } };
  };

  it('gathers reading into one line and gives changes, commands and notes their own', () => {
    const { activity, lines, doing, wait } = follow();
    claudeTool(activity, 'Read', { file_path: '/work/shop/src/a.ts' });
    claudeTool(activity, 'Read', { file_path: '/work/shop/src/b.ts' });
    claudeTool(activity, 'Bash', { command: 'ls src/pages' });
    activity.note('The basket is there already; only the total is missing.');
    claudeTool(activity, 'Edit', { file_path: '/work/shop/src/a.ts' });
    claudeTool(activity, 'Bash', { command: 'npm test' }, '1');
    wait(72);
    activity.ended('1', true, 'Exit code 1\n\u001b[31mTests  1 failed | 11 passed\u001b[0m\nnpm error');
    activity.finish();
    expect(lines).toEqual([
      'Looked at src/a.ts, src/b.ts and src/pages', 'The basket is there already; only the total is missing.', 'Changed src/a.ts',
      'Running npm test', '  ✖ Failed after 1m 12s: Tests 1 failed | 11 passed', 'In all: read 3 files, ran 1 command, 1 of which failed.',
    ]);
    expect(doing).toContain('Running npm test');
  });

  it('is silent about a quick command that worked, and says a count when there is one', () => {
    const { activity, lines } = follow();
    activity.shell('cp a.txt b.txt', '1');
    activity.ended('1', false, '');
    activity.shell('npm test', '2');
    activity.ended('2', false, '12 passed');
    expect(lines).toEqual(['Running cp a.txt b.txt', 'Running npm test', '  → Finished after 0s: 12 passed']);
    expect(telling('one\nTypeError: x is not a function\nat y', true)).toBe('TypeError: x is not a function');
  });
});

describe('times', () => {
  it('are local, with the date only on another day, and exact for a browser', () => {
    const at = new Date(2026, 0, 4, 9, 5);
    expect(localTime(at, new Date(2026, 0, 4, 20))).toBe('09:05');
    expect(localTime(at, new Date(2026, 0, 6))).toBe('4 Jan 09:05');
    expect(stamp(at, {})).toBe('09:05');
    expect(stamp(new Date('2026-01-04T09:05:07.123Z'), { FACTORY_TIMES: 'iso' })).toBe('2026-01-04T09:05:07Z');
    const line = 'resetting 2026-01-04 12:15 UTC.';
    expect(humanTimes(line, {})).toBe(`resetting ${localTime(new Date('2026-01-04T12:15Z'))}.`);
    expect(humanTimes(line, { FACTORY_TIMES: 'iso' })).toBe(line);
    expect(humanTimes(`{"text":"${line}"}`, {})).toContain('UTC');
    expect([8, 60, 72, 3720].map(duration)).toEqual(['8s', '1m', '1m 12s', '1h 2m']);
  });
});
