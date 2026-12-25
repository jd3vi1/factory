/** Everything to look at for one ticket, a file at a time: what to review, its designs, then what its branch changes. */
import { act, app, ask, back, bar, button, can, checked, clear, count, dim, el, field, go, list, navigate, outbox, read, remember, sendWords, tag, text, toast, track, unsend } from './core.js';

import { fold, isShort, prose, words } from './reading.js';

export const title = 'Files';
export const tab = 'tickets';

const GROUPS = [['review', 'To review'], ['design', 'Designs'], ['made', 'New pictures'], ['change', 'Changed files']];
const wide = () => matchMedia('(min-width: 900px)').matches;
const enc = encodeURIComponent;
const seen = () => remember('seen', {});
/** What the screen shows that the board can change. A mock-up or a video starts over when the screen is drawn again. */
export const watch = (today, { id }) => [today.readOnly, today.needs.find((one) => one.id === id)];

// Also used on the ticket's own screen.
export const fileRoute = (id, file) => 'files/' + enc(id) + '?file=' + enc(file.path) + (file.group === 'change' ? '&in=change' : '');
export const lineCounts = (file) => (file.added === null ? 'binary' : [file.added && file.added + ' added', file.deleted && file.deleted + ' removed'].filter(Boolean).join(', ') || 'no lines changed');
export function picture(file, width) {
  return el('img', { src: file.url, alt: file.path, loading: 'lazy', ...width && { width, alt: '' } });
}


/** What was asked for, also shown beside its files. A draft is to be read, so it stands open. */
export function about(ticket, { open = true } = {}) {
  const { id, what, criteria, warnings } = ticket;
  const whole = (value) => ticket.draft || (open && isShort(value)), done = criteria.filter((one) => one.checked).length;
  const left = criteria.filter((one) => !one.checked);
  return [
    fold({ key: 'what:' + id, title: 'What', peek: what, open: whole(what) }, what ? prose(what) : text('Nothing written.')),
    fold({ key: 'done:' + id, title: 'Done when', note: criteria.length > 0 && done + ' of ' + criteria.length + ' done', peek: left.length > 0 && done > 0 && 'Open: ' + left[0].text, open: whole(criteria.map((one) => one.text).join('')) },
      criteria.length ? list(criteria.map((one) => checked(one.checked, words(one.text), one.proof && el('span', { className: 'line dim small' }, 'How we know: ', words(one.proof))))) : el('p', { className: 'warn' }, 'No criteria yet.'),
      criteria.length > 0 && warnings.map((warning) => el('p', { className: 'warn small' }, 'Has ' + warning))),
  ];
}

// Words for a run that could not be sent are shown until they are.
export function held(ticket, waiting) {
  return [tag(waiting.problem ? 'Not sent' : 'Waiting to send', waiting.problem ? 'bad' : 'info'), text(waiting.text), dim(waiting.problem || 'Kept on this device. It is sent when you are back online.'),
    bar(button('Change', () => askChanges(ticket, waiting.text)), button('Do not send', () => unsend(ticket.id)))];
}
/** Works without a connection: the words wait on this device. */
export function askChanges(ticket, value = '') {
  ask({
    title: 'Ask for changes to ' + ticket.id, label: 'Send back with changes', note: 'The next run makes them.',
    fields: [{ key: 'changes', label: 'What should change?', type: 'textarea', value, required: true }],
    submit: async ({ changes }) => {
      if (!await sendWords('changes', ticket.id, changes)) return;
      clear('changes');
      toast('Recorded the changes for ' + ticket.id + '. ', go('Build it', 'build?ids=' + enc(ticket.id)));
    },
  });
}
export const mayChange = (ticket) => !app.today.readOnly && ticket.can.includes('changes') && !outbox().some((one) => one.id === ticket.id);
export const approve = (ticket, then, only) => act({ action: 'approve', id: ticket.id, ...only && { only } }, ({ message }) => {
  toast(message + ' ', go('Finish it', 'build?ids=' + enc(ticket.id)));
  if (then) then();
});

