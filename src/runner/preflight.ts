/** Stop before any agent time when the config asks for something this version cannot do. */
import { realpathSync } from 'node:fs';
import type { Context } from '../context.ts';
import { DEFAULT_IDLE_MINUTES, DEFAULT_PROTECTED } from '../config/defaults.ts';
import { mainRef } from '../git/branches.ts';
import { supportsSource } from '../release/packageVersion.ts';

/** Settings whose value would change what a run does, which it cannot honour yet. */
export function unavailable(ctx: Context): string[] {
  const { gate, git, release, protected: globs, review, plan, version } = ctx.config;
  const problems: string[] = [];
  if (!gate.length) problems.push('"gate" is empty, so nothing would check the work. Add at least one step, e.g. { "name": "test", "run": ["npm", "test"] }.');
  if (git.mode !== 'merge') problems.push(`git.mode "${git.mode}" is not available yet. Set "git": { "mode": "merge" } to merge each finished ticket into ${git.main} (add "push": false to keep it local).`);
  if (release.when !== 'in-run') problems.push(`release.when "${release.when}" is not available yet. Use "in-run".`);
  if (globs.join('\n') !== DEFAULT_PROTECTED.join('\n')) problems.push('"protected" paths are not enforced yet. Remove "protected" to run.');
  if (review.enabled) problems.push('"review" is not available yet. Set review.enabled to false.');
  if (plan.approval) problems.push('"plan.approval" is not available yet. Set it to false.');
  if (!supportsSource(version.source)) problems.push(`version.source "${version.source}" is not available yet. Use a JSON file such as package.json, or "none".`);
  return problems;
}

/** Settings a run ignores, safely: the outcome is the same, only later or less parallel. */
export function ignoredSettings(ctx: Context): string[] {
  const { quickCheck, agents, ports } = ctx.config;
  return [
    quickCheck.length ? 'quickCheck is not available yet; only the gate runs.' : '',
    agents.idleMinutes !== DEFAULT_IDLE_MINUTES ? 'agents.idleMinutes is not available yet; agents.maxMinutes still applies.' : '',
    ports?.perRun ? 'ports.perRun is not available yet; runs use ports.probe.' : '',
  ].filter(Boolean);
}

export function assertRunnable(ctx: Context): void {
  const problems = unavailable(ctx);
  if (problems.length) throw new Error(problems.join('\n'));
  let top: string;
  try {
    top = ctx.git('rev-parse', '--show-toplevel');
  } catch {
    throw new Error(`${ctx.root} is not a Git repository. Run git init, commit, and rerun.`);
  }
  if (realpathSync(top) !== realpathSync(ctx.root)) throw new Error(`factory.config.json must be at the top of the Git repository (${top}), not in ${ctx.root}. Move it there.`);
  try {
    ctx.git('rev-parse', '--verify', '--quiet', mainRef(ctx));
  } catch {
    throw new Error(`There is no ${ctx.config.git.main} branch. Commit on it, or set git.main to your main branch.`);
  }
}
