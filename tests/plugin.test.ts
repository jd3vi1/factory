import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { findCommand } from '../src/cli/help.ts';
import { factoryCli } from '../src/cli/specs.ts';
import { tempRepo } from './helpers/repo.ts';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const plugin = join(repo, 'plugin');
const read = (...path: string[]) => readFileSync(join(repo, ...path), 'utf8');
const json = (...path: string[]) => JSON.parse(read(...path));

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'factory-plugin-'));
  temps.push(dir);
  return dir;
}

describe('manifests', () => {
  it('lists the plugin in the marketplace under its own name', () => {
    const market = json('.claude-plugin', 'marketplace.json');
    expect(market.name).toBe('jd3vi1');
    expect(market.owner.name).toBeTruthy();
    const [entry] = market.plugins;
    expect(entry.source).toBe('./plugin');
    expect(entry.name).toBe(json('plugin', '.claude-plugin', 'plugin.json').name);
    expect(existsSync(join(repo, entry.source, '.claude-plugin', 'plugin.json'))).toBe(true);
  });

  it('points the hook at a script that exists', () => {
    const [hook] = json('plugin', 'hooks', 'hooks.json').hooks.SessionStart[0].hooks;
    const script = /\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)/.exec(hook.command)![1]!;
    expect(existsSync(join(plugin, script))).toBe(true);
    expect(hook.timeout).toBeLessThanOrEqual(10);
  });

  it('gives every skill valid front matter named after its folder', () => {
    const folders = readdirSync(join(plugin, 'skills')).sort();
    expect(folders).toEqual(['factory', 'next', 'run', 'ticket']);
    for (const folder of folders) {
      const match = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(read('plugin', 'skills', folder, 'SKILL.md'));
      expect(match, folder).not.toBeNull();
      const fields = Object.fromEntries(match![1]!.split('\n').map((line) => {
        const [, key, value] = /^([a-z-]+): (.+)$/.exec(line)!;
        return [key!, value!];
      }));
      expect(fields.name).toBe(folder);
      // A colon followed by a space would end a plain YAML value.
      expect(fields.description).not.toMatch(/: /);
      expect(fields.description!.length).toBeLessThan(1536);
      if (folder !== 'factory') expect(fields['disable-model-invocation']).toBe('true');
    }
    for (const folder of ['run', 'ticket']) expect(read('plugin', 'skills', folder, 'SKILL.md')).toContain('$ARGUMENTS');
  });

  it('names only commands and options that exist, and keeps the run skill short', () => {
    const project = tempRepo({ remote: false });
    const cli = factoryCli(project.context());
    project.done();
    for (const folder of readdirSync(join(plugin, 'skills'))) {
      for (const [, name, rest] of read('plugin', 'skills', folder, 'SKILL.md').matchAll(/`factory ([a-z-]+)([^`]*)`/g)) {
        const spec = findCommand(cli, name!);
        expect(spec, `${folder}: factory ${name}`).toBeDefined();
        for (const [, option] of rest!.matchAll(/--([a-z-]+)/g)) expect(spec!.options?.map((one) => one.name), `${folder}: factory ${name}`).toContain(option);
      }
    }
    // It is there to save the user a window, not to cost them one: about 500 tokens.
    expect(read('plugin', 'skills', 'run', 'SKILL.md').length).toBeLessThan(2000);
  });
});

describe('session start hook', () => {
  const hookCommand: string = json('plugin', 'hooks', 'hooks.json').hooks.SessionStart[0].hooks[0].command;

  /** A repository folder, and a bin folder holding `node` and, unless omitted, a fake factory. */
  function project(config: string | undefined, fake?: string, name = 'factory') {
    const root = temp();
    const bin = temp();
    mkdirSync(join(root, '.git'));
    if (config !== undefined) writeFileSync(join(root, 'factory.config.json'), config);
    writeFileSync(join(bin, 'node'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
    if (fake !== undefined) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${fake}\n`);
      chmodSync(join(bin, name), 0o755);
    }
    return { root, bin };
  }

  function hook({ root, bin }: { root: string; bin: string }, cwd = root, env: Record<string, string> = {}) {
    const started = Date.now();
    const result = spawnSync('/bin/sh', ['-c', hookCommand], {
      cwd, encoding: 'utf8', timeout: 9000,
      env: { PATH: [bin, '/bin'].join(delimiter), CLAUDE_PLUGIN_ROOT: plugin, ...env },
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, milliseconds: Date.now() - started };
  }

  const silent = { status: 0, stdout: '', stderr: '' };

  it('prints the next ticket', () => {
    const made = project('{}', 'echo "T-1 $*"');
    mkdirSync(join(made.root, 'src'));
    const result = hook(made, join(made.root, 'src'));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('T-1 next --brief');
  });

  it('is silent without a config, and does not look past the repository', () => {
    const made = project(undefined, 'echo ran');
    expect(hook(made)).toMatchObject(silent);
    writeFileSync(join(made.root, 'factory.config.json'), '{}');
    const nested = join(made.root, 'other');
    mkdirSync(join(nested, '.git'), { recursive: true });
    expect(hook(made, nested)).toMatchObject(silent);
  });

  it('is silent when factory is not installed, node is missing or the config is broken', () => {
    expect(hook(project('{}'))).toMatchObject(silent);
    expect(hook(project('{ not json', 'echo ran'))).toMatchObject(silent);
    const made = project('{}', 'echo ran');
    rmSync(join(made.bin, 'node'));
    expect(hook(made)).toMatchObject(silent);
  });

  it('is silent when the command fails', () => {
    expect(hook(project('{}', 'echo oops; echo bad >&2; exit 1'))).toMatchObject(silent);
  });

  it('gives up on a command that takes too long, children included', () => {
    const result = hook(project('{}', 'echo early; sleep 30'));
    expect(result).toMatchObject(silent);
    expect(result.milliseconds).toBeLessThan(8000);
  }, 15_000);

  it('uses the configured command and drops the package manager header', () => {
    const config = JSON.stringify({ commands: { tickets: 'pm run tickets --' } });
    const made = project(config, 'printf "\\n> demo@1.0.0 tickets\\n> factory\\n\\n"; echo "$*"', 'pm');
    const result = hook(made);
    expect(result.stdout).toContain('run tickets -- next --brief');
    expect(result.stdout).not.toContain('demo@1.0.0');
  });

  it('finds a factory installed in the project', () => {
    const made = project('{}');
    const local = join(made.root, 'node_modules', '.bin');
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, 'factory'), '#!/bin/sh\necho local\n', { mode: 0o755 });
    expect(hook(made).stdout).toContain('local');
  });

  it('falls back to `next` when --brief is rejected', () => {
    const made = project('{}', 'if [ "$2" = "--brief" ]; then exit 1; fi; echo "plain $*"');
    expect(hook(made).stdout).toContain('plain next');
  });

  it('stays out of a session the runner started', () => {
    const made = project('{}', 'echo ran');
    expect(hook(made, made.root, { FACTORY_RUN: '1' })).toMatchObject(silent);
  });
});

describe('README', () => {
  it('lists exactly the CLI commands', () => {
    const names = [...read('README.md').matchAll(/^\| `factory ([a-z]+)/gm)].map((match) => match[1]);
    expect(names).toEqual([
      'list', 'next', 'show', 'new', 'edit', 'draft', 'design', 'import', 'accept', 'note', 'move', 'recommend', 'run', 'status', 'stop', 'agents', 'handoff', 'summary', 'usage',
      'review', 'diff', 'answer', 'approve', 'split', 'changes', 'merge', 'release', 'sync', 'gate', 'verify', 'verify', 'ports', 'ui', 'live', 'notify', 'init', 'settings', 'upgrade', 'doctor',
    ]);
  });
});
