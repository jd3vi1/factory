/** The part of a file the factory owns: the lines between its two markers. Every other byte belongs to the project. */

export const START = '<!-- factory:start v1 -->';
export const END = '<!-- factory:end -->';

const START_LINE = /^[ \t]*<!-- factory:start v\d+ -->[ \t]*\r?$/gm;
const END_LINE = /^[ \t]*<!-- factory:end -->[ \t]*\r?$/gm;

export type ManagedBlock = {
  /** Offset of the start marker line. */
  from: number;
  /** Offset just past the end marker, before its line break. */
  to: number;
  /** The text between the marker lines, with `\n` line breaks and no surrounding blank lines. */
  body: string;
};

const eolOf = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n');
const clean = (body: string) => body.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');

/** The managed block, or undefined when the file has none. Throws when the markers are broken. */
export function findManaged(text: string): ManagedBlock | undefined {
  const starts = [...text.matchAll(START_LINE)];
  const ends = [...text.matchAll(END_LINE)];
  if (!starts.length && !ends.length) return undefined;
  if (starts.length !== 1 || ends.length !== 1 || ends[0]!.index < starts[0]!.index) {
    throw new Error(`Broken factory markers: expected one "${START}" line followed by one "${END}" line `
      + `(found ${starts.length} start and ${ends.length} end). Fix the markers by hand, then run this again.`);
  }
  const [start] = starts;
  const [end] = ends;
  const to = end!.index + end![0].replace(/\r$/, '').length;
  return { from: start!.index, to, body: clean(text.slice(start!.index + start![0].length, end!.index)) };
}

/** The block as it is written, without a trailing line break. */
export function renderManaged(body: string, eol = '\n'): string {
  return [START, ...clean(body).split('\n'), END].join(eol);
}

/** `text` with the block's contents replaced. Throws when there is no block or its markers are broken. */
export function replaceManaged(text: string, body: string): string {
  const block = findManaged(text);
  if (!block) throw new Error(`No "${START}" block to replace.`);
  return text.slice(0, block.from) + renderManaged(body, eolOf(text)) + text.slice(block.to);
}

/** `text` with a new block after it, one blank line apart. */
export function appendManaged(text: string, body: string): string {
  if (findManaged(text)) throw new Error('The file already has a factory block.');
  const eol = eolOf(text);
  const gap = text === '' ? '' : text.endsWith(eol + eol) ? '' : text.endsWith('\n') ? eol : eol + eol;
  return text + gap + renderManaged(body, eol) + eol;
}
