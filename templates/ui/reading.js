/** Long text made easy to read: sections that fold, and the few marks of Markdown that tickets and notes use. */
import { el } from './core.js';

/** What the person opened or closed, while the page is open. Not in `remember`: a redraw would start a mock-up over. */
const chosen = new Map();
const plain = (value) => value.replace(/```[^\n]*|\*\*|`|^#+\s+/gm, '').replace(/\s+/g, ' ').trim();

/**
 * A section behind its heading. `key` is its own on the whole board. `note` stands beside the heading and `peek` is
 * text to show the start of while it is closed. Nothing at all when it has no content.
 */
export function fold({ key, title, note, peek, open = false }, ...children) {
  const found = children.flat(4).filter(Boolean);
  if (!found.length) return null;
  const node = el('details', { className: 'fold', key: 'fold:' + key, open: chosen.get(key) ?? open },
    el('summary', { key: 'summary:' + key, onclick: () => chosen.set(key, !node.open) },
      el('span', { className: 'grow' }, el('h2', null, title), note && el('span', { className: 'dim small' }, note), peek && el('span', { className: 'peek dim small' }, plain(peek).slice(0, 300)))),
    el('div', { className: 'stack' }, found));
  return node;
}

const LONG = 600;
/** Text short enough to stand open. */
export const isShort = (value) => value.length <= LONG;

/** `code`, **bold** and [links](address) in a line. A link that leads into the project is only its words. */
export function words(line) {
  const parts = [];
  let from = 0;
  for (const found of line.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g)) {
    const [whole, code, bold, label, address] = found;
    parts.push(line.slice(from, found.index), code ? el('code', null, code) : bold ? el('strong', null, bold)
      : /^https?:\/\//.test(address) ? el('a', { href: address, target: '_blank', rel: 'noopener' }, label) : label);
    from = found.index + whole.length;
  }
  return [...parts, line.slice(from)];
}

const ITEM = /^\s*(?:[-*]|(\d+)[.)])\s+(.*)$/;
/** Paragraphs, headings, lists, tables and code, as nodes. Everything else stays as it was written. */
export function prose(value) {
  const blocks = [], lines = value.replace(/\r/g, '').split('\n');
  let list = null, item = null, paragraph = null;
  const end = () => { list = item = paragraph = null; };
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at], heading = /^#{1,6}\s+(.*)$/.exec(line), one = ITEM.exec(line);
    if (/^\s*```/.test(line)) {
      const code = [];
      while (++at < lines.length && !/^\s*```/.test(lines[at])) code.push(lines[at]);
      blocks.push(el('pre', { tabIndex: 0 }, code.join('\n')));
      end();
    } else if (/^\s*\|/.test(line)) {
      const rows = [line];
      while (/^\s*\|/.test(lines[at + 1] || '')) rows.push(lines[++at]);
      const cells = rows.filter((row) => !/^[\s|:-]+$/.test(row)).map((row) => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => words(cell.trim())));
      const [head = [], ...rest] = cells;
      blocks.push(el('div', { className: 'table' }, el('table', null, el('thead', null, el('tr', null, head.map((cell) => el('th', null, cell)))), el('tbody', null, rest.map((row) => el('tr', null, row.map((cell) => el('td', null, cell))))))));
      end();
    } else if (!line.trim()) end();
    else if (heading) { blocks.push(el('h3', null, words(heading[1]))); end(); }
    else if (one) {
      const tag = one[1] ? 'ol' : 'ul';
      if (list?.localName !== tag) blocks.push(list = el(tag, one[1] && { start: Number(one[1]) }));
      list.append(item = el('li', null, words(one[2])));
      paragraph = null;
    } else if (item) item.append('\n', ...words(line.trim()));
    else if (paragraph) paragraph.append('\n', ...words(line));
    else blocks.push(paragraph = el('p', { className: 'text' }, words(line)));
  }
  return el('div', { className: 'prose' }, blocks);
}
