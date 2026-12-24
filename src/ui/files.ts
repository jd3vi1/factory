/**
 * The files a person looks at for a ticket: those recorded for review, the designs its text names, and the pictures its
 * branch adds or changes. They are read
 * where the ticket's work is (its worktree, else its branch, else this checkout) and only when the ticket lists them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, posix, relative, sep } from 'node:path';
import type { Context } from '../context.ts';
import { mainRef, readTicketBranches } from '../git/branches.ts';
import { missingDesigns } from '../tickets/queue.ts';
import { reviewItems } from '../tickets/review.ts';
import type { Ticket } from '../tickets/schema.ts';
import { latestTickets, ticketWorktrees } from '../unattended/records.ts';

export type Kind = 'image' | 'page' | 'video' | 'pdf' | 'text';
export type TicketFile = {
  group: 'review' | 'design' | 'made';
  path: string;
  what: string;
  kind: Kind;
  /** Null when there is nothing to show; `problem` says why. */
  url: string | null;
  problem?: string;
};

const TYPES: Record<string, [string, Kind?]> = {
  '.png': ['image/png', 'image'], '.jpg': ['image/jpeg', 'image'], '.jpeg': ['image/jpeg', 'image'], '.gif': ['image/gif', 'image'],
  '.webp': ['image/webp', 'image'], '.avif': ['image/avif', 'image'], '.svg': ['image/svg+xml', 'image'],
  '.html': ['text/html; charset=utf-8', 'page'], '.htm': ['text/html; charset=utf-8', 'page'],
  '.mp4': ['video/mp4', 'video'], '.webm': ['video/webm', 'video'], '.pdf': ['application/pdf', 'pdf'],
  // What a page brings along.
  '.css': ['text/css; charset=utf-8'], '.js': ['text/javascript; charset=utf-8'], '.mjs': ['text/javascript; charset=utf-8'],
  '.json': ['application/json'], '.woff': ['font/woff'], '.woff2': ['font/woff2'], '.ttf': ['font/ttf'],
};
const typeOf = (path: string) => TYPES[extname(path).toLowerCase()];
const kindOf = (path: string): Kind => typeOf(path)?.[1] ?? 'text';

const SIZE_LIMIT = 50 * 1024 * 1024;
const FOLDER_LIMIT = 60;

/** A path inside the project, or undefined. Git's own files and env files are never shown. */
function inside(path: string): string | undefined {
  const clean = posix.normalize(path.replaceAll('\\', '/'));
  if (clean.startsWith('/') || clean.includes('\0') || /^[a-z]:/i.test(clean)) return undefined;
  return clean.split('/').some((part) => part === '..' || part === '.git' || part.startsWith('.env')) ? undefined : clean;
}

type Place = { read: (path: string) => Buffer | undefined; has: (path: string) => boolean; files: (folder: string) => string[] };

