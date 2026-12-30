/**
 * The files a person looks at for a ticket: those recorded for review, the designs its text names, and the pictures its
 * branch adds or changes. They are read
 * where the ticket's work is (its worktree, else its branch, else this checkout) and only when the ticket lists them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { extname, isAbsolute, posix, relative, sep } from 'node:path';
import type { Context } from '../context.ts';
import { workBranches } from '../git/heads.ts';
import { remembering } from '../git/remembering.ts';
import { missingDesigns } from '../tickets/queue.ts';
import { reviewItems } from '../tickets/review.ts';
import { changedViews, inside, isPicture, kindOf, namedDesigns, onDisk, SIZE_LIMIT, typeOf, type Kind, type Place } from '../tickets/viewable.ts';
import { latestTickets, ticketWorktrees } from '../unattended/records.ts';

export { hasDesigns, madeSomething, namedDesigns } from '../tickets/viewable.ts';
export type { Kind };
export type TicketFile = {
  group: 'review' | 'design' | 'made';
  path: string;
  what: string;
  kind: Kind;
  /** Null when there is nothing to show; `problem` says why. */
  url: string | null;
  problem?: string;
};

const FOLDER_LIMIT = 60;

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

const urlOf = (id: string, path: string) => `/files/${[id, ...path.split('/')].map(encodeURIComponent).join('/')}`;

type Found = { files: TicketFile[]; places: Place[] };

function find(plain: Context, id: string): Found | undefined {
  const ctx = remembering(plain);
  const ticket = latestTickets(ctx).find((candidate) => candidate.id === id);
  if (!ticket) return undefined;
  const worktree = ticketWorktrees(ctx).get(id)?.dir;
  const branches = workBranches(ctx, id);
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