/** The lists of the ticket last looked at, asked for again only when the board says something about it changed. */
let cache = {};
async function lists(id) {
  const mark = JSON.stringify([id, watch(app.today, { id }), app.today.runs.find((one) => one.ticket === id)?.phase, app.today.unreleased.find((one) => one.id === id)]);
  if (cache.mark === mark) return cache;
  const ticket = (await read('/api/ticket?id=' + enc(id))).data;
  const [found, changed] = await Promise.all(['/api/files', '/api/changes'].map((path) => read(path + '?id=' + enc(id)).then(({ data }) => data, (error) => ({ error: error.message }))));
  const items = [...(found.files || []), ...(changed.branches || []).flatMap((branch) => branch.files.map((file) => ({ ...file, group: 'change', kind: 'diff', branch: branch.name })))];
  const problem = found.error || changed.error;
  return (cache = { mark: problem ? '' : mark, ticket, items, problem });
}

export async function content(id, file) {
  if (file.problem || !['text', 'diff'].includes(file.kind)) return null;
  try {
    if (file.kind === 'diff') {
      const { data } = await read('/api/diff?' + new URLSearchParams({ id, branch: file.branch, path: file.path }));
      return data.diff + (data.cut ? '\n(cut: see the rest with git diff)' : '');
    }
    const { data } = await read(file.url);
    return typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  } catch (error) { return { error: error.message }; }
}

export async function load({ id = '', file, in: group }) {
  const found = await lists(id);
  const at = Math.max(0, found.items.findIndex((one) => one.path === file && (group ? one.group === group : true)));
  const item = found.items[at];
  const shown = item && await content(id, item);
  if (item) seen()[id + '\n' + item.group + '\n' + item.path] = true;
  return { ticket: found.ticket, items: found.items, problem: found.problem, at, shown };
}

const note = (id, file) => (file.problem ? 'Missing' : file.group === 'change' ? lineCounts(file) : file.what) + (seen()[id + '\n' + file.group + '\n' + file.path] ? ' (seen)' : '');
const open = (id, file) => navigate(fileRoute(id, file), { replace: true });

function diff(value) {
  const tone = (line) => (/^(\+\+\+|---) /.test(line) ? 'dim' : line.startsWith('+') ? 'good' : line.startsWith('-') ? 'bad' : line.startsWith('@@') ? 'dim' : '');
  return el('pre', { tabIndex: 0 }, value.split('\n').map((line) => el('span', { className: tone(line) }, line + '\n')));
}
export function stage(file, shown) {
  if (file.problem) return text(file.problem, 'warn');
  if (shown?.error) return text(shown.error, 'bad');
  if (file.kind === 'image') return picture(file);
  if (file.kind === 'video') return el('video', { controls: true, src: file.url, width: 640, ariaLabel: file.path });
  // No allow-same-origin: a mock-up's scripts must not reach this page.
  if (file.kind === 'page') return el('iframe', { title: file.path, sandbox: 'allow-scripts', src: file.url, width: '100%', height: '520', frameBorder: '0' });
  if (file.kind === 'pdf') return text('Open this PDF in a new tab with the link above.');
  if (!shown) return text('This file is empty.');
  if (file.kind === 'diff') return diff(shown);
  return /\.(md|markdown)$/i.test(file.path) ? prose(shown) : el('pre', { className: 'wrap', tabIndex: 0 }, shown);
}

/** A file's name, with its folder when another of the group has the same one. */
function named({ path }, rows) {
  const name = (of) => of.split('/').at(-1) || of;
  return rows.some(([other]) => other.path !== path && name(other.path) === name(path)) ? path : name(path);
}
function menu(id, items, at) {
  if (!wide()) {
    const select = field({ key: 'file', label: 'File ' + (at + 1) + ' of ' + items.length, value: String(at), onchange: (event) => open(id, items[Number(event.target.value)]),
      options: items.map((file, index) => [String(index), GROUPS.find(([group]) => group === file.group)[1] + ': ' + file.path + (note(id, file) ? ', ' + note(id, file).trim() : '')]) });
    // The menu follows the address, not what was chosen in it last.
    select.querySelector('select').dataset.key = 'file:' + at;
    return select;
  }
  return GROUPS.map(([group, heading]) => {
    const rows = items.map((file, index) => [file, index]).filter(([file]) => file.group === group);
    return rows.length > 0 && fold({ key: 'group:' + group + ':' + id, title: heading, note: count(rows.length, 'file'), open: group === 'review' || group === items[at].group || rows.length <= 6 }, list(rows.map(([file, index]) => el('a', { className: 'open', title: file.path, href: '#/' + fileRoute(id, file), key: 'view:' + index, ariaCurrent: index === at ? 'true' : null, onclick: (event) => { event.preventDefault(); open(id, file); } },
      el('span', { className: 'grow' }, el(index === at ? 'strong' : 'span', null, named(file, rows)), el('span', { className: 'line small ' + (file.problem ? 'warn' : 'dim') }, note(id, file))), index === at && el('span', { className: 'tag info' }, 'Shown')))));
  });
}

