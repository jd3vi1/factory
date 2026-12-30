/**
 * The page's own files, read once when the server starts: an update on disk must not pair new files with this older
 * server. Their address holds a mark of their content, so a browser keeps them for good and asks only for the small page.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const FOLDER = new URL('../../templates/ui/', import.meta.url);
const TYPES: Record<string, string> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', woff2: 'font/woff2' };

/** `gzip` and `br` are missing for a font, which is packed already. */
type Asset = { type: string; body: Buffer; gzip?: Buffer; br?: Buffer };
export type Assets = { html: string; mark: string; files: Map<string, Asset> };

/**
 * Comments that stand on lines of their own are left out of what is sent: they are a sixth of the first visit. Nothing
 * else is touched, so no script has to be read as code here.
 */
const bare = (source: Buffer) => Buffer.from(source.toString().replace(/^[ \t]*(?:\/\*(?:(?!\*\/)[\s\S])*\*\/|\/\/.*)[ \t]*\r?\n/gm, ''));

export function readAssets(folder = FOLDER): Assets {
  const names = readdirSync(folder).filter((name) => /^[\w-]+\.(js|css|woff2)$/.test(name)).sort();
  const hash = createHash('sha256');
  const files = new Map(names.map((name) => {
    const raw = readFileSync(new URL(name, folder));
    const body = name.endsWith('.woff2') ? raw : bare(raw);
    hash.update(name).update(body);
    const type = TYPES[name.split('.')[1]!]!;
    return [name, name.endsWith('.woff2') ? { type, body } : { type, body, gzip: gzipSync(body), br: brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }) }];
  }));
  return { html: readFileSync(new URL('index.html', folder), 'utf8'), mark: hash.digest('base64url').replace(/[-_]/g, '').slice(0, 12), files };
}

/** The way of packing that the browser takes, best first. */
export function packing(accepts: unknown): 'br' | 'gzip' | undefined {
  const text = String(accepts ?? '');
  return /\bbr\b/.test(text) ? 'br' : /\bgzip\b/.test(text) ? 'gzip' : undefined;
}