function onDisk(root: string): Place {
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

function onBranch(ctx: Context, branch: string): Place {
  const ref = `refs/heads/${branch}`;
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: ctx.root, maxBuffer: SIZE_LIMIT, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return undefined;
    }
  };
  return {
    has: (path) => git('cat-file', '-t', `${ref}:${path}`)?.toString().trim() === 'blob',
    read: (path) => git('cat-file', 'blob', `${ref}:${path}`),
    files: (folder) => git('ls-tree', '--name-only', '-z', ref, '--', `${folder.replace(/\/$/, '')}/`)?.toString().split('\0').filter(Boolean) ?? [],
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
function changedViews(ctx: Context, id: string): string[] {
  const main = mainRef(ctx);
  return [...new Set(readTicketBranches(ctx.git, Object.keys(ctx.providers), id, main).filter(({ ahead }) => ahead > 0)
    .flatMap(({ name }) => ctx.git('diff', '--name-only', '-z', '--no-renames', '--diff-filter=AM', `${main}...refs/heads/${name}`, '--').split('\0'))
    .filter((path) => typeOf(path)?.[1] && inside(path) === path))];
}
/** A page is often source code, so only what is nothing but a picture counts without being named. */
const isPicture = (path: string) => ['image', 'video', 'pdf'].includes(kindOf(path));

/** Whether the ticket's branches hold something to look at that this checkout may lack. */
export function madeSomething(ctx: Context, ticket: Ticket): boolean {
  const named = namedDesigns(ticket);
  return changedViews(ctx, ticket.id).some((path) => isPicture(path) || named.includes(path) || named.includes(`${posix.dirname(path)}/`));
}

/** Whether this checkout has a design the ticket names: cheap enough to ask for every card. */
export const hasDesigns = (ctx: Context, ticket: Ticket) =>
  namedDesigns(ticket).some((path) => (path.endsWith('/') ? onDisk(ctx.root).files(path).some((file) => typeOf(file)?.[1]) : existsSync(join(ctx.root, path))));

const urlOf = (id: string, path: string) => `/files/${[id, ...path.split('/')].map(encodeURIComponent).join('/')}`;

type Found = { files: TicketFile[]; places: Place[] };

function find(ctx: Context, id: string): Found | undefined {
  const ticket = latestTickets(ctx).find((candidate) => candidate.id === id);
  if (!ticket) return undefined;
  const worktree = ticketWorktrees(ctx).get(id)?.dir;
  const branches = readTicketBranches(ctx.git, Object.keys(ctx.providers), id, mainRef(ctx)).filter(({ ahead }) => ahead > 0);
  const places = [
    ...worktree && existsSync(worktree) ? [onDisk(worktree)] : [],
    ...branches.map(({ name }) => onBranch(ctx, name)),
    onDisk(ctx.root),
  ];
  const review = reviewItems(ticket).map(({ path, what }): TicketFile => {
    // An agent may record the full path of a file in its own worktree.
    const base = isAbsolute(path) ? [worktree, ctx.root].find((dir) => dir && path.startsWith(dir + sep)) : undefined;
    const local = inside(base ? relative(base, path) : path);
    const file = { group: 'review' as const, path: local ?? path, what, kind: kindOf(path) };
    if (!local) return { ...file, url: null, problem: `It is not a project file the board shows. Open it with: ${ctx.commands.tickets} review ${id} --open` };
    return places.some((place) => place.has(local)) ? { ...file, url: urlOf(id, local) } : { ...file, url: null, problem: 'This file does not exist here any more.' };
  });
  const missing = missingDesigns(ctx, ticket);
  const designs = namedDesigns(ticket).flatMap((path): TicketFile[] => {
    const paths = path.endsWith('/')
      ? places.map((place) => place.files(path).filter((file) => typeOf(file)?.[1])).find((files) => files.length)?.sort().slice(0, FOLDER_LIMIT) ?? []
      : places.some((place) => place.has(path)) ? [path] : [];
    return paths.map((file) => ({ group: 'design', path: file, what: '', kind: kindOf(file), url: urlOf(id, file) }));
  });
  const reviewed = new Set(review.map(({ path }) => path));
  const listed = new Set([...reviewed, ...designs.map(({ path }) => path)]);
  const made = changedViews(ctx, id).filter((path) => isPicture(path) && !listed.has(path)).slice(0, FOLDER_LIMIT)
    .map((path): TicketFile => ({ group: 'made', path, what: '', kind: kindOf(path), url: urlOf(id, path) }));
  return {
    places,
    files: [
      ...review,
      ...designs.filter(({ path }, index) => !reviewed.has(path) && designs.findIndex((other) => other.path === path) === index),
      ...made,
      ...missing.map((path): TicketFile => ({ group: 'design', path, what: '', kind: 'page', url: null, problem: 'Not made yet. Make a design ticket for it, or export one here yourself.' })),
    ],
  };
}

export type Served = { type: string; body: Buffer; page: boolean };

export class Files {
  private readonly found = new Map<string, { at: number; found: Found | undefined }>();

  /** A page asks for its styles and pictures right after itself: the answer holds for a moment. */
  private find(ctx: Context, id: string): Found | undefined {
    const known = this.found.get(id);
    if (known && Date.now() - known.at < 3000) return known.found;
    const found = find(ctx, id);
    this.found.clear();
    this.found.set(id, { at: Date.now(), found });
    return found;
  }

  list(ctx: Context, id: string): { files: TicketFile[] } | undefined {
    const found = find(ctx, id);
    return found && { files: found.files };
  }

  /** `path` as it stands in the address, after `/files/`. */
  serve(ctx: Context, address: string): Served | undefined {
    let parts: string[];
    try {
      parts = address.split('/').map(decodeURIComponent);
    } catch {
      return undefined;
    }
    const [id = '', ...rest] = parts;
    const path = inside(rest.join('/'));
    const found = path && this.find(ctx, id);
    if (!found) return undefined;
    const type = typeOf(path);
    // Beside a listed page, what a page can load; never the whole project for a page at its root.
    const beside = () => type !== undefined && found.files.some((file) => file.kind === 'page' && file.url && posix.dirname(file.path) !== '.' && path.startsWith(`${posix.dirname(file.path)}/`));
    if (!found.files.some((file) => file.url && file.path === path) && !beside()) return undefined;
    for (const place of found.places) {
      const body = place.read(path);
      if (body) return { type: type ? type[0] : 'text/plain; charset=utf-8', body, page: type?.[1] === 'page' || extname(path).toLowerCase() === '.svg' };
    }
    return undefined;
  }
}
