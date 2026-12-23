import { agy } from './agy.ts';
import { claude } from './claude.ts';
import { codex } from './codex.ts';
import { opencode, throughOpencode } from './opencode.ts';
import { resolveCommand } from './process.ts';
import { stubProvider } from './stub.ts';
import type { ModelSpec, Provider } from './types.ts';

/** A ticket's recommendation, as tickets/schema.ts validates it. */
export type Recommended = { agent: string; model: string; effort?: string; why: string };

export type { Provider } from './types.ts';

export type Providers = Record<string, Provider>;

/** `agents.models`: provider id, then alias, then model id. */
export type ModelOverrides = Partial<Record<string, Record<string, string>>>;

/** A copy with the configured aliases: the adapters are shared by every context. */
function withModels(provider: Provider, overrides: Record<string, string> | undefined): Provider {
  if (!overrides) return provider;
  const added = Object.entries(overrides).map(([alias, id]): [string, ModelSpec] => {
    // Rates belong to a model id, not to its alias: another model's price would be wrong.
    const rates = Object.values(provider.models).find((model) => model.id === id)?.rates;
    return [alias, { id, ...(rates && { rates }) }];
  });
  return { ...provider, models: { ...provider.models, ...Object.fromEntries(added) } };
}

/** `agents.through`: provider id to how it runs. */
export type Routes = Partial<Record<string, 'direct' | 'opencode'>>;

/** The adapters a run can use. The test stub joins them only when FACTORY_STUB names its script. */
export function createProviders(env: NodeJS.ProcessEnv = process.env, models: ModelOverrides = {}, through: Routes = {}): Providers {
  const real = Object.fromEntries([codex, claude, agy, opencode].map((provider) => {
    const named = withModels(provider, models[provider.id]);
    return [provider.id, through[provider.id] === 'opencode' ? throughOpencode(named) : named];
  }));
  return { ...real, ...(env.FACTORY_STUB ? { stub: stubProvider(env.FACTORY_STUB, env) } : {}) };
}

/** The route to write on a run's record: only where the agent's name does not say it already. */
export const recordedRoute = (provider: Provider) => (provider.id === 'opencode' ? undefined : provider.route);

/** The executables a run of this agent needs. OpenCode runs Claude Code underneath, so Claude needs both. */
export const executables = ({ id, route }: Pick<Provider, 'id' | 'route'>): string[] =>
  route !== 'opencode' ? [id] : id === 'claude' ? ['opencode', 'claude'] : ['opencode'];

export const isInstalled = (provider: Pick<Provider, 'id' | 'route'>, env: NodeJS.ProcessEnv) =>
  executables(provider).every((command) => resolveCommand(command, env));

export type AgentSpec = { agent: string; model?: string; effort?: string };

/**
 * `agent[/model[/effort]]`. OpenCode's model ids hold slashes, so there it is `opencode/<model>[#<effort>]`.
 * Undefined when the text has neither shape.
 */
export function splitSpec(spec: string): AgentSpec | undefined {
  const [agent = '', ...rest] = spec.split('/');
  let model: string | undefined;
  let effort: string | undefined;
  if (agent === 'opencode') {
    const [name = '', level, extra] = rest.join('/').split('#');
    if (extra !== undefined) return undefined;
    // Trailing slashes are what is left of parts that were not given.
    [model, effort] = [name.replace(/\/+$/, ''), level];
  } else {
    if (rest.length > 2) return undefined;
    [model, effort] = rest;
  }
  return agent ? { agent, ...model && { model }, ...effort && { effort } } : undefined;
}

/** The text `splitSpec` reads back. Other agents keep an empty part in its place; OpenCode leaves it out. */
export function formatSpec({ agent, model, effort }: AgentSpec): string {
  if (agent !== 'opencode') return [agent, model ?? (effort === undefined ? undefined : ''), effort].filter((part) => part !== undefined).join('/');
  return model || effort ? `${agent}/${model ?? ''}${effort ? `#${effort}` : ''}` : agent;
}

