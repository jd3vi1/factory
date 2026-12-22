/** What a ticket will probably cost, from the attempts recorded on the board. One unit at a time. */
import type { Ticket } from '../tickets/schema.ts';
import type { CostUnit } from '../usage/usage.ts';

export type Setup = { provider: string; model: string; effort: string };

export type Estimate = {
  median: number;
  p80: number;
  /** Attempts it rests on; 0 when it is the fallback. */
  samples: number;
  /** For the person: where the number came from. */
  basis: string;
};

/** Fewer attempts than this say too little. */
export const MIN_SAMPLES = 3;

function quantile(sorted: number[], share: number): number {
  const at = (sorted.length - 1) * share;
  const low = Math.floor(at);
  return sorted[low]! + (sorted[Math.ceil(at)]! - sorted[low]!) * (at - low);
}

/**
 * The narrowest group of past attempts with enough samples: the same agent, model and effort, then the same
 * model, the same agent, any agent. With none, `fallback`.
 */
export function estimateAttempt(
  tickets: readonly Ticket[], setup: Setup, unit: CostUnit, fallback: { amount: number; basis: string },
): Estimate {
  const attempts = tickets.flatMap((ticket) => ticket.agentUsage ?? [])
    .filter(({ cost, outcome }) => cost?.unit === unit && outcome !== 'Did not start' && outcome !== 'Usage limit');
  const sameModel = (a: (typeof attempts)[number]) => a.provider === setup.provider && a.model === setup.model;
  const groups = [
    { label: `${setup.provider} ${setup.model} ${setup.effort}`, match: (a: (typeof attempts)[number]) => sameModel(a) && a.effort === setup.effort },
    { label: `${setup.provider} ${setup.model}`, match: sameModel },
    { label: setup.provider, match: (a: (typeof attempts)[number]) => a.provider === setup.provider },
    { label: 'any agent', match: () => true },
  ];
  for (const { label, match } of groups) {
    const amounts = attempts.filter(match).map(({ cost }) => cost!.amount).sort((a, b) => a - b);
    if (amounts.length >= MIN_SAMPLES) {
      return { median: quantile(amounts, 0.5), p80: quantile(amounts, 0.8), samples: amounts.length, basis: `${amounts.length} past attempts by ${label}` };
    }
  }
  return { median: fallback.amount, p80: fallback.amount, samples: 0, basis: `${fallback.basis}, since fewer than ${MIN_SAMPLES} past attempts have a cost in ${unit}` };
}
