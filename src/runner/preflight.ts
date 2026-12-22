/** Stop before any agent time when the config asks for something this version cannot do. */
import { realpathSync } from 'node:fs';
import type { Context } from '../context.ts';
import { DEFAULT_PROTECTED } from '../config/defaults.ts';
import { hasRemote, mainRef } from '../git/branches.ts';
import { versionSourceFor } from '../release/versionSources.ts';

/** Settings whose value would change what a run does, which it cannot honour yet. */
export function unavailable(ctx: Context): string[] {
  const { gate, git, release, protected: globs, review, plan, version } = ctx.config;
  const problems: string[] = [];
  if (!gate.length) problems.push('"gate" is empty, so nothing would check the work. Add at least one step, e.g. { "name": "test", "run": ["npm", "test"] }.');
  if (git.mode === 'pr' && !hasRemote(ctx)) problems.push(`git.mode is "pr" but there is no "${git.remote}" remote. Add one, or set git.mode to "local".`);
  if (release.when !== 'in-run') problems.push(`release.when "${release.when}" is not available yet. Use "in-run".`);
  if (globs.join('\n') !== DEFAULT_PROTECTED.join('\n')) problems.push('"protected" paths are not enforced yet. Remove "protected" to run.');
  if (review.enabled) problems.push('"review" is not available yet. Set review.enabled to false.');
  if (plan.approval) problems.push('"plan.approval" is not available yet. Set it to false.');
  if (version.source !== 'none') {
    try {
      versionSourceFor(version.source);
    } catch (error) {
      problems.push((error as Error).message);
    }
  }
  return problems;
}

/** Settings a run ignores, safely: the outcome is the same, only later or less parallel. */
export function ignoredSettings(ctx: Context): string[] {
  return ctx.config.ports?.perRun ? ['ports.perRun is not available yet; runs use ports.probe.'] : [];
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
