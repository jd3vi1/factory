import { describe, expect, it } from 'vitest';
import { appendManaged, END, findManaged, replaceManaged, START } from '../src/init/managed.ts';

describe('managed blocks', () => {
  it('replaces only what is between the markers', () => {
    const before = `# Guide\n\ntext\n${START}\nold\n${END}\n\ntail  \n`;
    expect(replaceManaged(before, 'new\nlines')).toBe(`# Guide\n\ntext\n${START}\nnew\nlines\n${END}\n\ntail  \n`);
  });

  it('keeps CRLF line endings and every byte outside', () => {
    const before = `intro\r\n${START}\r\nold\r\n${END}\r\noutro\r\n`;
    expect(replaceManaged(before, 'a\nb')).toBe(`intro\r\n${START}\r\na\r\nb\r\n${END}\r\noutro\r\n`);
    expect(findManaged(before)?.body).toBe('old');
  });

  it('keeps a file without a trailing newline that way', () => {
    expect(replaceManaged(`${START}\nold\n${END}`, 'new')).toBe(`${START}\nnew\n${END}`);
  });

  it('refuses broken markers', () => {
    for (const broken of [`${START}\nrest\n`, `rest\n${END}\n`, `${END}\n${START}\n`, `${START}\n${END}\n${START}\n${END}\n`]) {
      expect(() => findManaged(broken)).toThrow('Broken factory markers');
      expect(() => replaceManaged(broken, 'x')).toThrow('Broken factory markers');
    }
  });

  it('ignores a marker mentioned inside a sentence', () => {
    expect(findManaged(`The block starts with \`${START}\`.\n`)).toBeUndefined();
  });

  it('appends one blank line below what is there', () => {
    const block = `${START}\nbody\n${END}\n`;
    expect(appendManaged('', 'body')).toBe(block);
    expect(appendManaged('a', 'body')).toBe(`a\n\n${block}`);
    expect(appendManaged('a\n', 'body')).toBe(`a\n\n${block}`);
    expect(appendManaged('a\r\n', 'body')).toBe(`a\r\n\r\n${block.replace(/\n/g, '\r\n')}`);
  });
});
