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

/** Split the log into the part before its first entry (heading, template) and the entries. */
function splitLog(log: LogSettings, progress: string): { head: string; entries: string[] } {
  const marker = `\n## ${log.heading}\n`;
  const start = progress.indexOf(marker);
  if (start < 0) throw new Error(`${log.path} has no "## ${log.heading}" section. Add that heading, then rerun.`);
  const afterMarker = start + marker.length;
  // Skip the fenced template so its placeholder heading is not taken for an entry.
  const template = /```[\s\S]*?```/.exec(progress.slice(afterMarker));
  const from = afterMarker + (template ? template.index + template[0].length : 0);
  const first = progress.slice(from).search(ENTRY);
  if (first < 0) return { head: progress.trimEnd() + '\n\n', entries: [] };
  const head = progress.slice(0, from + first);
  const entries = progress.slice(from + first).split(/^(?=### \S+ — )/m);
  return { head, entries };
}

/**
 * Open the log entry for a ticket and keep Current state's Version row in step. `version` is undefined in a
 * project without versions, whose entries are headed by the ticket id.
 * The agent writes the entry's body; the heading and ticket line come from the runner.
 */
export function openLogEntry(log: LogSettings, progress: string, version: string | undefined, date: string, ticket: { id: string; title: string }): string {
  const { head, entries } = splitLog(log, progress);
  const key = version ?? ticket.id;
  if (entries[0]?.startsWith(`### ${key} `)) return progress;
  const entry = `### ${key} — ${date} — ${ticket.title}\n\n- Ticket: ${ticket.id}.\n- Built: TODO\n- Checked: TODO\n\n`;
  const next = head + entry + entries.join('');
  return version === undefined ? next : next.replace(versionRow(log), `$1${version}$2`);
}

/** True while the runner's placeholder lines are still in the newest entry. */
export function logEntryUnfinished(log: LogSettings, progress: string): boolean {
  return /^- (?:Built|Checked): TODO$/m.test(splitLog(log, progress).entries[0] ?? '');
}

/**
 * Keep the newest `keep` entries in the release log and move the rest to the top of the archive,
 * so the running doc stays small enough to read.
 */
export function archiveLog(log: LogSettings, progress: string, archive: string, keep = log.keep): { progress: string; archive: string; moved: number } {
  const { head, entries } = splitLog(log, progress);
  if (log.archivePath === undefined || entries.length <= keep) return { progress, archive, moved: 0 };
  const kept = entries.slice(0, keep);
  const moved = entries.slice(keep).map((entry) => entry.trimEnd() + '\n\n').join('');
  const title = `# ${log.archiveHeading}\n\nOlder log entries from \`${log.path}\`, newest first.\n\n`;
  const existing = archive.startsWith(title) ? archive.slice(title.length) : archive;
  return {
    progress: head + kept.join('').trimEnd() + '\n',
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
  const { head, entries: rest } = splitLog(log, progress);
  const next = head + entries.join('') + rest.join('');
  return version ? next.replace(versionRow(log), `$1${version}$2`) : next;
}

/** An entry with its heading's version replaced. */
export const renameLogEntry = (entry: string, version: string) => entry.replace(/^### \S+ — /, `### ${version} — `);
