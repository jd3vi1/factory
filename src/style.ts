/** One look for every line the CLI prints: plain when piped, colored in a terminal. */
import { pathToFileURL } from 'node:url';
import { styleText } from 'node:util';

type Format = Parameters<typeof styleText>[0];

/** Color only when writing to a terminal, and never with NO_COLOR set. */
export const useColor = (stream: { isTTY?: boolean } = process.stdout): boolean => Boolean(stream.isTTY) && !process.env.NO_COLOR;

export function painter(styled: boolean) {
  const paint = (format: Format, text: string) => (styled ? styleText(format, text, { validateStream: false }) : text);
  return {
    paint,
    bold: (text: string) => paint('bold', text),
    dim: (text: string) => paint('dim', text),
    /** A section title. */
    heading: (text: string) => paint(['bold', 'yellow'], text),
    /** A command the reader can copy. */
    command: (text: string) => paint('green', text),
    ok: (text: string) => `${paint('green', '✔')} ${text}`,
    warn: (text: string) => `${paint('yellow', '!')} ${text}`,
    fail: (text: string) => `${paint('red', '✖')} ${paint('red', text)}`,
    /** A file path; in a terminal that supports it, a link that opens the file. */
    file: (shown: string, absolute: string) => {
      const label = paint(['cyan', 'underline'], shown);
      return styled ? `\x1b]8;;${pathToFileURL(absolute).href}\x07${label}\x1b]8;;\x07` : shown;
    },
  };
}

const HEADINGS = /^(Start here|Done when\b.*|Verify|Recommended|Latest note|Full ticket|Waiting on|Scope|Notes|Remaining criteria.*)(:|$)/;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Color a plain ticket view (show, next, brief) or help text line by line. `commands` are the words that
 * start a command in this project. Display only; never feed the result to an agent.
 */
export function decorate(text: string, styled: boolean, commands: readonly string[] = []): string {
  if (!styled) return text;
  const p = painter(true);
  const starts = [...new Set(commands)].sort((a, b) => b.length - a.length).map(escape);
  const command = starts.length ? new RegExp(`(?<![\\w-])((?:${starts.join('|')})(?: [^\\s"\`]+)*)`, 'g') : undefined;
  let first = true;
  return text.split('\n').map((line) => {
    if (first && line) { first = false; return p.bold(line); }
    if (/^## /.test(line)) return p.heading(line.slice(3));
    const heading = HEADINGS.exec(line);
    if (heading) return p.heading(line.slice(0, heading[0].length)) + line.slice(heading[0].length);
    const box = /^(\s*- )\[( |x)\] (.*)$/.exec(line);
    if (box) return box[2] === 'x' ? `${box[1]}${p.paint('green', '✔')} ${p.dim(box[3]!)}` : `${box[1]}${p.paint('yellow', '○')} ${box[3]}`;
    const marked = command ? line.replace(command, (match) => p.command(match)) : line;
    return marked.replace(/(https?:\/\/\S+)/g, (url) => p.paint(['cyan', 'underline'], url));
  }).join('\n');
}
