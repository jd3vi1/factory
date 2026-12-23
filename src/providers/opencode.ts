/** OpenCode: an agent of its own for open models, and the other way to run the agents that have a CLI. */
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import type { Tokens } from '../usage/usage.ts';
import { runLive } from '../live/run.ts';
import { Activity, opencodeTool } from './activity.ts';
import { claude, claudeEnv } from './claude.ts';
import { answers, askAgain, readAnswer, withAnswerFormat } from './opencode-answer.ts';
import { cliVersion, runJsonLines } from './process.ts';
import { brief } from './shell.ts';
import { OUT_OF_USAGE, parseResult, traceEvents, type Provider, type RunOutput, type RunRequest, type RunStats } from './types.ts';

const EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
/** A retry further off than this is not worth holding the run open for. */
const MAX_RETRY_WAIT_MS = 5 * 60_000;
const NOT_READY = /exited before reporting readiness/;
/** The error types that mean the account, plan or free allowance is used up. */
const OUT = new Set(['quota', 'chatgpt-limit', 'chatgpt-workspace-limit', 'free-limit', 'go-limit', 'budget-limit', 'model-budget-limit'].map((type) => `provider.${type}`));

type SessionError = { type?: string; message?: string; retryAfterMs?: number };
type Part = {
  tool?: string; text?: string; id?: string; cost?: number;
  tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
  state?: {
    status?: string; input?: Record<string, unknown>; output?: unknown; error?: unknown;
    time?: { start?: number; end?: number };
    metadata?: { metadata?: { exit?: unknown; status?: string; files?: { file?: string }[] } };
  };
};

const outOfUsage = ({ type = '', message = '' }: SessionError) => OUT.has(type) || OUT_OF_USAGE.test(message);

/** What went wrong in plain words, with what to do about it. */
function explain({ type, message = type ?? 'unknown error' }: SessionError, ref: string): string {
  const [model = ref] = ref.split('#');
  const said = brief(message, 200);
  if (type === 'provider.auth') return `OpenCode is not signed in to ${model.split('/')[0]} (${said}). Run \`opencode\`, then /connect, and run this again.`;
  if (type === 'provider.no-route' && /variant/i.test(message)) return `OpenCode has no such effort for ${model} (${said}). Use --effort default, or another effort.`;
  if (type === 'provider.no-route') return `OpenCode does not offer ${model} now (${said}). Name another with --model; \`opencode models\` lists them.`;
  return `OpenCode: ${said}`;
}