export function getProvider(providers: Providers, id: string): Provider {
  const provider = providers[id];
  if (!provider) throw new Error(`--provider must be one of ${Object.keys(providers).join(', ')}.`);
  return provider;
}

/** A model alias from the provider's table, or any full model id passed through unchanged. */
export function resolveModel(providers: Providers, provider: Provider, name = provider.defaultModel): ModelSpec {
  // Another agent's alias would reach the CLI as an unknown model id and fail at launch (codex with `opus`).
  const owner = Object.values(providers).find((other) => other !== provider && name in other.models && !(name in provider.models));
  if (owner) throw new Error(`"${name}" is a ${owner.id} model, not a ${provider.id} one. Use --provider ${owner.id}, or one of: ${Object.keys(provider.models).join(', ')}.`);
  return provider.models[name] ?? Object.values(provider.models).find(({ id }) => id === name) ?? { id: name };
}

const knows = (provider: Provider, name: string) =>
  Object.hasOwn(provider.models, name) || Object.values(provider.models).some(({ id }) => id === name);

/**
 * Why `name` cannot be written down as this agent's model, or nothing. A hyphen marks a full model id, so a new
 * release needs no new factory while a mistyped alias is still caught.
 */
export function modelProblem(providers: Providers, provider: Provider, name: string): string | undefined {
  if (knows(provider, name)) return undefined;
  if (provider.id === 'opencode') return opencodeProblem(provider, name);
  const owner = Object.values(providers).find((other) => other !== provider && knows(other, name));
  if (!owner && name.includes('-')) return undefined;
  const wrong = owner ? `is a ${owner.id} model, not a ${provider.id} one` : `is not a ${provider.id} model`;
  return `"${name}" ${wrong}; ${provider.id} models are ${Object.keys(provider.models).join(', ')}, or a full model id`;
}

/** OpenCode takes a model of any company, always as `<provider>/<model>`. */
function opencodeProblem(provider: Provider, name: string): string | undefined {
  const [first = '', ...rest] = name.split('/');
  // `opencode/<alias>/high` is the other agents' shape, typed out of habit.
  if (rest.length === 1 && Object.hasOwn(provider.models, first)) return `"${name}" is not an opencode model; write an effort after a #: opencode/${first}#${rest[0]}`;
  if (/^[^\s/#]+(\/[^\s/#]+)+$/.test(name)) return undefined;
  const known = Object.keys(provider.models);
  return `"${name}" is not an opencode model; write ${known.length ? `${known.map((alias) => `opencode/${alias}`).join(', ')} or ` : ''}opencode/<provider>/<model>[#<effort>], such as opencode/deepseek/deepseek-v4.1-flash#high`;
}

export function resolveEffort(provider: Provider, effort = provider.defaultEffort): string {
  if (!provider.efforts.includes(effort)) throw new Error(`--effort for ${provider.id} must be one of ${provider.efforts.join(', ')}.`);
  return effort;
}

type Choice = { provider?: string; model?: string; effort?: string };

/**
 * The agent, model and effort for a ticket. Its recommendation applies unless `--agent` names another agent,
 * which then runs with its own defaults; `--model` and `--effort` override either. A ticket branch keeps the
 * agent it was started with.
 */
export function agentFor(
  { providers, defaultAgent }: { providers: Providers; defaultAgent: string },
  recommended: Recommended | undefined, choice: Choice, branchProvider?: string,
) {
  const id = branchProvider ?? choice.provider ?? recommended?.agent ?? defaultAgent;
  const provider: Provider = getProvider(providers, id);
  const follow = recommended?.agent === id ? recommended : undefined;
  const model = resolveModel(providers, provider, choice.model ?? follow?.model);
  const effort = resolveEffort(provider, choice.effort ?? follow?.effort);
  const source = !follow ? (choice.provider || branchProvider ? 'chosen agent' : 'default agent')
    : choice.model || choice.effort ? 'ticket recommendation, overridden' : 'ticket recommendation';
  return { provider, model, effort, source };
}

export type Agent = ReturnType<typeof agentFor>;
