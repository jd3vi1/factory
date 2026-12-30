/** Words taken from a run or an agent, made fit to show. */
import type { Context } from '../context.ts';

/** Paths as they stand in the project, not where it is on this computer. */
export const withoutRoot = (ctx: Context, text: string) => text.replaceAll(`${ctx.root}/`, '').replaceAll(ctx.root, '.');
