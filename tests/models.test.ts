/** `agents.models` and full model ids in tickets and commands. */
import { afterAll, describe, expect, it } from 'vitest';
import { renderHelp } from '../src/cli/help.ts';
import { factoryCli } from '../src/cli/specs.ts';
import { parseConfig } from '../src/config/load.ts';
import { draftTicket } from '../src/draft/draft.ts';
import { agentFor, createProviders, resolveModel } from '../src/providers/index.ts';
import { parseHandoff } from '../src/runner/handoff.ts';
import { parseTicket } from '../src/tickets/store.ts';
import { tempRepo } from './helpers/repo.ts';

const repo = tempRepo({ config: { agents: { models: { claude: { myalias: 'claude-next-1' } } } } });
afterAll(() => repo.done());

const project = { ticketPrefix: 'T' };
const plain = createProviders({});
const parse = (recommended: object) => parseTicket(repo.context(), 'T-999-example.json', JSON.stringify({
  id: 'T-999', title: 'Example', type: 'feature', status: 'ready', priority: 'P2', epic: 'Sample', created: '2026-01-01',
  what: '', criteria: [], recommended: { why: 'x', ...recommended },
}));

describe('agents.models', () => {
  it('takes aliases by known agent, each a single-line id', () => {
    expect(() => parseConfig({ project, agents: { models: { claude: { opus: 'a-1' }, codex: {}, agy: { big: 'b-2' } } } })).not.toThrow();
    for (const models of [{ other: {} }, { claude: { opus: '' } }, { claude: { opus: 'a\nb' } }, { claude: { 'bad name': 'a-1' } }]) {
      expect(() => parseConfig({ project, agents: { models } })).toThrow(/factory\.config\.json: /);
    }
  });

  it('adds and replaces aliases on a copy, dropping the rates of another model', () => {
    const changed = createProviders({}, { codex: { sol: 'gpt-next-1', terra: 'gpt-6.1-terra', same: 'gpt-6.2-sol', fresh: 'gpt-next-2' } });
    const models = changed.codex!.models;
    expect(models.sol).toEqual({ id: 'gpt-next-1' });
    expect(models.fresh).toEqual({ id: 'gpt-next-2' });
    expect(models.terra).toEqual(plain.codex!.models.terra);
    expect(models.same).toEqual(plain.codex!.models.sol);
    expect(agentFor({ providers: changed, defaultAgent: 'codex' }, undefined, {}).model.id).toBe('gpt-next-1');
    expect(createProviders({}).codex!.models).toEqual(plain.codex!.models);
  });

  it('changes nothing without the setting', () => {
    expect(createProviders({}, {})).toEqual(plain);
    expect(Object.fromEntries(Object.entries(plain.claude!.models).map(([alias, { id }]) => [alias, id])))
      .toEqual({ opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5', fable: 'claude-fable-5-2' });
  });

  it('reaches the context, so help lists a configured alias', () => {
    const ctx = repo.context();
    expect(resolveModel(ctx.providers, ctx.providers.claude!, 'myalias').id).toBe('claude-next-1');
    expect(renderHelp(factoryCli(ctx), 'run', { columns: 100 }).replace(/\s+/g, ' ')).toContain('myalias (claude-next-1)');
  });
});

describe('full model ids', () => {
  it('are accepted in a recommendation, and typos and other agents’ models are not', () => {
    for (const model of ['opus', 'myalias', 'claude-next-1', 'claude-opus-5-6', 'claude-unheard-of-9']) {
      expect(() => parse({ agent: 'claude', model })).not.toThrow();
    }
    expect(() => parse({ agent: 'claude', model: 'opsu' })).toThrow(/claude models are opus, .*myalias, or a full model id/);
    expect(() => parse({ agent: 'claude', model: 'sol' })).toThrow(/is a codex model, not a claude one/);
    expect(() => parse({ agent: 'claude', model: 'gpt-6.2-sol' })).toThrow(/is a codex model/);
    expect(() => parse({ agent: 'codex', model: 'myalias' })).toThrow(/is a claude model/);
  });

  it('are checked the same way by --agent and --handoff', async () => {
    const ctx = repo.context();
    expect(parseHandoff(ctx.providers, 'codex/gpt-next-1/high')).toMatchObject({ model: 'gpt-next-1' });
    expect(() => parseHandoff(ctx.providers, 'codex/trera')).toThrow(/codex models are/);
    await expect(draftTicket(ctx, { text: 'x', agent: 'claude/opsu' })).rejects.toThrow(/claude models are/);
    await expect(draftTicket(ctx, { text: 'x', agent: 'codex/claude-next-1' })).rejects.toThrow(/is a claude model/);
  });

  it('can be recommended for a ticket and run', { timeout: 60_000 }, async () => {
    const id = repo.ticket(1);
    repo.tickets('recommend', id, 'stub/stub-echo-2', 'Newer.');
    expect(() => repo.tickets('recommend', id, 'stub/ecoh', 'Typo.')).toThrow(/stub models are echo/);
    repo.commit('recommend');
    repo.plan({ [id]: [{ write: { 'a.txt': 'a\n' } }] });
    const ran = await repo.cli(['run', id]);
    expect(ran.status, ran.out).toBe(0);
    expect(repo.readTicket(id).agentUsage).toMatchObject([{ model: 'stub-echo-2', outcome: 'Check passed' }]);
  });
});
