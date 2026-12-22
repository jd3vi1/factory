/**
 * The release log the runner keeps: one entry a ticket, a Current state table and an archive. A project
 * without a log (no `paths.log`) has none of this.
 */
import type { Config } from '../config/schema.ts';

export type LogSettings = NonNullable<Config['log']> & { path: string; archivePath?: string };

const SECTION_DEFAULTS = { keep: 40, heading: 'Log', stateHeading: 'Current state', versionRow: 'Version', archiveHeading: 'Log archive' };

/** The project's log, or undefined when it keeps none. */
export function logSettings({ paths, log }: Config): LogSettings | undefined {
  return paths.log === undefined ? undefined
    : { ...SECTION_DEFAULTS, ...log, path: paths.log, ...(paths.logArchive !== undefined && { archivePath: paths.logArchive }) };
}

const ENTRY = /^### \S+ — /m;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const versionRow = (log: LogSettings) => new RegExp('^(' + escape(`| ${log.versionRow} | \``) + ')[^`]+(` \\|)$', 'm');

/** What Current state says, for the agent's prompt. */
export function currentState(log: LogSettings, progress: string): string {
  const lines = progress.split('\n');
  const start = lines.findIndex((line) => line.trimEnd() === `## ${log.stateHeading}`);
  if (start < 0) return '';
  return lines.slice(start + 1).join('\n').split(/^## /m)[0]!.trim();
}

const FENCE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm;
/** `text` with fenced blocks blanked, every offset kept, so a template's placeholder is not read as an entry. */
const unfenced = (text: string) => text.replace(FENCE, (block) => block.replace(/[^\n]/g, ' '));

/**
 * Split the log into the part before its first entry, the entries (newest first) and whatever follows the last
 * one. An entry is any dated heading outside a fenced block, above the template or below it. A template that
 * ends up between entries travels with the entry before it until that one is archived.
 */
function splitLog(log: LogSettings, progress: string): { head: string; entries: string[]; tail: string } {
  const marker = `\n## ${log.heading}\n`;
  const start = `\n${progress}`.indexOf(marker);
  if (start < 0) throw new Error(`${log.path} has no "## ${log.heading}" section. Add that heading, then rerun.`);
  const afterMarker = start + marker.length - 1;
  const plain = unfenced(progress);
  const at = [...plain.matchAll(new RegExp(ENTRY, 'gm'))].map((match) => match.index).filter((index) => index >= afterMarker);
  const next = plain.slice(at.at(-1) ?? afterMarker).search(/^## /m);
  const end = next < 0 ? progress.length : (at.at(-1) ?? afterMarker) + next;
  const tail = progress.slice(end);
  if (!at.length) return { head: progress.slice(0, end).trimEnd() + '\n\n', entries: [], tail };
  return { head: progress.slice(0, at[0]), entries: at.map((from, i) => progress.slice(from, at[i + 1] ?? end)), tail };
}

/** The section put back together, with a blank line before what follows it. */
const joinLog = (head: string, entries: string[], tail: string) => {
  const body = head + entries.join('');
  return tail ? `${body.trimEnd()}\n\n${tail}` : body;
};

const isFor = (entry: string | undefined, key: string) => entry?.startsWith(`### ${key} `) ?? false;

/** The text of the entry headed by `key` (a version, or a ticket id), if the log holds one. */
export function logEntryFor(log: LogSettings, progress: string, key: string): string | undefined {
  return splitLog(log, progress).entries.find((entry) => isFor(entry, key))?.trim();
}

/** Whether the log's newest entry is the one headed by `key`. */
export function isNewestEntry(log: LogSettings, progress: string, key: string): boolean {
  return isFor(splitLog(log, progress).entries[0], key);
}

/**
 * Open the log entry for a ticket and keep Current state's Version row in step. `version` is undefined in a
 * project without versions, whose entries are headed by the ticket id. An entry already there is moved to the
 * top, not repeated. The agent writes the entry's body (or `body` gives it, for a release made after the merge);
 * the heading and ticket line come from the runner.
 */
export function openLogEntry(
  log: LogSettings, progress: string, version: string | undefined, date: string, ticket: { id: string; title: string },
  body: { built: string; checked: string } = { built: 'TODO', checked: 'TODO' },
): string {
  const { head, entries, tail } = splitLog(log, progress);
  const key = version ?? ticket.id;
  if (isFor(entries[0], key)) return progress;
  const found = entries.findIndex((entry) => isFor(entry, key));
  const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
  const entry = found >= 0 ? `${entries.splice(found, 1)[0]!.trimEnd()}\n\n`
    : `### ${key} — ${date} — ${ticket.title}\n\n- Ticket: ${ticket.id}.\n- Built: ${oneLine(body.built)}\n- Checked: ${oneLine(body.checked)}\n\n`;
  const next = joinLog(head, [entry, ...entries], tail);
  return version === undefined ? next : next.replace(versionRow(log), `$1${version}$2`);
}

/** True while the runner's placeholder lines are still in the newest entry. */
export function logEntryUnfinished(log: LogSettings, progress: string): boolean {
  return /^- (?:Built|Checked): TODO$/m.test(unfenced(splitLog(log, progress).entries[0] ?? ''));
}

/**
 * Keep the newest `keep` entries in the release log and move the rest to the top of the archive,
 * so the running doc stays small enough to read.
 */
export function archiveLog(log: LogSettings, progress: string, archive: string, keep = log.keep): { progress: string; archive: string; moved: number } {
  const { head, entries, tail } = splitLog(log, progress);
  if (log.archivePath === undefined || entries.length <= keep) return { progress, archive, moved: 0 };
  const kept = entries.slice(0, keep);
  // A template among the old entries stays in the log.
  const templates: string[] = [];
  const moved = entries.slice(keep).map((entry) => entry.replace(FENCE, (block) => {
    if (!new RegExp(ENTRY, 'm').test(block)) return block;
    templates.push(`${block}\n\n`);
    return '';
  }).trimEnd() + '\n\n').join('');
  const title = `# ${log.archiveHeading}\n\nOlder log entries from \`${log.path}\`, newest first.\n\n`;
  const existing = archive.startsWith(title) ? archive.slice(title.length) : archive;
  return {
    progress: joinLog(head + templates.join(''), [kept.join('').trimEnd() + '\n'], tail),
    archive: (title + moved + existing).trimEnd() + '\n',
    moved: entries.length - keep,
  };
}

/** Current state's Version row value, if the log has one. */
export function logVersion(log: LogSettings, progress: string): string | undefined {
  const match = versionRow(log).exec(progress);
  return match?.[1] === undefined || match[2] === undefined ? undefined : match[0].slice(match[1].length, -match[2].length);
}

/**
 * The entries at the top of `progress`'s log that neither `before` nor `archive` holds (compared by
 * heading): the ones a branch added on top of the log it started from.
 */
export function addedLogEntries(log: LogSettings, progress: string, before: string, archive: string): string[] {
  const known = new Set(`${before}\n${archive}`.match(/^### \S+ — .*$/gm) ?? []);
  const added: string[] = [];
  for (const entry of splitLog(log, progress).entries) {
    if (known.has(entry.split('\n', 1)[0] ?? '')) break;
    added.push(entry);
  }
  return added;
}

/** Put `entries` at the top of the log, and set the Version row when a version is given. */
export function insertLogEntries(log: LogSettings, progress: string, entries: string[], version?: string): string {
  const { head, entries: rest, tail } = splitLog(log, progress);
  const next = joinLog(head, [...entries, ...rest], tail);
  return version ? next.replace(versionRow(log), `$1${version}$2`) : next;
}

/** An entry with its heading's version replaced. */
export const renameLogEntry = (entry: string, version: string) => entry.replace(/^### \S+ — /, `### ${version} — `);
