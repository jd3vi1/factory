import { agy } from './agy.ts';
import { claude } from './claude.ts';
import { codex } from './codex.ts';
import { stubProvider } from './stub.ts';
import type { ModelSpec, Provider } from './types.ts';

/** A ticket's recommendation, as tickets/schema.ts validates it. */
export type Recommended = { agent: string; model: string; effort?: string; why: string };

export type { Provider } from './types.ts';

export type Providers = Record<string, Provider>;

/** The adapters a run can use. The test stub joins them only when FACTORY_STUB names its script. */
export function createProviders(env: NodeJS.ProcessEnv = process.env): Providers {
  return { codex, claude, agy, ...(env.FACTORY_STUB ? { stub: stubProvider(env.FACTORY_STUB, env) } : {}) };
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
