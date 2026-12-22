/**
 * A small tolerant XML reader for test reports: elements, attributes, text, CDATA and entities.
 * It never throws; a truncated or slightly malformed file yields what could be read.
 */
export type XmlNode = { tag: string; attributes: Record<string, string>; children: XmlNode[]; text: string };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export const decodeEntities = (text: string) =>
  text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, name: string) => {
    if (!name.startsWith('#')) return ENTITIES[name]!;
    const code = name[1] === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

const TOKEN = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<[?!][^>]*>|<\/\s*([^\s>]+)\s*>|<([A-Za-z_][^\s/>]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|</g;
const ATTRIBUTE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function parseXml(source: string): XmlNode {
  const root: XmlNode = { tag: '', attributes: {}, children: [], text: '' };
  const stack = [root];
  for (const match of source.matchAll(TOKEN)) {
    const [whole, cdata, closing, opening, attributes, selfClosing, text] = match;
    const top = stack.at(-1)!;
    if (cdata !== undefined) top.text += cdata;
    else if (text !== undefined) top.text += decodeEntities(text);
    else if (closing !== undefined) {
      const at = stack.findLastIndex((node) => node.tag === closing);
      if (at > 0) stack.length = at;
    } else if (opening !== undefined) {
      const node: XmlNode = { tag: opening, attributes: {}, children: [], text: '' };
      for (const [, name, double, single] of (attributes ?? '').matchAll(ATTRIBUTE)) node.attributes[name!] = decodeEntities(double ?? single ?? '');
      top.children.push(node);
      if (!selfClosing) stack.push(node);
    } else if (whole === '<') top.text += '<';
  }
  return root;
}
