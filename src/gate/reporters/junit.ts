/**
 * JUnit XML, as written by pytest, jest-junit, gotestsum and cargo-nextest (and most other runners).
 * pytest is the only command given a flag; other runners write the report the project configured.
 * pytest-timeout's `thread` method kills the process without writing a report: use `signal`.
 */
import { statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { freshReport, fromRoot, plainText, readReport } from './files.ts';
import type { Reporter, TestFailure } from './types.ts';
import { parseXml, type XmlNode } from './xml.ts';

const TIMEOUT = /\bTimeout \(?>\s*\d+(?:\.\d+)?\s*s\b|\bfrom pytest-timeout\b/;
const EXTENSIONS = ['.py', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.go', '.rs', '.java', '.kt', '.rb', '.php'];
/** Tools that run another command: `uv run pytest`. */
const WRAPPERS = ['uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'rye'];

const isPytestName = (token: string | undefined) => token !== undefined && /^(?:pytest|py\.test)(?:\.exe)?$/.test(basename(token));

export function isPytest(command: readonly string[]): boolean {
  if (isPytestName(command[0])) return true;
  if (command.some((token, index) => token === '-m' && command[index + 1] === 'pytest')) return true;
  if (!WRAPPERS.includes(basename(command[0] ?? ''))) return false;
  const run = command.indexOf('run');
  return run > 0 && command.slice(run + 1).some(isPytestName);
}

/** The report a pytest command already asks for, if it does. */
function ownJunitPath(command: readonly string[]): string | undefined {
  for (const [index, token] of command.entries()) {
    if (token.startsWith('--junitxml=') || token.startsWith('--junit-xml=')) return token.slice(token.indexOf('=') + 1);
    if (token === '--junitxml' || token === '--junit-xml') return command[index + 1];
  }
  return undefined;
}

const isFile = (root: string, path: string) => {
  try {
    return statSync(resolve(root, path)).isFile();
  } catch {
    return false;
  }
};

/** `src/a.test.ts`, or pytest's dotted `tests.test_a.TestThing`, when it names a file under `root`. */
function existingFile(value: string, root: string): string | undefined {
  if (!value) return undefined;
  if (EXTENSIONS.some((extension) => value.endsWith(extension)) && isFile(root, value)) return fromRoot(value, root);
  if (!/^[\w-]+(?:\.[\w-]+)*$/.test(value)) return undefined;
  const parts = value.split('.');
  for (let length = parts.length; length > 0; length--) {
    const path = `${parts.slice(0, length).join('/')}.py`;
    if (isFile(root, path)) return path;
  }
  return undefined;
}

function locate(testcase: XmlNode, suites: XmlNode[], root: string): string {
  const nearest = [...suites].reverse();
  const declared = [testcase, ...nearest].map((node) => node.attributes.file || node.attributes.filepath).find(Boolean);
  if (declared) return fromRoot(declared, root);
  const classname = testcase.attributes.classname ?? '';
  const names = [classname, ...nearest.map((node) => node.attributes.name ?? '')];
  // pytest names a module that failed to import in `name`, with an empty classname.
  const collected = classname ? [] : [testcase.attributes.name ?? ''];
  for (const name of [...collected, ...names]) {
    const found = existingFile(name, root);
    if (found) return found;
  }
  return names.find(Boolean) ?? '(unknown)';
}

function describe(node: XmlNode): string {
  const summary = plainText(node.attributes.message ?? '');
  const body = plainText(node.text);
  if (!body) return summary || node.attributes.type || 'failed';
  return !summary || body.includes(summary) ? body : `${summary}\n${body}`;
}

/** Failed and errored test cases, at any depth of nested suites. `system-out` and `system-err` are not read. */
export function readJunitFailures(xml: string, root: string): TestFailure[] {
  const failures: TestFailure[] = [];
  const problem = (node: XmlNode) => node.children.find(({ tag }) => tag === 'failure' || tag === 'error');
  const visit = (node: XmlNode, suites: XmlNode[]) => {
    for (const child of node.children) {
      if (child.tag === 'testcase') {
        const failed = problem(child);
        if (failed) failures.push({ file: locate(child, suites, root), name: child.attributes.name ?? '(unnamed)', message: describe(failed) });
      } else if (child.tag === 'failure' || child.tag === 'error') {
        // A suite that broke outside any test (a hook or an import).
        if (node.tag === 'testsuite') failures.push({ file: locate(child, suites, root), name: '(file)', message: describe(child) });
      } else if (child.tag === 'testsuite' || child.tag === 'testsuites') {
        visit(child, child.tag === 'testsuite' ? [...suites, child] : suites);
      }
    }
  };
  visit(parseXml(xml), []);
  return failures;
}

export const junit: Reporter = {
  id: 'junit',
  prepare({ reportPath, configuredReport, command = [], root }) {
    const pytest = isPytest(command);
    const own = pytest ? ownJunitPath(command) : undefined;
    // A command that already says where to write, or one we do not know, is left as it is.
    if (own !== undefined) return { args: [], reportPath: freshReport(own, root) };
    if (!pytest) return { args: [], reportPath: configuredReport === undefined ? undefined : freshReport(configuredReport, root) };
    const path = freshReport(configuredReport ?? reportPath, root);
    return { args: [`--junitxml=${path}`], reportPath: path };
  },
  read({ reportPath, root }) {
    const xml = readReport(reportPath, root);
    return xml ? readJunitFailures(xml, root) : [];
  },
  isTimeout: ({ message }) => TIMEOUT.test(message),
  /** Test files as positional arguments, which pytest and jest accept. */
  rerunArgs: (files) => [...files],
};
