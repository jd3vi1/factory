import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeFailures, isPytest, junit, logTail, onlyTimeouts, plain, reporterFor, vitestJson } from '../src/gate/reporters/index.ts';
import { parseXml } from '../src/gate/reporters/xml.ts';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'reporters-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const put = (path: string, contents = '') => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), contents);
  return join(root, path);
};
const readJunit = (xml: string) => junit.read({ reportPath: put('report.xml', xml), log: '', root });

const PYTEST = `<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="1" failures="2" tests="4">
<testcase classname="tests.test_math.TestSum" name="test_adds" time="0.001"><failure message="assert 2 == 3&#10; +  where 2 = add(1, 1)">def test_adds():
&gt;       assert add(1, 1) == 3
E       assert 2 == 3

tests/test_math.py:8: AssertionError</failure></testcase>
<testcase classname="tests.test_slow" name="test_waits" time="1.0"><failure message="Failed: Timeout (&gt;1.0s) from pytest-timeout.">tests/test_slow.py:4: Failed</failure><system-out>&lt;failure&gt;not me&lt;/failure&gt;</system-out></testcase>
<testcase classname="" name="tests.test_broken" time="0.000"><error message="collection failure">ImportError while importing test module '#x1B[31mtests/test_broken.py#x1B[0m'.</error></testcase>
<testcase classname="tests.test_math" name="test_ok" time="0.001"><system-out><![CDATA[<error message="no"/>]]></system-out></testcase>
<testcase classname="tests.test_math" name="test_skipped"><skipped type="pytest.skip" message="later"/></testcase>
</testsuite></testsuites>`;

const JEST = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="jest tests" tests="2" failures="1">
  <testsuite name="math" errors="0" failures="1" tests="2">
    <testcase classname="math adds numbers" name="math adds numbers" time="0.002" file="${'ROOT'}/src/math.test.js">
      <failure>Error: expect(received).toBe(expected)

Expected: &quot;3&quot;
Received: &quot;2&quot;
    at Object.toBe (${'ROOT'}/src/math.test.js:3:19)
    at Promise.then (${'ROOT'}/node_modules/jest-circus/run.js:1:1)</failure>
    </testcase>
    <testcase classname="math subtracts" name="math subtracts" time="0.001"/>
  </testsuite>
</testsuites>`;

const GOTESTSUM = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites tests="2" failures="2" errors="0" time="0.5">
	<testsuite tests="2" failures="2" time="0.010" name="example.com/shop/cart">
		<properties><property name="go.version" value="go1.23"></property></properties>
		<testcase classname="example.com/shop/cart" name="TestTotal" time="0.000">
			<failure message="Failed" type=""><![CDATA[=== RUN   TestTotal
    cart_test.go:12: total = 1, want <2> & more
--- FAIL: TestTotal (0.00s)
]]></failure>
		</testcase>
		<testcase classname="example.com/shop/cart" name="TestEmpty/zero" time="0.000"><failure message="Failed" type=""></failure></testcase>
	</testsuite>
</testsuites>`;

const NEXTEST = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="nextest-run" tests="3" failures="1" errors="0">
    <testsuite name="shop::api" tests="3" disabled="0" errors="0" failures="1">
        <testcase name="tests::rejects_empty" classname="shop::api" timestamp="2026-01-01T00:00:00Z" time="0.01">
            <failure type="test failure with exit code 101" message="thread 'tests::rejects_empty' panicked at tests/api.rs:9:5">thread 'tests::rejects_empty' panicked at tests/api.rs:9:5:
assertion failed</failure>
            <system-err>noise</system-err>
        </testcase>
        <testcase name="tests::flaky" classname="shop::api"><flakyFailure type="x">first try</flakyFailure></testcase>
        <testcase name="tests::fine" classname="shop::api"/>
    </testsuite>
