/** How a run's output and its job are put into words. No page in here, so the tests can read it. */

/** Runs write their times for any reader: shown in the time zone of this browser, with the day when that is not today. */
export function readable(text) {
  const time = (iso) => { const at = new Date(iso); return at.toLocaleString(undefined, { ...(at.toDateString() !== new Date().toDateString() && { day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit' }); };
  return text.replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ(?= {2})/g, time).replace(/\b(\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC\b/g, (all, day, at) => time(day + 'T' + at + 'Z'));
}

/**
 * The lines of a run that say how it goes: what the agent said and changed, how commands and checks ended, and what
 * factory decided. Looking around, and commands that said nothing, are left to the full output.
 */
export function glance(text) {
  const rows = [], commands = {};
  let open;
  for (const raw of text.split('\n')) {
    const [, id = '', line] = /^(?:\[([\w-]+)\] )?(.*)$/.exec(raw);
    const [, at, said] = /^(\d{4}-\d\d-\d\dT[\d:]+Z) {2}(.*)$/.exec(line) || [];
    const add = (tone, words) => { open = { id, at, tone, words }; rows.push(open); };
    if (!at) {
      const [, mark, words] = /^([\u2714\u2716!]) +(.*)$/.exec(line) || [];
      if (mark) add(mark === '!' || / {2}needs you: /.test(words) ? 'warn' : mark === '\u2714' ? 'good' : 'bad', words);
      else if (/^(Running \S+ \u2014 |Retrying |Merged |Released |Pushed |Handing |\S+ is out of usage)/.test(line)) add('head', line);
      else if (open && open.tone === 'note' && /^ {7}\S/.test(line)) open.words += '\n' + line.trim();
      else open = undefined;
      continue;
    }
    const [, sign, , took, which, counted] = /^ {2}([\u2716\u2192]) (Failed|Finished) after ((?:\d+[hms] ?)+)(?: \((.*?)\))?(?:: (.*))?$/.exec(said) || [];
    if (sign) add(sign === '\u2716' ? 'bad' : 'good', (which || commands[id] || 'A command') + (counted ? ': ' + counted : sign === '\u2716' ? ' failed' : ' finished') + ' (' + took.trim() + ')');
    else if (said.startsWith('Running ')) { commands[id] = said.slice(8); open = undefined; }
    else if (said.startsWith('Changed ')) {
      const last = rows.at(-1), files = said.slice(8);
      if (last && last.files && last.id === id) { if (!last.files.includes(files)) last.files.push(files); last.words = 'Changed ' + last.files.join(', '); }
      else { add('file', said); open.files = [files]; }
    } else if (/^\u203a /.test(said)) add('check', 'Check ' + said.slice(2).replace(/\u2026.*$/, ''));
    else if (/^ +(passed|failed) after /.test(said) && rows.length) { const last = rows.findLast((row) => row.tone === 'check' && row.id === id); if (last) last.words += ', ' + said.trim(); }
    else if (!/^(Looked at |Searched for |In all: | +and \d+ more)/.test(said)) add('note', said);
  }
  return rows;
}

/** The last `limit` lines, and how many stand before them. */
export function tail(text, limit) {
  const all = text.replace(/\n+$/, '').split('\n');
  return { hidden: Math.max(0, all.length - limit), text: all.slice(-limit).join('\n') };
}

/** The ticket a drafting run wrote, from the line that names its file. */
export const drafted = (output) => /^(?:Drafted|Revised) (?:\S*\/)?([A-Za-z]\w*-\d+)/m.exec(output)?.[1] ?? null;

/** What a job does, in words. */
export function jobTitle({ kind, ids, epic }) {
  const some = ids.length === 1 ? ids[0] : ids.length + ' tickets';
  if (kind === 'run') return ids.length ? 'Building ' + some : 'Building the queue' + (epic ? ', ' + epic : '');
  if (kind === 'draft') return ids.length ? 'Rewriting ' + some : 'Drafting a ticket';
  if (kind === 'merge') return 'Merging ' + (ids.length ? some : 'finished work');
  return { import: 'Importing issues', release: 'Making a release', gate: 'Checking this folder', verify: 'Checking a release', 'verify-main': 'Checks on main', sync: 'Bringing in what is new' }[kind] ?? kind;
}

export const STATES = {
  running: ['Running', 'work'], stopping: ['Stopping', 'wait'], finished: ['Finished', 'good'], 'needs you': ['Needs you', 'approve'],
  'budget reached': ['Budget reached', 'limit'], stopped: ['Stopped', 'wait'], failed: ['Failed', 'bad'],
};