/** Reads OpenCode's `run --format json` events, live or saved. A run through the server writes the same lines. */
export function collect(modelId: string) {
  let sessionId: string | undefined;
  let lastText: string | undefined;
  let error: (SessionError & { at: number }) | undefined;
  let tokens: Required<Tokens> | null = null;
  let spent = 0;
  let toolTime: number | undefined;
  const stats: RunStats & { tools: Record<string, number> } = { calls: 0, tools: {} };
  return {
    /** The time of the event being told to `Activity`, so that a command's duration is its own. */
    now: () => toolTime ?? Date.now(),
    observe(event: Record<string, unknown>, activity?: Activity) {
      if (typeof event.sessionID === 'string' && event.sessionID) sessionId = event.sessionID;
      const part = (event.part ?? {}) as Part;
      if (event.type === 'step_start') error = undefined;
      else if (event.type === 'error') error = { ...(event.error as SessionError), at: typeof event.timestamp === 'number' ? event.timestamp : Date.now() };
      else if (event.type === 'step_finish' && part.tokens) {
        const { input = 0, output = 0, reasoning = 0, cache: { read = 0, write = 0 } = {} } = part.tokens;
        const context = input + read + write;
        tokens ??= { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 };
        tokens.input += context;
        tokens.cachedInput += read;
        tokens.cacheWrite! += write;
        tokens.output += output + reasoning;
        tokens.reasoning! += reasoning;
        spent += part.cost ?? 0;
        stats.calls++;
        stats.baselineContext ??= context;
        stats.peakContext = Math.max(stats.peakContext ?? 0, context);
      } else if (event.type === 'text' && part.text?.trim()) {
        lastText = part.text;
        if (!parseResult(readAnswer(part.text))) activity?.note(part.text);
      } else if (event.type === 'tool_use' && part.tool) {
        stats.tools[part.tool] = (stats.tools[part.tool] ?? 0) + 1;
        if (!activity) return;
        const { status, input = {}, output, error: failed, time, metadata: { metadata = {} } = {} } = part.state ?? {};
        // A call that failed changed and read nothing; a command that failed still ran.
        if (status === 'error' && part.tool !== 'shell') return;
        toolTime = time?.start;
        opencodeTool(activity, part.tool, input, part.id, (metadata.files ?? []).flatMap(({ file }) => file ?? []));
        toolTime = time?.end;
        // Moved to the background, so how it ends is not known here.
        if (part.id && metadata.status !== 'running') {
          activity.ended(part.id, status === 'error' || (typeof metadata.exit === 'number' && metadata.exit !== 0), String(output ?? failed ?? ''));
        }
        toolTime = undefined;
      }
    },
    output() {
      const data = lastText === undefined ? undefined : readAnswer(lastText);
      const result = parseResult(data);
      const limit = error && !result && outOfUsage(error)
        ? { resetsAt: error.retryAfterMs ? Math.ceil((error.at + error.retryAfterMs) / 1000) : null, message: explain(error, modelId) }
        : undefined;
      const commands = Object.values(stats.tools).reduce((total, count) => total + count, 0);
      const { cacheWrite, reasoning, ...counted } = tokens ?? { cacheWrite: 0, reasoning: 0 };
      return {
        failure: error && explain(error, modelId),
        ...(limit ? { limit } : {}),
        result,
        data,
        sessionId,
        tokens: tokens && { ...counted, ...(cacheWrite ? { cacheWrite } : {}), ...(reasoning ? { reasoning } : {}) } as Tokens,
        // 0 is what an account on a plan reports for another agent's model (no slash): the runner then estimates.
        ...(tokens && (spent > 0 || modelId.includes('/')) ? { cost: { amount: spent, unit: 'usd' as const, source: 'reported' as const, basis: 'OpenCode' } } : {}),
        commands,
        modelCalls: stats.calls,
        shellCommands: stats.tools.shell ?? 0,
        stats,
      };
    },
  };
}

/** `provider/model` or `provider/model#effort`, as OpenCode takes it. */
export function modelRef(agent: string, model: string, effort: string): string {
  const prefix = { opencode: '', codex: 'openai/', claude: 'claude-agent/', agy: 'google/' }[agent];
  if (prefix === undefined) throw new Error(`${agent} cannot run through OpenCode. Set agents.through.${agent} to "direct".`);
  const ref = `${prefix}${model}`;
  return effort && effort !== 'default' ? `${ref.split('#')[0]}#${effort}` : ref;
}

/**
 * Settings for factory's runs only, added to what the user keeps in the same variable. Nothing is written to disk and
 * their own files, instructions and logins are read as usual.
 */
