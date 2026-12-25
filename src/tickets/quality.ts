/** Warnings about tickets that tend to fail a run. They never block anything. */
import { isApproval } from './review.ts';

/** At this many criteria a ticket rarely passes the first time. */
export const MANY_CRITERIA = 7;

/** The advice behind the warnings, given to whoever writes a ticket. */
export const TICKET_ADVICE = [
  `One outcome per ticket. At ${MANY_CRITERIA} or more criteria, split it: large tickets rarely pass the first time.`,
  'Every ticket has criteria, and each one is something a reader can check: a behaviour, an output or a command that passes.',
  'A ticket whose result is a plan has the criterion "The proposed tickets are listed in the ticket\'s proposes". Approving the plan then creates them.',
  'Avoid "works well", "looks good" or "as expected". Say what happens, with the input and the result.',
  'When a person has to look at the result or choose between options (pictures, mock-ups, wording), make the last criterion "The owner approves the result.", or "The owner approves one of the options.", and nothing else in it. Without it the run finishes and nobody is asked. Name the folder that holds what they look at, with a slash at its end.',
];

const VAGUE = [
  /^(?:\S+\s+){0,3}works?[.!]?$/i,
  /\b(?:works?|behaves?|looks?|feels?|performs?|is|are|be)\s+(?:\w+ly\s+)?(?:well|good|fine|nice|great|clean|properly|correctly|right|better|fast|intuitive|robust|correct|as expected)\b[.!]?\s*$/i,
  /\b(?:as expected|user[- ]friendly|high[- ]quality|seamless(?:ly)?)\b/i,
];

/** "asks the owner to choose one", "once the owner picks an option"; not an owner who is a user of the product. */
const OWNER_CHOOSES = /\b(?:asks?|for|let|lets|once|until|after) the owner(?:\s+\w+){0,3}\s+(?:choos|pick|select|decid)/i;

export const isVague = (criterion: string) => VAGUE.some((pattern) => pattern.test(criterion.trim()));

export function ticketWarnings({ criteria, what = '' }: { criteria: readonly { text: string }[]; what?: string }): string[] {
  if (!criteria.length) return ['no criteria, so nothing says when it is done'];
  const warnings: string[] = [];
  if (criteria.length >= MANY_CRITERIA) warnings.push(`${criteria.length} criteria: consider splitting it`);
  const vague = criteria.filter(({ text }) => isVague(text));
  if (vague.length) warnings.push(`a criterion that cannot be checked: ${vague.map(({ text }) => `"${text}"`).join(', ')}`);
  if ([what, ...criteria.map(({ text }) => text)].some((text) => OWNER_CHOOSES.test(text)) && !criteria.some(({ text }) => isApproval(text))) {
    warnings.push('a choice for the owner, but no criterion that waits for it: add "The owner approves one of the options."');
  }
  return warnings;
}