export function render({ data }) {
  const { ticket, items, problem, at, shown } = data;
  const { id, needs } = ticket, file = items[at];
  const steps = ticket.group !== 'against' && track(ticket.step, needs?.kind === 'merge' || ticket.group === 'finished' ? 'good' : needs ? 'warn' : 'info', needs?.kind === 'merge' ? 'Built, and the checks passed' : needs?.kind === 'approve' ? 'Waits for your ' + (ticket.mode === 'build' ? 'review' : 'approval') : needs?.kind === 'answer' ? 'Waits for your answer' : undefined, ticket.mode);
  if (steps) steps.classList.add('full');
  const turn = (by, label, key) => button(label, () => open(id, items[at + by]), { disabled: !items[at + by], key });
  const viewer = file ? [
    el('div', { className: 'card' },
      el('div', { className: 'bar' }, el('div', { className: 'grow' }, el('h2', null, file.path.split('/').at(-1)), dim(file.path + ', ' + (at + 1) + ' of ' + items.length)), file.url && file.kind !== 'text' && el('a', { className: 'button quiet', href: file.url, target: '_blank', rel: 'noopener' }, 'Open in a new tab')),
      file.group === 'review' && file.what && text(file.what),
      stage(file, shown)),
    items.length > 1 && el('div', { className: 'pair' }, turn(-1, 'Previous', 'previous'), turn(1, 'Next', 'next')),
  ] : [el('div', { className: 'card' }, text(problem || 'There are no files to look at: none are recorded, and nothing is committed on a branch.'))];
  const side = [
    file && menu(id, items, at),
    problem && file && el('p', { className: 'bad' }, problem),
    // Behind their headings, so that the files stay in view.
    ...about(ticket, { open: false }),
  ];
  const body = [
    back(id, 'ticket/' + enc(id)),
    el('div', { className: 'stack' }, dim(id + ', ' + ticket.epic), el('h1', null, ticket.title), steps),
    (needs?.kind === 'approve' || needs?.kind === 'answer') && needs.question !== 'Waits for your approval.' && el('div', { className: 'card' }, prose(needs.question)),
    wide() ? el('div', { className: 'sides' }, el('div', null, viewer), el('div', { className: 'stay', data: { scroll: 'side:' + id } }, side)) : el('div', { className: 'stack' }, side[0], viewer, side.slice(1)),
  ];
  const foot = needs?.kind === 'merge' ? [!app.today.readOnly && go('Merge on the ticket', 'ticket/' + enc(id), { className: 'button primary' })]
    : needs?.kind === 'answer' && can(ticket, 'answer') ? [go('Answer on the ticket', 'ticket/' + enc(id), { className: 'button primary' })]
    // What a plan creates is chosen on the ticket.
    : ticket.mode === 'plan' && needs?.kind === 'approve' ? [go('Decide on the ticket', 'ticket/' + enc(id), { className: 'button primary' })]
    : [mayChange(ticket) && button('Ask for changes', () => askChanges(ticket), { key: 'changes' }),
      can(ticket, 'approve') && button('Approve', approve(ticket, () => navigate('ticket/' + enc(id))), { className: 'primary', disabled: app.busy, key: 'approve' })];
  const shownFoot = foot.filter(Boolean);
  // On a phone the way on is always in reach.
  return { body, foot: shownFoot.length || wide() ? shownFoot : [go('Open the ticket', 'ticket/' + enc(id)), can(ticket, 'run') && go('Build', 'build?ids=' + enc(id), { className: 'button primary' })].filter(Boolean) };
}

// The arrow keys step through the files, as they did before.
addEventListener('keydown', (event) => {
  const by = { ArrowLeft: 'previous', ArrowRight: 'next' }[event.key];
  if (!by || !location.hash.startsWith('#/files/') || event.altKey || event.metaKey || event.ctrlKey) return;
  if (/^(INPUT|TEXTAREA|SELECT|VIDEO|PRE)$/.test(event.target.tagName) || document.getElementById('dialog').open) return;
  document.querySelector('[data-key="' + by + '"]')?.click();
});
