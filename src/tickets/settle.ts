/**
 * One ticket changed on both sides of a merge, such as a note added here while its pull request was merged there. Git
 * sees one text file; field by field there is mostly nothing to decide.
 */
import { isDeepStrictEqual as same } from 'node:util';

type Fields = Record<string, unknown>;

/** Lists that only grow: what either side added stays. */
const GROWS = ['notes', 'agentUsage', 'draftUsage'];
const list = (value: unknown) => (Array.isArray(value) ? value as unknown[] : []);

/** `closed` tells whether a copy is finished. Undefined when only a person can choose. */
export function mergeTicket(base: Fields, ours: Fields, theirs: Fields, closed: (copy: Fields) => boolean): Fields | undefined {
  const done = closed(ours) === closed(theirs) ? undefined : closed(ours) ? ours : theirs;
  const merged: Fields = {};
  for (const key of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
    const [was, a, b] = [base[key], ours[key], theirs[key]];
    let value: unknown;
    if (same(a, b) || same(b, was)) value = a;
    else if (same(a, was)) value = b;
    else if (GROWS.includes(key)) value = [...list(b), ...list(a).filter((one) => !list(b).some((other) => same(one, other)))];
    // The finished copy is the later one, and says what came of the ticket.
    else if (done) value = done[key];
    else return undefined;
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}
