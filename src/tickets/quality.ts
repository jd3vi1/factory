/** Warnings about tickets that tend to fail a run. They never block anything. */

/** At this many criteria a ticket rarely passes the first time. */
export const MANY_CRITERIA = 7;

/** The advice behind the warnings, given to whoever writes a ticket. */
export const TICKET_ADVICE = [
  `One outcome per ticket. At ${MANY_CRITERIA} or more criteria, split it: large tickets rarely pass the first time.`,
  'Every ticket has criteria, and each one is something a reader can check: a behaviour, an output or a command that passes.',
  'Avoid "works well", "looks good" or "as expected". Say what happens, with the input and the result.',
];

const VAGUE = [
  /^(?:\S+\s+){0,3}works?[.!]?$/i,
  /\b(?:works?|behaves?|looks?|feels?|performs?|is|are|be)\s+(?:\w+ly\s+)?(?:well|good|fine|nice|great|clean|properly|correctly|right|better|fast|intuitive|robust|correct|as expected)\b[.!]?\s*$/i,
  /\b(?:as expected|user[- ]friendly|high[- ]quality|seamless(?:ly)?)\b/i,
];

export const isVague = (criterion: string) => VAGUE.some((pattern) => pattern.test(criterion.trim()));

export function ticketWarnings({ criteria }: { criteria: readonly { text: string }[] }): string[] {
  if (!criteria.length) return ['no criteria, so nothing says when it is done'];
  const warnings: string[] = [];
  if (criteria.length >= MANY_CRITERIA) warnings.push(`${criteria.length} criteria: consider splitting it`);
  const vague = criteria.filter(({ text }) => isVague(text));
  if (vague.length) warnings.push(`a criterion that cannot be checked: ${vague.map(({ text }) => `"${text}"`).join(', ')}`);
  return warnings;
}
