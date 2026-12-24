/** What the parts of the page that go beyond tickets get to work with. */
import type { z } from 'zod';
import type { Context } from '../context.ts';
import { Refused } from './actions.ts';
import type { Jobs } from './jobs.ts';
import type { Updates } from './update.ts';
import type { State } from './views.ts';

export type Host = {
  ctx: Context;
  jobs: Jobs;
  /** The board as it is now, as the page is told. */
  state: () => State;
  /** Starts this server anew with what is installed. Undefined where nobody can. */
  restart?: () => void;
  /** Only for a board started with `--update`. */
  updates?: Updates;
  /** The name a proxy serves the board under, when it is reached from other devices. */
  allowHost?: string;
};

/** `message` is shown to the person; the rest is for the screen that asked. */
export type Answer = { message: string; id?: string; job?: number; address?: string };
export type Read = (host: Host, query: URLSearchParams) => unknown;

/** The body as `schema` says, or a refusal that names the field. */
export function parsed<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const { path, message } = result.error.issues[0]!;
  throw new Refused(`${path.join(' ') || 'Request'}: ${message}`, 400);
}
