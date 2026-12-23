/**
 * The page's own files, read once when the server starts: an update on disk must not pair new files with this older
 * server. Their address holds a mark of their content, so a browser keeps them for good and asks only for the small page.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const FOLDER = new URL('../../templates/ui/', import.meta.url);
const TYPES: Record<string, string> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };

type Asset = { type: string; body: Buffer; gzip: Buffer; br: Buffer };
export type Assets = { html: string; mark: string; files: Map<string, Asset> };

export function readAssets(folder = FOLDER): Assets {
  const names = readdirSync(folder).filter((name) => /^[\w-]+\.(js|css)$/.test(name)).sort();
  const hash = createHash('sha256');
  const files = new Map(names.map((name) => {
    const body = readFileSync(new URL(name, folder));
    hash.update(name).update(body);
    return [name, { type: TYPES[name.split('.')[1]!]!, body, gzip: gzipSync(body), br: brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }) }];
  }));
  return { html: readFileSync(new URL('index.html', folder), 'utf8'), mark: hash.digest('base64url').replace(/[-_]/g, '').slice(0, 12), files };
}

/** The way of packing that the browser takes, best first. */
export function packing(accepts: unknown): 'br' | 'gzip' | undefined {
  const text = String(accepts ?? '');
  return /\bbr\b/.test(text) ? 'br' : /\bgzip\b/.test(text) ? 'gzip' : undefined;
}
