import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { findRoot, loadConfig, parseConfig } from '../src/config/load.ts';
import { configSchema } from '../src/config/schema.ts';
import { accepts } from './helpers/jsonSchema.ts';

const published = JSON.parse(readFileSync(new URL('../schema.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const project = { ticketPrefix: 'T' };

const valid: Record<string, unknown> = {
  'the smallest': { project },
  'every section': {
    budget: { perRun: 10, perTicket: 2.5, unit: 'credits', assume: 1 },
    afterRelease: [{ name: 'browser', run: ['npm', 'run', 'e2e'] }],
    project: { name: 'Sample', ticketPrefix: 'T', ticketDigits: 2 },
    paths: { tickets: 'queue', log: 'LOG.md', logArchive: 'OLD.md' },
    git: { mode: 'pr', push: false, tag: 'release-{version}' },
    version: { source: 'package.json' },
    log: { keep: 5 },
    install: ['npm', 'ci'],
    commands: { tickets: 'npm run tickets --' },
    gate: [{ name: 'test', run: ['npm', 'test'], report: 'vitest-json', rerunTimeouts: true }],
    merge: { before: [{ name: 'version', run: ['npm', 'run', 'release'] }], after: [{ name: 'tag', run: ['npm', 'run', 'tag'] }] },
    quickCheck: [{ name: 'types', run: ['npm', 'run', 'typecheck'] }],
    verify: { commands: { unit: { run: ['npm', 'test'], failurePattern: 'FAIL' } } },
    ports: { reserved: [3000], probe: { web: 3100 }, perRun: { base: 4000, size: 10 } },
    designs: { folder: 'designs', command: 'npm run designs' },
    agents: { default: 'codex', models: { claude: { opus: 'claude-next-1' }, agy: {} }, claudeTools: [], maxMinutes: 5, idleMinutes: 2 },
    release: { requireCriteria: false, when: 'after-merge' },
    protected: ['factory.config.json'],
    review: { enabled: true },
    plan: { approval: true },
    prompt: { rules: ['Do {ticketId}.'] },
  },
  'OpenCode': {
    project,
    agents: {
      default: 'opencode', through: { claude: 'opencode', codex: 'direct' }, models: { opencode: { deep: 'deepseek/deepseek-v4.1-flash' } },
      opencode: { live: true, port: 4800, url: 'https://host.example', questionMinutes: 5, maxRetryWaitMinutes: 1 }, limits: { handoff: ['opencode'] },
    },
  },
};

const invalid: Record<string, unknown> = {
  'no project': {},
  'an unknown key': { project, extra: true },
  'an unknown nested key': { project, git: { branch: 'main' } },
  'a path outside the project': { project, paths: { tickets: '../outside' } },
  'an absolute path': { project, paths: { runs: '/tmp/runs' } },
  'a tag without the version': { project, git: { tag: 'v1' } },
  'an empty command': { project, gate: [{ name: 'test', run: [] }] },
  'a command given as a string': { project, install: 'npm ci' },
  'models for an unknown agent': { project, agents: { models: { other: {} } } },
  'an empty model id': { project, agents: { models: { claude: { opus: '' } } } },
  'an unknown route': { project, agents: { through: { claude: 'proxy' } } },
  'a route for OpenCode itself': { project, agents: { through: { opencode: 'opencode' } } },
  'an unknown notice': { project, notify: { on: ['everything'] } },
  'an unknown mode': { project, git: { mode: 'push' } },
  'an unknown reporter': { project, gate: [{ name: 'test', run: ['x'], report: 'tap' }] },
  'a port out of range': { project, ports: { probe: { web: 70000 } } },
};

describe('config', () => {
  it('keeps schema.json in step with the zod schema', () => {
    expect(published).toEqual(z.toJSONSchema(configSchema, { io: 'input', reused: 'ref' }));
  });

  it.each(Object.entries(valid))('%s is accepted by both', (_name, sample) => {
    expect(() => parseConfig(sample)).not.toThrow();
    expect(accepts(published, sample)).toBe(true);
  });

  it.each(Object.entries(invalid))('%s is refused by both', (_name, sample) => {
    expect(() => parseConfig(sample)).toThrow(/factory\.config\.json: /);
    expect(accepts(published, sample)).toBe(false);
  });

  it('refuses what a JSON schema cannot express', () => {
    expect(() => parseConfig({ project, agents: { opencode: { url: 'ssh://host.example' } } })).toThrow(/url/);
    expect(() => parseConfig({ project, tickets: { types: ['a', 'a'] } })).toThrow(/unique/);
    expect(() => parseConfig({ project, ports: { reserved: [3000], probe: { web: 3000 } } })).toThrow(/reserved/);
    expect(() => parseConfig({ project, gate: [{ name: 'test', run: ['x'], rerunTimeouts: true }] })).toThrow(/rerunTimeouts/);
  });

  it('fills in every default', () => {
    const config = parseConfig({ project, paths: { tickets: 'queue' } });
    expect(config.project.ticketDigits).toBe(3);
    expect(config.paths).toMatchObject({ tickets: 'queue', board: 'queue/BOARD.md', guide: 'AGENTS.md', runs: '.cache/ticket-runs' });
    expect(config.paths.log).toBeUndefined();
    expect(config.git).toEqual({ main: 'main', remote: 'origin', conflictRounds: 0, tag: 'v{version}', mode: 'local', push: true });
    expect(config.version.source).toBe('none');
    expect(config.commands.run).toBe('factory run');
    expect(config.tickets.statuses.done.id).toBe('done');
    expect(config.notify).toEqual({ on: ['limit'] });
    expect(config.agents.through).toEqual({ claude: 'direct', codex: 'direct', agy: 'direct' });
    expect(config.agents.opencode).toEqual({ live: false, port: 4799, questionMinutes: 30, maxRetryWaitMinutes: 5 });
  });

  it('finds the root from any folder inside the project, and names a broken file', () => {
    const root = mkdtempSync(join(tmpdir(), 'factory-config-'));
    try {
      mkdirSync(join(root, 'a/b'), { recursive: true });
      expect(findRoot(join(root, 'a/b'))).toBeUndefined();
      writeFileSync(join(root, 'factory.config.json'), '{');
      expect(findRoot(join(root, 'a/b'))).toBe(root);
      expect(() => loadConfig(root)).toThrow('invalid JSON');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