export function opencodeEnv(env: NodeJS.ProcessEnv, ref: string, live = false): NodeJS.ProcessEnv {
  type Config = { permissions?: unknown[]; providers?: Record<string, { models?: Record<string, object> }> };
  let theirs: Config;
  try {
    theirs = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}') as Config;
  } catch {
    console.error('OPENCODE_CONFIG_CONTENT is not plain JSON, so factory adds no settings of its own to this run. Remove its comments and trailing commas.');
    return env;
  }
  // OpenCode lists only what Claude Code last told it about, so the ids factory sends are declared to it. All of them,
  // since a server that stays up serves later runs too.
  const agent = theirs.providers?.['claude-agent'];
  const sent = ref.startsWith('claude-agent/') ? [ref.slice('claude-agent/'.length).split('#')[0]!] : [];
  const variants = claude.efforts.map((effort) => ({ id: effort, settings: { effort } }));
  const models = Object.fromEntries([...Object.values(claude.models).map(({ id }) => id), ...sent].map((id) => [id, { variants }]));
  return {
    ...env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...theirs,
      update: 'disable',
      snapshots: false,
      share: 'disabled',
      automations: false,
      // With nobody to answer, the question belongs on the ticket.
      ...(live ? {} : { permissions: [...theirs.permissions ?? [], { action: 'question', resource: '*', effect: 'deny' }] }),
      providers: { ...theirs.providers, 'claude-agent': { ...agent, models: { ...models, ...agent?.models } } },
    }),
  };
}

type Stopped = Pick<RunOutput, 'failure' | 'limit'>;

/** What to make of a retry that is too far off to wait for. */
function tooLong(event: Record<string, unknown>, maxWaitMs: number, ref: string): Stopped | undefined {
  const at = event.nextRetryAt;
  if (event.type !== 'retry' || typeof at !== 'number' || at - Date.now() <= maxWaitMs) return undefined;
  const error = (event.error ?? {}) as SessionError;
  if (outOfUsage(error)) {
    const message = explain(error, ref);
    return { failure: message, limit: { resetsAt: Math.ceil(at / 1000), message } };
  }
  return { failure: `The provider asked OpenCode to wait ${Math.round((at - Date.now()) / 60_000)} min before trying again (${brief(error.message ?? error.type ?? '', 160)}). Run this again later, or name another model with --model.` };
}

type Ask = { prompt: string; resume?: string; trace?: string };

/** One process, or one turn on the live server. */
async function ask(
  request: RunRequest, ref: string, { prompt, resume, trace }: Ask, onEvent: (event: Record<string, unknown>) => void, signal: AbortSignal,
): Promise<{ launched: boolean; failure?: string; sleptSeconds?: number; sessionId?: string }> {
  const { cwd, env, timeoutMs, idleMs, onHeartbeat, live } = request;
  if (live) {
    const [name = '', variant] = ref.split('#');
    const slash = name.indexOf('/');
    const model = { providerID: name.slice(0, slash), id: name.slice(slash + 1), ...(variant ? { variant } : {}) };
    return runLive({ ...request, prompt, resume, tracePath: trace, live }, model, onEvent, { signal });
  }
  for (let first = true; ; first = false) {
    let events = 0;
    let stderr = '';
    const run = await runJsonLines('opencode', [
      'run', '--standalone', '--auto', '--format', 'json', '--model', ref, ...resume ? ['--session', resume] : [], '--', prompt,
    ], cwd, (event) => { events++; onEvent(event); }, {
      trace, maxMs: timeoutMs, idleMs, env, onHeartbeat, signal, onStderr: (text) => { stderr = `${stderr}${text}`.slice(-2000); },
    });
    // Two first starts at once on an empty data folder can trip over each other; a later one does not.
    if (first && run.failure && !events && NOT_READY.test(stderr)) {
      await delay(500 + Math.random() * 2000);
      continue;
    }
    const last = stderr.trim().split('\n').at(-1);
    return !events && last && /^exit /.test(run.failure ?? '') ? { ...run, failure: `OpenCode stopped (${run.failure}): ${brief(last, 200)}` } : run;
  }
}

