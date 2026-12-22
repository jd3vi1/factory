/** Close the ticket, run the gate, and reopen the ticket if it fails. */
import { rmSync, writeFileSync } from 'node:fs';
import type { Context } from '../context.ts';
import { describeFailures } from '../gate/reporters/describe.ts';
import { quickLog, runGate } from '../gate/run.ts';
import type { GateResult } from '../gate/types.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from '../tickets/board.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { moveTicket } from '../tickets/store.ts';
import { setPhase } from './status.ts';
import type { TicketRun } from './types.ts';

/** What the checks add to the attempt's record. */
export const gateRecord = (gate: GateResult) => ({
  gateSeconds: gate.seconds, gateSteps: gate.steps, load: gate.load, sleptSeconds: gate.sleptSeconds,
  ...(gate.ok ? { flakyTests: gate.flaky.map(({ name }) => name) } : { gateFailure: gateSummary(gate) }),
});

export const gateSummary = (gate: Extract<GateResult, { ok: false }>) =>
  gate.failures.length ? gate.failures.map(({ file, name }) => `${file} > ${name}`).join('; ') : gate.command;

export function gateTicket(ctx: Context, run: TicketRun, ticket: Ticket, version: string | undefined): GateResult {
  const p = painter(useColor());
  const { status } = vocabulary(ctx.config);
  moveTicket(ctx, ticket, status.done, version);
  writeBoard(ctx);
  setPhase(run, 'gate');
  const result = runGate(ctx, run.files.log);
  if (result.ok) {
    ctx.log(p.ok(`Gate passed in ${result.seconds}s.`));
    if (result.flaky.length) ctx.log(`Timeouts that passed when rerun alone:\n${describeFailures(result.flaky, 1200)}`);
    rmSync(run.files.log, { force: true });
    rmSync(run.files.failure, { force: true });
  } else {
    ctx.log(p.fail(`Gate failed at ${result.step} in ${result.seconds}s.`));
    moveTicket(ctx, ticket, status.inProgress);
    writeBoard(ctx);
    writeFileSync(run.files.failure, result.excerpt);
  }
  return result;
}

/** The shorter checks between the agent's "ready" and the gate, so a cheap mistake costs little. */
export function quickCheckTicket(ctx: Context, run: TicketRun): GateResult | undefined {
  if (!ctx.config.quickCheck.length) return undefined;
  setPhase(run, 'quick check');
  const log = quickLog(run.files.logDir);
  const result = runGate(ctx, log, ctx.config.quickCheck, 'quick check');
  if (result.ok) rmSync(log, { force: true });
  else {
    ctx.log(painter(useColor()).fail(`Quick check failed at ${result.step} in ${result.seconds}s.`));
    writeFileSync(run.files.failure, result.excerpt);
  }
  return result;
}