</testsuites>`;

describe('junit', () => {
  it('reads pytest reports, mapping dotted classnames to files', () => {
    put('tests/test_math.py');
    put('tests/test_slow.py');
    put('tests/test_broken.py');
    const failures = readJunit(PYTEST);
    expect(failures.map(({ file, name }) => `${file} ${name}`)).toEqual([
      'tests/test_math.py test_adds', 'tests/test_slow.py test_waits', 'tests/test_broken.py tests.test_broken',
    ]);
    expect(failures[0]!.message).toContain('assert 2 == 3');
    expect(failures[0]!.message).toContain('>       assert add(1, 1) == 3');
    expect(failures[2]!.message).toContain("'tests/test_broken.py'");
    expect(failures.map((failure) => junit.isTimeout(failure))).toEqual([false, true, false]);
  });

  it('reads the older pytest-timeout wording', () => {
    expect(junit.isTimeout({ file: 'a', name: 'b', message: 'Failed: Timeout >2.0s' })).toBe(true);
    expect(junit.isTimeout({ file: 'a', name: 'b', message: 'assert Timeout > s' })).toBe(false);
  });

  it('reads jest-junit, preferring the file attribute', () => {
    const failures = readJunit(JEST.replaceAll('ROOT', root));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ file: 'src/math.test.js', name: 'math adds numbers' });
    expect(failures[0]!.message).toContain('Expected: "3"');
  });

  it('finds a jest-junit file named by the suite', () => {
    put('src/a.test.ts');
    const xml = '<testsuites><testsuite name="src/a.test.ts"><testcase classname="a b" name="c"><failure>x</failure></testcase></testsuite></testsuites>';
    expect(readJunit(xml)[0]!.file).toBe('src/a.test.ts');
  });

  it('reads gotestsum, keeping CDATA as written', () => {
    const failures = readJunit(GOTESTSUM);
    expect(failures.map(({ name }) => name)).toEqual(['TestTotal', 'TestEmpty/zero']);
    expect(failures[0]!.file).toBe('example.com/shop/cart');
    expect(failures[0]!.message).toContain('total = 1, want <2> & more');
    expect(failures[0]!.message.startsWith('Failed\n')).toBe(true);
    expect(failures[1]!.message).toBe('Failed');
  });

  it('reads cargo-nextest and ignores flaky passes and system output', () => {
    const failures = readJunit(NEXTEST);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ file: 'shop::api', name: 'tests::rejects_empty' });
    expect(failures[0]!.message).not.toContain('noise');
  });

  it('reads nested suites and suite-level errors', () => {
    const xml = `<testsuites><testsuite name="outer" file="outer.py"><testsuite name="inner"><testcase name="deep"><error message="boom"/></testcase></testsuite></testsuite>
      <testsuite name="hooks"><error message="setup failed"/></testsuite></testsuites>`;
    expect(readJunit(xml)).toEqual([
      { file: 'outer.py', name: 'deep', message: 'boom' },
      { file: 'hooks', name: '(file)', message: 'setup failed' },
    ]);
  });

  it('keeps what it can from a truncated report and never throws', () => {
    expect(readJunit('<testsuite><testcase name="a"><failure message="m"><![CDATA[half')).toEqual([{ file: '(unknown)', name: 'a', message: 'm\nhalf' }]);
    expect(readJunit('not xml <<< &bogus; </x>')).toEqual([]);
    expect(parseXml('<a x="1 > 0" y=\'&#x41;&#66;\'/>').children[0]!.attributes).toEqual({ x: '1 > 0', y: 'AB' });
  });

  it('recognises pytest commands', () => {
    for (const command of [['pytest', '-q'], ['/venv/bin/pytest'], ['python3', '-m', 'pytest'], ['uv', 'run', 'pytest'], ['poetry', 'run', 'python', '-m', 'pytest']]) {
      expect(isPytest(command), command.join(' ')).toBe(true);
    }
    for (const command of [['pip', 'install', 'pytest'], ['npm', 'test'], ['uv', 'add', 'pytest'], ['cargo', 'nextest', 'run']]) {
      expect(isPytest(command), command.join(' ')).toBe(false);
    }
  });

  it('adds the flag only for pytest, and otherwise reads the configured report', () => {
    const reportPath = join(root, 'runs', 'junit.xml');
    expect(junit.prepare({ reportPath, command: ['pytest'] })).toEqual({ args: [`--junitxml=${reportPath}`], reportPath });
    expect(junit.prepare({ reportPath, command: ['npm', 'test'], configuredReport: 'out/j.xml', root })).toEqual({ args: [], reportPath: join(root, 'out/j.xml') });
    expect(junit.prepare({ reportPath, command: ['pytest', '--junitxml=own.xml'], root })).toEqual({ args: [], reportPath: join(root, 'own.xml') });
    expect(junit.prepare({ reportPath, command: ['pytest'], configuredReport: 'out/p.xml', root })).toEqual({ args: [`--junitxml=${join(root, 'out/p.xml')}`], reportPath: join(root, 'out/p.xml') });
    expect(junit.prepare({ reportPath, command: ['npm', 'test'] })).toEqual({ args: [], reportPath: undefined });
  });
});

describe('stale reports', () => {
  it('are deleted by prepare, so a run that writes nothing reads as nothing', () => {
    const stale = put('out/j.xml', PYTEST);
    const run = junit.prepare({ reportPath: join(root, 'unused.xml'), configuredReport: 'out/j.xml', root });
    expect(existsSync(stale)).toBe(false);
    expect(junit.read({ reportPath: run.reportPath, log: '', root })).toEqual([]);

    const json = put('v.json', JSON.stringify({ testResults: [{ name: 'a', status: 'failed' }] }));
    const vitest = vitestJson.prepare({ reportPath: json });
    expect(vitestJson.read({ reportPath: vitest.reportPath, log: '', root })).toEqual([]);
  });
});

describe('vitest-json', () => {
  const report = () => JSON.stringify({
    testResults: [
      { name: `${root}/tests/a.test.ts`, status: 'failed', assertionResults: [
        { status: 'passed', fullName: 'a works' },
        { status: 'failed', fullName: 'a waits', failureMessages: ['\u001b[31mError: Test timed out in 5000ms.\u001b[39m'] },
      ] },
      { name: `${root}/tests/b.test.ts`, status: 'failed', message: 'Cannot find module', assertionResults: [] },
    ],
  });

  it('reads failed tests and files that broke outside a test', () => {
    const failures = vitestJson.read({ reportPath: put('v.json', report()), log: '', root });
    expect(failures).toEqual([
      { file: 'tests/a.test.ts', name: 'a waits', message: 'Error: Test timed out in 5000ms.' },
      { file: 'tests/b.test.ts', name: '(file)', message: 'Cannot find module' },
    ]);
    expect(onlyTimeouts(vitestJson, failures)).toBe(false);
    expect(onlyTimeouts(vitestJson, failures.slice(0, 1))).toBe(true);
    expect(onlyTimeouts(vitestJson, [])).toBe(false);
  });

  it('gives its flags and rerun arguments', () => {
    const run = vitestJson.prepare({ reportPath: join(root, 'v.json') });
    expect(run.args).toContain(`--outputFile.json=${join(root, 'v.json')}`);
    expect(vitestJson.rerunArgs!(['x.test.ts'])).toEqual(['--maxWorkers=1', 'x.test.ts']);
  });

  it('treats a half-written report as no failures', () => {
    expect(vitestJson.read({ reportPath: put('v.json', '{"testRes'), log: '', root })).toEqual([]);
  });
});

describe('plain, lookup and description', () => {
  it('has no report and no rerun', () => {
    expect(plain.prepare({ reportPath: 'x' })).toEqual({ args: [] });
    expect(plain.read({ log: '', root })).toEqual([]);
    expect(plain.rerunArgs).toBeUndefined();
  });

  it('looks reporters up by id', () => {
    expect(reporterFor('junit')).toBe(junit);
    expect(() => reporterFor('toString')).toThrow(/vitest-json, junit, plain/);
  });

  it('describes failures briefly and says how many it left out', () => {
    const failures = Array.from({ length: 40 }, (_, index) => ({ file: 'a.py', name: `test ${index}`, message: ['boom', ...Array(20).fill('line')].join('\n') }));
    const text = describeFailures(failures, 400);
    expect(text).toContain('FAIL a.py > test 0\nboom');
    expect(text).toMatch(/and \d+ more; see the log\./);
    expect(text.length).toBeLessThan(450);
  });

  it('tails a log', () => {
    expect(logTail(put('check.log', 'x'.repeat(10) + '\u001b[31mend\u001b[0m\n'), 13)).toBe('end');
    expect(logTail(join(root, 'none.log'))).toBe('');
  });
});
