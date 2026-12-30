/** What of a run's live side may be shown. */
import type { Context } from '../context.ts';
import type { RunView } from '../runner-status/status.ts';
import { withoutRoot } from '../state/words.ts';

/** What the page is told of a run's live side. A run that is over asks nothing and cannot be opened, whatever its status file still says. */
export function liveSide(ctx: Context, { state, live, question }: RunView) {
  if (state !== 'running') return {};
  return {
    ...(live?.session && { live: true }),
    ...(live?.session && question && Array.isArray(question.options) && {
      question: {
        id: question.id, text: withoutRoot(ctx, question.text), askedAt: question.askedAt,
        options: question.options.map(({ value, label, description }) => ({ value, label, ...(description && { description }) })),
      },
    }),
  };
}
