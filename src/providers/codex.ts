import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { type LimitSnapshot, type Tokens, windowName } from '../usage/usage.ts';
import { Activity } from './activity.ts';
import { cliVersion, resolveCommand, runJsonLines } from './process.ts';
import { OUT_OF_USAGE, parseData, parseResult, traceEvents, type Provider, type Rates } from './types.ts';

// Standard ChatGPT credit rates per million tokens: https://learn.chatgpt.com/docs/pricing#token-rates
const chatgpt = (input: number, cachedInput: number, output: number): Rates =>
  ({ unit: 'credits', basis: 'ChatGPT Standard rates', input, cachedInput, output });

const tokenKeys = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens'] as const;

export function readCodexTokens(value: unknown): Tokens | null {
  if (typeof value !== 'object' || value === null) return null;
  const usage = value as Record<(typeof tokenKeys)[number], number>;
  if (!tokenKeys.every((key) => Number.isSafeInteger(usage[key]) && usage[key] >= 0)) return null;
  if (usage.cached_input_tokens > usage.input_tokens || usage.reasoning_output_tokens > usage.output_tokens) return null;
  return {
    input: usage.input_tokens,
    cachedInput: usage.cached_input_tokens,
    output: usage.output_tokens,
    reasoning: usage.reasoning_output_tokens,
  };
}

// --- Account meters, read through the app server outside the model turn ---

const responseSchema = z.object({ id: z.number().optional(), result: z.unknown() });
const bucketSchema = z.object({ limitId: z.string().nullish(), primary: z.unknown().optional(), secondary: z.unknown().optional() });
const limitsSchema = z.object({
  rateLimitsByLimitId: z.object({ codex: z.unknown().optional() }).nullish(),
  rateLimits: z.unknown().optional(),
});
const serverWindowSchema = z.object({
  usedPercent: z.number().nonnegative(),
  resetsAt: z.number().int().nonnegative().nullable(),
  windowDurationMins: z.number().int().positive(),
});

/** Keep only the main `codex` bucket's windows. */
export function parseCodexLimits(result: unknown): LimitSnapshot | undefined {
  const limits = limitsSchema.safeParse(result);
  if (!limits.success) return;
  const bucket = bucketSchema.safeParse(limits.data.rateLimitsByLimitId?.codex ?? limits.data.rateLimits);
  if (!bucket.success || (bucket.data.limitId && bucket.data.limitId !== 'codex')) return;

  const windows = [bucket.data.primary, bucket.data.secondary].flatMap((value) => {
    const parsed = serverWindowSchema.safeParse(value);
    if (!parsed.success) return [];
    const { usedPercent, resetsAt, windowDurationMins: minutes } = parsed.data;
    return [{ name: windowName(minutes, `${Math.round(minutes / 60)}h`), minutes, usedPercent, resetsAt }];
  }).sort((a, b) => (a.minutes ?? 0) - (b.minutes ?? 0));
  if (windows.length) return { capturedAt: new Date().toISOString(), windows };
}

export function readCodexLimits(cwd: string, name = 'factory_runner', env: NodeJS.ProcessEnv = process.env): Promise<LimitSnapshot | undefined> {
  const found = resolveCommand('codex', env);
  if (!found) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const child = spawn(found, ['app-server', '--listen', 'stdio://'], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
    const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let finished = false;
    const finish = (snapshot?: LimitSnapshot) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      output.close();
      child.stdin.destroy();
      child.kill();
      resolve(snapshot);
    };
    const timeout = setTimeout(finish, 5_000);
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + '\n');

    child.once('error', () => finish());
    child.once('close', () => finish());
    child.stdin.on('error', () => finish());
    output.on('line', (line) => {
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        return;
      }
      const response = responseSchema.safeParse(raw);
      if (!response.success) return;
      const { id, result } = response.data;
      if (id === 1) {
        if (result === undefined) return finish();
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/rateLimits/read' });
      } else if (id === 2) {
        finish(parseCodexLimits(result));
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name, version: '1' } } });
  });
}

type CodexEvent = {
  type?: string;
  thread_id?: string;
  item?: { type?: string; text?: string; id?: string; command?: string; aggregated_output?: string; exit_code?: number | null; changes?: { path?: string }[]; query?: string };
  usage?: unknown;
  error?: { message?: string };
  message?: string;
};