async function runOpencode(agent: string, request: RunRequest): Promise<RunOutput> {
  const { cwd, model, effort, schemaPath, tracePath, env, onActivity, live, claudeOptions } = request;
  const ref = modelRef(agent, model.id, effort);
  const schema = readFileSync(schemaPath, 'utf8');
  const stream = collect(agent === 'opencode' ? ref : model.id);
  const activity = new Activity({ cwd, onActivity, now: stream.now });
  const maxWaitMs = request.opencode?.maxRetryWaitMs ?? MAX_RETRY_WAIT_MS;
  const stop = new AbortController();
  let stopped: Stopped | undefined;
  const onEvent = (event: Record<string, unknown>) => {
    stream.observe(event, activity);
    stopped ??= tooLong(event, maxWaitMs, ref);
    if (stopped) stop.abort();
  };
  const own: RunRequest = {
    ...request,
    env: opencodeEnv({ ...(env ?? process.env), ...(agent === 'claude' ? claudeEnv(claudeOptions) : {}) }, ref, Boolean(live)),
  };
  const version = cliVersion('opencode', cwd, own.env);
  let run = await ask(own, ref, { prompt: withAnswerFormat(request.prompt, schema), resume: request.resume, trace: tracePath }, onEvent, stop.signal);
  let slept = run.sleptSeconds ?? 0;
  let output = stream.output();
  const session = run.sessionId ?? output.sessionId;
  if (run.launched && !run.failure && !output.failure && !stopped && session && !answers(output.data, schema)) {
    activity.other('No readable answer; asking for it once more.');
    // Each ask writes its trace afresh, so the second goes beside the first and is then added to it.
    const again = tracePath && `${tracePath}.again`;
    run = await ask(own, ref, { prompt: askAgain(schema), resume: session, trace: again }, onEvent, stop.signal);
    if (again && existsSync(again)) {
      appendFileSync(tracePath, readFileSync(again));
      rmSync(again);
    }
    slept += run.sleptSeconds ?? 0;
    output = stream.output();
  }
  activity.finish();
  const cutOff = /^(timed out|stalled)/.test(run.failure ?? '') ? run.failure : undefined;
  const failure = stopped?.failure ?? cutOff ?? output.failure ?? run.failure
    ?? (answers(output.data, schema) ? undefined : `OpenCode's model gave no readable answer, even when asked again. Name another model with --model.`);
  return {
    ...output,
    ...(stopped?.limit ? { limit: stopped.limit } : {}),
    launched: run.launched,
    failure,
    sessionId: session,
    ...(slept ? { sleptSeconds: slept } : {}),
    cliVersion: version,
  };
}

const fromTrace: NonNullable<Provider['fromTrace']> = (trace, model) => {
  const stream = collect(model.id);
  for (const event of traceEvents(trace)) stream.observe(event);
  return stream.output();
};

export const opencode: Provider = {
  id: 'opencode',
  name: 'OpenCode',
  route: 'opencode',
  // Free, and their providers keep none of the data.
  models: { flash: { id: 'opencode/deepseek-v4.1-flash-free' }, hy4: { id: 'opencode/hy4-flash-free' } },
  defaultModel: 'flash',
  defaultEffort: 'default',
  efforts: EFFORTS,
  resumes: true,
  fromTrace,
  run: (request) => runOpencode('opencode', request),
};

/** The same agent, by id, name, aliases and usage readers, run by OpenCode. */
export function throughOpencode(provider: Provider): Provider {
  return {
    ...provider,
    name: `${provider.name} through OpenCode`,
    route: 'opencode',
    fromTrace,
    resumes: true,
    async run(request) {
      const read = () => provider.readLimits?.({ cwd: request.cwd, env: request.env, codexClientName: request.codexClientName });
      const before = await read();
      const output = await runOpencode(provider.id, request);
      const after = output.launched ? await read() : undefined;
      // A limit with no time of its own ends when the fullest window does.
      const resets = after?.windows.filter(({ usedPercent }) => usedPercent >= 100).map(({ resetsAt }) => resetsAt ?? 0) ?? [];
      const limit = output.limit && { ...output.limit, resetsAt: output.limit.resetsAt ?? (Math.max(0, ...resets) || null) };
      return { ...output, ...(limit ? { limit } : {}), ...(before || after ? { limits: { before, after } } : {}) };
    },
  };
}
