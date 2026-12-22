/** `summary` and `verify-main`. */
import type { Context } from '../context.ts';
import { latestSummary, renderSummary } from '../unattended/summary.ts';
import { verifyMain } from '../verify-main/verify.ts';

export function showSummary(ctx: Context, json: boolean): number {
  const summary = latestSummary(ctx);
  ctx.log(json ? JSON.stringify(summary, null, 2) : renderSummary(summary).trimEnd());
  return 0;
}

export function verifyMainCommand(ctx: Context): number {
  if (!ctx.config.afterRelease.length) {
    ctx.log('"afterRelease" is empty in factory.config.json, so there is nothing to check.');
    return 0;
  }
  return verifyMain(ctx).some(({ ok }) => !ok) ? 1 : 0;
}
