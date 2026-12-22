/** The two questions a run asks a person. Without a terminal the answer is always "not now". */
import { createInterface } from 'node:readline/promises';
import type { Context } from '../context.ts';
import { openFiles } from '../cli/open.ts';
import { painter, useColor } from '../style.ts';
import { renderReview, requestChanges, reviewPaths } from '../tickets/review.ts';
import type { Ticket } from '../tickets/schema.ts';

const interactive = (ctx: Context) => !ctx.env.FACTORY_UNATTENDED && Boolean(process.stdin.isTTY && process.stdout.isTTY);

/** Ask whether the owner approves, wants changes, or is not ready. */
export async function askOwner(ctx: Context, ticket: Ticket): Promise<'approve' | 'changes' | 'wait'> {
  const color = useColor();
  const p = painter(color);
  ctx.log(`\n${renderReview(ctx, ticket, { styled: color })}\n`);
  if (!interactive(ctx)) return 'wait';
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const answer = (await rl.question(`${p.bold('Approve now?')} ${p.dim('[y] approve  [c] request changes  [o] open the files  [n] not yet')} `)).trim().toLowerCase();
      if (answer === 'y' || answer === 'yes') return 'approve';
      if (answer === 'n' || answer === 'no' || answer === '') return 'wait';
      if (answer === 'c' || answer === 'changes') {
        const changes = (await rl.question(`${p.bold('What should change?')} `)).trim();
        if (!changes) continue;
        requestChanges(ctx, ticket, changes);
        return 'changes';
      }
      if (answer === 'o' || answer === 'open') {
        const failed = openFiles(reviewPaths(ctx, ticket));
        if (failed.length) ctx.log(p.fail(`Could not open: ${failed.join(', ')}`));
      }
    }
  } finally {
    rl.close();
  }
}

/** The last run stopped blocked and nothing has changed since: another run would only meet the same blocker. */
export async function confirmRerun(ctx: Context, ticket: Ticket): Promise<boolean> {
  const p = painter(useColor());
  const note = ticket.notes?.at(-1)?.text.replace(/\s+/g, ' ').slice(0, 300);
  ctx.log(`\n${p.bold(ticket.id)} last stopped blocked${note ? `: ${note}` : '.'}`);
  if (!interactive(ctx)) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${p.bold('Run the agent again?')} ${p.dim('[y] run  [n] not yet')} `)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}
