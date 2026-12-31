/** Close the ticket, run the gate, and reopen the ticket if it fails. */
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { describeFailures } from '../gate/reporters/describe.ts';
import { quickLog, runGate } from '../gate/run.ts';
import type { GateProgress } from '../gate/progress.ts';
import type { GateResult } from '../gate/types.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from '../tickets/board.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { moveTicket } from '../tickets/store.ts';
import { checkDesign, designFolder, workPaths } from './design.ts';
import { setPhase } from './status.ts';
import { treeFingerprint } from './tree.ts';
import type { TicketRun } from './types.ts';

/** What the checks add to the attempt's record. */
export const gateRecord = (gate: GateResult) => ({
  gateSeconds: gate.seconds, gateSteps: gate.steps, load: gate.load, sleptSeconds: gate.sleptSeconds,
  ...(gate.ok ? { flakyTests: gate.flaky.map(({ name }) => name) } : { gateFailure: gateSummary(gate) }),
});

export const gateSummary = (gate: Extract<GateResult, { ok: false }>) =>
  gate.failures.length ? gate.failures.map(({ file, name }) => `${file} > ${name}`).join('; ') : gate.command;

/** The checks a passing run went through, for its reviewer. */
export const gateNames = (ctx: Context, run: TicketRun) => (designFolder(ctx, run)
  ? ['design check', ...(ctx.config.designs?.check ?? []).map(({ name }) => name)] : ctx.config.gate.map(({ name }) => name)).join(', ');

export function gateTicket(ctx: Context, run: TicketRun, ticket: Ticket, version: string | undefined): GateResult {
  const p = painter(useColor());
  const { status } = vocabulary(ctx.config);
  moveTicket(ctx, ticket, status.done, version);
  writeBoard(ctx);
  setPhase(run, 'gate');
  const folder = designFolder(ctx, run);
  const onStep = (gate: GateProgress) => setPhase(run, 'gate', { gate });
  const result = folder ? checkDesign(ctx, run, folder, onStep) : runGate(ctx, run.files.log, unchecked(ctx, run), undefined, undefined, onStep);
  if (result.ok) {
    ctx.log(p.ok(`${folder ? 'Design check' : 'Gate'} passed in ${result.seconds}s.`));
    if (result.flaky.length) ctx.log(`Timeouts that passed when rerun alone:\n${describeFailures(result.flaky, 1200)}`);
    rmSync(run.files.log, { force: true });
    rmSync(run.files.failure, { force: true });
  } else {
    ctx.log(p.fail(`${folder ? 'Design check' : 'Gate'} failed at ${result.step} in ${result.seconds}s.`));
    moveTicket(ctx, ticket, status.inProgress);
    writeBoard(ctx);
    writeFileSync(run.files.failure, result.excerpt);
  }
  return result;
}

/** The gate's steps, less those the quick check ran as they are and passed, if no file changed since. */
function unchecked(ctx: Context, run: TicketRun) {
  const passed = run.quickPassed;
  run.quickPassed = undefined;
  if (!passed || treeFingerprint(ctx) !== passed.tree) return ctx.config.gate;
  return ctx.config.gate.filter(({ name, run: command }) => {
    const done = passed.commands.has(JSON.stringify(command));
    if (done) ctx.log(painter(useColor()).dim(`  › ${name}: passed in the quick check, and nothing changed since.`));
    return !done;
  });
}

/** Stands for the changed files in a quick check's command. */
export const CHANGED = '{changed}';

/**
 * The quick checks with `{changed}` filled in: what the ticket changed and is still there, committed or not. The runner's
 * own edits are left out, because test tools rerun everything for a new version in package.json. No such file: no step.
 */
function quickSteps(ctx: Context, run: TicketRun) {
  const { quickCheck } = ctx.config;
  if (!quickCheck.some(({ run: words }) => words.includes(CHANGED))) return quickCheck;
  const files = workPaths(ctx, run).filter((path) => existsSync(join(ctx.root, path)));
  return quickCheck.filter(({ run: words }) => files.length || !words.includes(CHANGED))
    .map((step) => ({ ...step, run: step.run.flatMap((word) => (word === CHANGED ? files : [word])) as [string, ...string[]] }));
}

/** The shorter checks between the agent's "ready" and the gate, so a cheap mistake costs little. */
export function quickCheckTicket(ctx: Context, run: TicketRun): GateResult | undefined {
  run.quickPassed = undefined;
  if (!ctx.config.quickCheck.length || designFolder(ctx, run)) return undefined;
  setPhase(run, 'quick check');
  const log = quickLog(run.files.logDir);
  // Taken before the steps run, so a step that rewrites files leaves the gate to check them all again.
  const tree = treeFingerprint(ctx);
  const result = runGate(ctx, log, quickSteps(ctx, run), 'quick check', undefined, (gate) => setPhase(run, 'quick check', { gate }));
  if (result.ok) {
    rmSync(log, { force: true });
    if (tree) run.quickPassed = { tree, commands: new Set(ctx.config.quickCheck.filter(({ name }) => !result.stopped?.includes(name)).map(({ run: command }) => JSON.stringify(command))) };
  } else {
    ctx.log(painter(useColor()).fail(`Quick check failed at ${result.step} in ${result.seconds}s.`));
    writeFileSync(run.files.failure, result.excerpt);
  }
  return result;
}