export const codex: Provider = {
  id: 'codex',
  name: 'Codex CLI',
  models: {
    sol: { id: 'gpt-6.2-sol', rates: chatgpt(50, 2.5, 250) },
    terra: { id: 'gpt-6.1-terra', rates: chatgpt(25, 1.25, 125) },
  },
  defaultModel: 'sol',
  defaultEffort: 'medium',
  efforts: ['low', 'medium', 'high', 'xhigh'],
  resumes: true,
  readLimits: ({ cwd, env, codexClientName }) => readCodexLimits(cwd, codexClientName, env),
  fromTrace(trace) {
    let commands = 0;
    let tokens: Tokens | null = null;
    for (const event of traceEvents(trace) as CodexEvent[]) {
      if (event.type === 'turn.completed') tokens = readCodexTokens(event.usage) ?? tokens;
      if (event.type === 'item.started' && event.item?.type === 'command_execution') commands++;
    }
    return { tokens, commands, shellCommands: commands };
  },
  async run({ cwd, prompt, model, effort, schemaPath, tracePath, timeoutMs, idleMs, env, onHeartbeat, onActivity, codexClientName, resume, keepSession }) {
    let sessionId: string | undefined;
    let commands = 0;
    const before = await readCodexLimits(cwd, codexClientName, env);
    let tokens: Tokens | null = null;
    let result;
    let data: unknown;
    let outOfUsage: string | undefined;
    const version = cliVersion('codex', cwd, env);
    const activity = new Activity({ cwd, onActivity });
    const { launched, failure, sleptSeconds } = await runJsonLines('codex', [
      // `--approve-for-me` belongs to `exec`, so it goes before the `resume` subcommand.
      'exec', '--approve-for-me', ...resume ? ['resume'] : [], ...keepSession || resume ? [] : ['--ephemeral'], '--json',
      '--model', model.id, '-c', `model_reasoning_effort="${effort}"`,
      '-c', 'service_tier="default"',
      '--output-schema', schemaPath, ...resume ? [resume] : [], prompt,
    ], cwd, (raw) => {
      const event = raw as CodexEvent;
      if (event.type === 'thread.started') sessionId = event.thread_id;
      if (event.type === 'turn.completed') tokens = readCodexTokens(event.usage);
      if (event.type === 'error' || event.type === 'turn.failed') {
        const message = event.message ?? event.error?.message ?? event.type;
        if (OUT_OF_USAGE.test(message)) outOfUsage = message;
        console.error(message);
      }
      if (event.type === 'item.started' && event.item?.type === 'command_execution') {
        commands++;
        activity.shell(event.item.command ?? '', event.item.id);
      }
      if (event.type === 'item.completed' && event.item?.type === 'command_execution' && event.item.id) activity.ended(event.item.id, Boolean(event.item.exit_code), event.item.aggregated_output ?? '');
      if (event.type === 'item.completed' && event.item?.type === 'file_change') activity.change(...(event.item.changes ?? []).flatMap(({ path }) => path ?? []));
      if (event.type === 'item.completed' && event.item?.type === 'web_search' && event.item.query) activity.other(`Searched the web for “${event.item.query.slice(0, 80)}”`);
      if (event.type === 'item.completed' && event.item?.type === 'agent_message' && event.item.text) {
        data = parseData(event.item.text) ?? data;
        const parsed = parseResult(event.item.text);
        if (parsed) result = parsed;
        else activity.note(event.item.text);
      }
    }, { trace: tracePath, maxMs: timeoutMs, idleMs, env, onHeartbeat });
    activity.finish();
    const after = launched ? await readCodexLimits(cwd, codexClientName, env) : undefined;
    // The message names no time the runner can rely on; a window that reads full does.
    const resets = after?.windows.filter(({ usedPercent }) => usedPercent >= 100).map(({ resetsAt }) => resetsAt ?? 0) ?? [];
    const limit = !result && outOfUsage ? { resetsAt: Math.max(0, ...resets) || null, message: outOfUsage } : undefined;
    return { launched, failure: limit?.message ?? failure, ...(limit ? { limit } : {}), sleptSeconds, result, data, sessionId, tokens, commands, shellCommands: commands, cliVersion: version, stats: { calls: commands, ...commands ? { tools: { command_execution: commands } } : {} }, limits: before || after ? { before, after } : undefined };
  },
};
