/** Which of a project's files can be looked at, and which of them a ticket names or its branches made. */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join, posix, relative, sep } from 'node:path';
import type { Context } from '../context.ts';
import { changedArgs, mainTip, workBranches } from '../git/heads.ts';
import type { Ticket } from './schema.ts';

export type Kind = 'image' | 'page' | 'video' | 'pdf' | 'text';
const TYPES: Record<string, [string, Kind?]> = {
  '.png': ['image/png', 'image'], '.jpg': ['image/jpeg', 'image'], '.jpeg': ['image/jpeg', 'image'], '.gif': ['image/gif', 'image'],
  '.webp': ['image/webp', 'image'], '.avif': ['image/avif', 'image'], '.svg': ['image/svg+xml', 'image'],
  '.html': ['text/html; charset=utf-8', 'page'], '.htm': ['text/html; charset=utf-8', 'page'],
  '.mp4': ['video/mp4', 'video'], '.webm': ['video/webm', 'video'], '.pdf': ['application/pdf', 'pdf'],
  // What a page brings along.
  '.css': ['text/css; charset=utf-8'], '.js': ['text/javascript; charset=utf-8'], '.mjs': ['text/javascript; charset=utf-8'],
  '.json': ['application/json'], '.woff': ['font/woff'], '.woff2': ['font/woff2'], '.ttf': ['font/ttf'],
};
export const typeOf = (path: string) => TYPES[extname(path).toLowerCase()];
export const kindOf = (path: string): Kind => typeOf(path)?.[1] ?? 'text';

export const SIZE_LIMIT = 50 * 1024 * 1024;

/** A path inside the project, or undefined. Git's own files and env files are never shown. */
export function inside(path: string): string | undefined {
  const clean = posix.normalize(path.replaceAll('\\', '/'));
  if (clean.startsWith('/') || clean.includes('\0') || /^[a-z]:/i.test(clean)) return undefined;
  return clean.split('/').some((part) => part === '..' || part === '.git' || part.startsWith('.env')) ? undefined : clean;
}

export type Place = { read: (path: string) => Buffer | undefined; has: (path: string) => boolean; files: (folder: string) => string[] };

export function onDisk(root: string): Place {
  const base = realpathSync(root);
  const real = (path: string) => {
    try {
      // A link may lead out of the project.
      const found = realpathSync(join(base, path));
      return found === base || inside(relative(base, found).split(sep).join('/')) === undefined ? undefined : found;
    } catch {
      return undefined;
    }
  };
  const file = (path: string) => {
    const found = real(path);
    const stat = found && statSync(found);
    return stat && stat.isFile() && stat.size <= SIZE_LIMIT ? found : undefined;
  };
  return {
    has: (path) => file(path) !== undefined,
    read: (path) => {
      const found = file(path);
      return found ? readFileSync(found) : undefined;
    },
    files: (folder) => {
      const found = real(folder);
      return found && statSync(found).isDirectory() ? readdirSync(found).map((name) => posix.join(folder, name)) : [];
    },
  };
}

const VIEWABLE = Object.entries(TYPES).filter(([, [, kind]]) => kind).map(([extension]) => extension.slice(1)).join('|');
/** `mockups/home.png`, or a folder written with a slash at its end. Not part of a web address. */
const NAMED = new RegExp(`(?<![\\w:/.@-])(?:\\./)?([\\w@.-]+(?:/[\\w@.-]+)*(?:\\.(?:${VIEWABLE})\\b|/(?![\\w@-])))`, 'gi');

/** Design files and folders the ticket's text names, whether or not they exist. */
export function namedDesigns(ticket: Ticket): string[] {
  const text = [ticket.what, ...ticket.criteria.map((criterion) => criterion.text)].join('\n');
  return [...new Set([...text.matchAll(NAMED)].flatMap(([, path]) => inside(path!) ?? []))];
}

/** What the ticket's branches add or change that can be looked at. */
export function changedViews(ctx: Context, id: string): string[] {
  return [...new Set(workBranches(ctx, id)
    .flatMap(({ tip }) => ctx.git(...changedArgs(mainTip(ctx), tip)).split('\0'))
    .filter((path) => typeOf(path)?.[1] && inside(path) === path))];
}
/** A page is often source code, so only what is nothing but a picture counts without being named. */
export const isPicture = (path: string) => ['image', 'video', 'pdf'].includes(kindOf(path));

/** Whether the ticket's branches hold something to look at that this checkout may lack. */
export function madeSomething(ctx: Context, ticket: Ticket): boolean {
  const named = namedDesigns(ticket);
  return changedViews(ctx, ticket.id).some((path) => isPicture(path) || named.includes(path) || named.includes(`${posix.dirname(path)}/`));
}

/** Whether this checkout has a design the ticket names: cheap enough to ask for every card. */
export const hasDesigns = (ctx: Context, ticket: Ticket) =>
  namedDesigns(ticket).some((path) => (path.endsWith('/') ? onDisk(ctx.root).files(path).some((file) => typeOf(file)?.[1]) : existsSync(join(ctx.root, path))));
