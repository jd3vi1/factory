/**
 * What a phone needs to install the board as an app of its own, with its project's name and colour. A browser asks for
 * these without the key, so the name is given only at an address that the page got with the key.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

type AppFile = { type: string; body: string | Buffer; policy?: string };

/** White on each of these is easy to see. The first is the colour of a board that is not named. */
const COLORS = [[10, 77, 176], [15, 105, 60], [150, 60, 10], [120, 40, 150], [165, 25, 60], [0, 105, 120], [75, 85, 100], [110, 90, 0]] as const;

const colorOf = (project: string) => createHash('sha256').update(project).digest()[0]! % COLORS.length;

export const iconPath = (project?: string) => `/icon.png${project === undefined ? '' : `?color=${colorOf(project)}`}`;

const manifest = (project?: string) => JSON.stringify({
  id: '/', name: project ?? 'Factory board', short_name: project ?? 'Factory', start_url: '/', scope: '/', display: 'standalone',
  background_color: '#0c0e11', theme_color: '#252a33',
  icons: ['any', 'maskable'].map((purpose) => ({ src: iconPath(project), sizes: '512x512', type: 'image/png', purpose })),
});

function crc(data: Buffer): number {
  let value = ~0;
  for (const byte of data) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return ~value >>> 0;
}

/** The picture's palette runs from its background to white, so another colour is another palette. */
function icon(color: number): Buffer {
  const png = readFileSync(new URL('../../templates/icon.png', import.meta.url));
  const at = png.indexOf('PLTE'), size = png.readUInt32BE(at - 4), shades = size / 3;
  const base = COLORS[color] ?? COLORS[0];
  for (let index = 0; index < size; index++) {
    const from = base[index % 3]!;
    png[at + 4 + index] = Math.round(from + (255 - from) * Math.floor(index / 3) / (shades - 1));
  }
  png.writeUInt32BE(crc(png.subarray(at, at + 4 + size)), at + 4 + size);
  return png;
}

const offline = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Board</title>
<style>:root{color-scheme:light dark}body{font:17px/1.6 system-ui,sans-serif;max-width:26em;margin:20vh auto;padding:0 24px}a{display:inline-block;padding:10px 20px;border:1px solid;border-radius:8px;color:inherit}</style>
<h1>The board cannot be reached</h1><p>Check that this device is online, that its private network (such as Tailscale) is on, and that the board is running on the server.</p><p><a href="/">Try again</a></p></html>`;

/** Keeps nothing: the board is only right when it is live. It just explains a board that cannot be reached. */
const worker = `const offline = ${JSON.stringify(offline)};
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate' || new URL(event.request.url).pathname !== '/') return;
  event.respondWith(fetch(event.request).catch(() => new Response(offline, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
`;

/** `project` is undefined for someone who has not shown that they may know it. */
export function appFile(path: string, color: number, project?: string): AppFile | undefined {
  if (path === '/manifest.webmanifest') return { type: 'application/manifest+json; charset=utf-8', body: manifest(project) };
  if (path === '/icon.png') return { type: 'image/png', body: icon(color) };
  // A worker's requests go by its own policy, not the page's.
  if (path === '/worker.js') return { type: 'text/javascript; charset=utf-8', body: worker, policy: "default-src 'none'; connect-src 'self'" };
  return undefined;
}
