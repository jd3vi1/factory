import { z } from 'zod';
import { readAgyUsage } from './account.ts';
import { Activity } from './activity.ts';
import { cliVersion, runJsonLines } from './process.ts';
import { OUT_OF_USAGE, parseData, parseResult, type Provider, type RunOutput } from './types.ts';

const count = z.number().int().nonnegative();
const usage = z.object({
  input_tokens: count,
  output_tokens: count,
  cache_read_tokens: count.optional(),
  thinking_tokens: count.optional(),
});
const terminal = z.object({
  status: z.string(),
  error: z.string().optional(),
  response: z.string().optional(),
  structured_output: z.unknown().optional(),
  usage: z.unknown().optional(),
});

function readTokens(value: unknown): RunOutput['tokens'] {
  const parsed = usage.safeParse(value);
  if (!parsed.success) return null;
  const { input_tokens: input, output_tokens: output, cache_read_tokens: cachedInput = 0, thinking_tokens: reasoning } = parsed.data;
  if (cachedInput > input || (reasoning ?? 0) > output) return null;
  return { input, output, cachedInput, reasoning };
}

export const agy: Provider = {
  id: 'agy',
  name: 'Antigravity CLI',
  models: {
    helium: { id: 'gemini-helium' },
    hydrogen: { id: 'gemini-4-hydrogen' },
    neon: { id: 'gemini-4-neon' },
  },
  defaultModel: 'helium',
  defaultEffort: 'medium',
  efforts: ['low', 'medium', 'high', 'xhigh'],
  readUsage: ({ env }) => readAgyUsage(env),
  async run({ cwd, prompt, model, effort, schemaPath, tracePath, timeoutMs, idleMs, env, onHeartbeat, onActivity }) {
    let commands = 0;
    let tokens: RunOutput['tokens'] = null;
    let result: RunOutput['result'];
    let data: unknown;
    let reportedFailure: string | undefined;
    const version = cliVersion('agy', cwd, env);
    const activity = new Activity({ cwd, onActivity });
    const { launched, failure, sleptSeconds } = await runJsonLines('agy', [
      '--no-server', '--sandbox', '--mode', 'auto', '--disable-slash-commands',
      '--model', model.id, '--effort', effort, '--json-schema', schemaPath,
      '--output-format', 'stream-json', '--print', prompt,
    ], cwd, (event) => {
      if (event.event === 'step_update') {
        const step = event.step_update as { state?: string; step_type?: string; tool_name?: string } | undefined;
        if (step?.state === 'DONE' && step.step_type === 'tool' && step.tool_name === 'run_command') {
          commands++;
          // Its stream names the tool, not the command.
          activity.other(`Ran a command (${commands} so far)`);
        }
      }
      if (event.event !== 'result') return;
      const parsed = terminal.safeParse(event.result);
      if (!parsed.success) return;
      const final = parsed.data;
      tokens = readTokens(final.usage);
      if (final.status === 'SUCCESS') {
        data = parseData(final.structured_output) ?? parseData(final.response);
        result = parseResult(final.structured_output) ?? parseResult(final.response);
      } else reportedFailure = final.error || `Antigravity finished with status ${final.status}`;
    }, { trace: tracePath, maxMs: timeoutMs, idleMs, env, onHeartbeat });
    const limit = !result && reportedFailure && OUT_OF_USAGE.test(reportedFailure) ? { resetsAt: null, message: reportedFailure } : undefined;
    return { ...(limit ? { limit } : {}), launched, data, failure: /^(timed out|stalled)/.test(failure ?? '') ? failure : reportedFailure ?? failure, result, tokens, commands, shellCommands: commands, cliVersion: version, sleptSeconds };
  },
};
