import { describe, expect, it } from 'vitest';
import { nextPatch, versionSourceFor } from '../src/release/versionSources.ts';

/** Writing must change the version characters and nothing else. */
function check(file: string, contents: string, from: string, expected: string) {
  const source = versionSourceFor(file);
  expect(source.read(contents)).toBe(from);
  const written = source.write(contents, '9.9.9');
  expect(written).toBe(expected);
  expect(source.read(written)).toBe('9.9.9');
}

describe('nextPatch', () => {
  it('bumps the patch and keeps suffixes', () => {
    expect(nextPatch('2.0.4')).toBe('2.0.5');
    expect(nextPatch('1.6.98-dev')).toBe('1.6.99-dev');
    expect(nextPatch('0.1.9-rc.1+build.5')).toBe('0.1.10-rc.1+build.5');
  });

  it('refuses what is not semver', () => {
    for (const version of ['1.2', 'v1.2.3', '1.0.0.dev0', 'next', '']) expect(() => nextPatch(version)).toThrow(/not MAJOR\.MINOR\.PATCH/);
  });
});

describe('package.json', () => {
  it('writes the top-level version only, keeping CRLF and indentation', () => {
    const contents = '{\r\n\t"config": { "version": "1.0.0" },\r\n\t"name": "version",\r\n\t"version":"1.0.0",\r\n\t"list": ["version", ":"]\r\n}\r\n';
    check('a/package.json', contents, '1.0.0', contents.replace('"version":"1.0.0"', '"version":"9.9.9"'));
  });

  it('says what is wrong', () => {
    const source = versionSourceFor('package.json');
    expect(() => source.read('{ "engines": { "version": "1.0.0" } }')).toThrow(/top level/);
    expect(() => source.read('{')).toThrow(/not valid JSON/);
    expect(() => source.write('{"version":"1.0.0"}', '1"')).toThrow(/Cannot write/);
  });
});

describe('pyproject.toml', () => {
  it('writes [project] and leaves dependencies, comments and strings alone', () => {
    const contents = `# version = "1.2.3"
[build-system]
requires = [
  "hatchling",
]

[project]
name = "demo"   # the name
description = """
[tool.poetry]
version = "1.2.3"
"""
classifiers = [
  # [not a table]
  "version = 1",
]
version = '1.2.3'  # keep me

[tool.other]
version = "1.2.3"

[[tool.index]]
version = "1.2.3"
`;
    check('pyproject.toml', contents, '1.2.3', contents.replace("version = '1.2.3'", "version = '9.9.9'"));
  });

  it('writes [tool.poetry], and both copies only while they agree', () => {
    const poetry = '[tool.poetry]\nversion = "0.3.0"\n\n[tool.poetry.dependencies]\nrequests = { version = "0.3.0" }\n';
    check('pyproject.toml', poetry, '0.3.0', poetry.replace('version = "0.3.0"\n\n', 'version = "9.9.9"\n\n'));
    const both = 'project.version = "1.0.0"\n[tool.poetry]\nversion = "1.0.0"\n';
    check('pyproject.toml', both, '1.0.0', both.replaceAll('1.0.0', '9.9.9'));
    const differ = '[project]\nversion = "1.0.0"\n[tool.poetry]\nversion = "2.0.0"\n';
    check('pyproject.toml', differ, '1.0.0', differ.replace('1.0.0', '9.9.9'));
  });

  it('explains a dynamic version', () => {
    expect(() => versionSourceFor('pyproject.toml').read('[project]\ndynamic = ["version"]\n')).toThrow(/dynamic/);
  });
});

describe('Cargo.toml', () => {
  it('writes [package] and never a dependency', () => {
    const contents = '[dependencies]\nserde = { version = "1.0.0" }\n\n[dependencies.tokio]\nversion = "1.0.0"\n\n[package]\nname = "demo"\nversion = "1.0.0"\n';
    check('Cargo.toml', contents, '1.0.0', contents.replace(/version = "1\.0\.0"\n$/, 'version = "9.9.9"\n'));
  });

  it('writes [workspace.package] when the package inherits it', () => {
    const contents = '[workspace.package]\r\nversion = "0.2.0"\r\n\r\n[package]\r\nversion.workspace = true\r\n';
    check('Cargo.toml', contents, '0.2.0', contents.replace('0.2.0', '9.9.9'));
  });

  it('refuses when there is nothing to write', () => {
    expect(() => versionSourceFor('Cargo.toml').read('[package]\nversion = { workspace = true }\n')).toThrow(/workspace/);
  });
});

describe('VERSION', () => {
  it('keeps the surrounding whitespace', () => {
    check('VERSION', '\uFEFF1.2.3-dev\r\n', '1.2.3-dev', '\uFEFF9.9.9\r\n');
    expect(() => versionSourceFor('VERSION').read('1.0.0\n2.0.0\n')).toThrow(/one version/);
  });

  it('refuses unknown files', () => {
    expect(() => versionSourceFor('setup.py')).toThrow(/package\.json, pyproject\.toml, Cargo\.toml, VERSION/);
  });
});
