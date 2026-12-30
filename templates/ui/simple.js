/**
 * The simple view, for someone who does not program: one thing at a time, in everyday words. Each export is a screen, as
 * core.js describes them. A yes or an answer also builds the ticket on, so there is no second step to know about.
 */
import { act, app, ask, back, bar, button, can, canAct, clear, dim, el, field, go, goOn, icon, isWide, link, list, navigate, outbox, read, redraw, remember, send, sendWords, tag, text, toast, unsend, valueOf } from './core.js';
import { afterYes, asks, headline, markOf, standing, technical, unsettled } from './asks.js';
import { content, stage } from './files.js';
import { prose } from './reading.js';

const enc = encodeURIComponent;
const mine = () => remember('simple', { thanks: null, choice: {}, changing: null, whole: {}, sent: null, finished: false });
const primary = (label, press, key, className = 'primary') => button(label, press, { className, disabled: app.busy, key });

/** The whole ticket, asked for once for each state it is in. */
function whole(id, mark) {
  const kept = mine().whole, key = JSON.stringify(mark);
  if (kept[id]?.key !== key) {
    kept[id] = { key, ticket: kept[id]?.ticket };
    read('/api/ticket?id=' + enc(id)).then(({ data }) => { if (kept[id].key === key) { kept[id].ticket = data; redraw(); } }, () => { delete kept[id]; });
  }
  return kept[id].ticket;
}

/** Does what was decided, builds the ticket on, and says thank you. `decide` returns false when it waits for a connection. */
async function settle(item, decide, title, words, start = true) {
  const { id, name } = item;
  try {
    const sent = await decide();
    const problem = sent !== false && start && await goOn(id, true);
    clear('say:' + id);
    Object.assign(mine(), { changing: null, thanks: { id, name, mark: markOf(item), title, words: sent === false ? 'There is no connection now. It is kept on this device and sent by itself.' : problem ? 'What you said is kept, but the work could not start by itself. Someone technical can see why in the Detailed view.' : words } });
    navigate('today');
    redraw();
    scrollTo(0, 0);
  } catch (error) { toast(error.message); }
}

/** Yes, or what should be different. `say` is the action that takes words. */
function decide(item, { yes, final, accept, thanks, other, question, say, sayThanks, builds = true }) {
  if (!canAct()) return dim('Nothing can be changed from here now.');
  const { id } = item, open = mine().changing === id, key = 'say:' + id;
  const change = () => {
    const value = valueOf(key);
    if (!value) return toast('Write what should be different first.');
    settle(item, () => say(value), 'Thank you, it will be changed', sayThanks, builds);
  };
  return [
    el('div', { className: 'bar' }, primary(yes, () => settle(item, accept, ...thanks), 'yes:' + id, final ? 'yes' : undefined),
      !open && button(other, () => { mine().changing = id; redraw(); document.querySelector('[data-key="' + key + '"]')?.focus(); }, { key: 'other:' + id })),
    open && [field({ key, label: question, type: 'textarea', rows: 3 }), bar(primary('Send', change, 'send:' + id), button('Never mind', () => { mine().changing = null; redraw(); }, { key: 'not:' + id }))],
  ];
}

const waiting = (id) => {
  const held = outbox().find((one) => one.id === id);
  return held && [tag(held.problem ? 'Not sent' : 'Waiting to send', held.problem ? 'bad' : 'wait'), text(held.text), dim(held.problem || 'Kept on this device. It is sent when you are back online.'), bar(button('Do not send', () => unsend(id)))];
};

/** Whether there is a page or a picture to open. */
const lookable = (one) => Boolean(one.review || one.designs);

/** The question of a ticket or of a run that waits: its choices, and room for other words. */
function question(item, words, choices, reply, seen = false) {
  const { id } = item, key = 'say:' + id, picked = mine().choice[id];
  const later = () => { const others = asks(app.today).filter((one) => one.id !== id); if (others.length) navigate('today/' + enc(others[0].id)); toast('It stays here until you have an answer.'); };
  const answer = () => {
    const own = valueOf(key), value = [picked, own].filter(Boolean).join('. ');
    if (!value) return toast(choices.length ? 'Choose one, or write your answer first.' : 'Write your answer first.');
    delete mine().choice[id];
    reply(value);
  };
  return [
    el('h2', null, words),
    item.one.words?.about && text(item.one.words.about),
    !seen && lookable(item.one) && bar(go('Open it and look', 'files/' + enc(id), { className: 'button' })),
    choices.length > 0 && el('div', { className: 'answers', role: 'group', ariaLabel: 'Your answer' }, choices.map((one) => button([el('strong', null, one.label), one.about && el('span', { className: 'dim' }, one.about)],
      () => { mine().choice[id] = picked === one.label ? undefined : one.label; redraw(); }, { key: 'pick:' + id + ':' + one.label, ariaPressed: String(picked === one.label) }))),
    canAct() ? [field({ key, label: choices.length ? 'Or say it in your own words' : 'Your answer', type: 'textarea', rows: 3 }),
      bar(primary('Send my answer', answer, 'send:' + id), button('I\'m not sure, leave it for now', later, { className: 'quiet', key: 'later:' + id }))] : dim('Nothing can be changed from here now.'),
  ];
}

const plan = (item, words, said) => [
  el('h2', null, item.name),
  dim('Nothing has been made yet. This is what will be made if you say yes.'),
  words,
  decide(item, { yes: 'Yes, go ahead', accept: () => send({ action: 'accept', id: item.id }, { quiet: true }), thanks: ['Good, it will be made', 'You will be asked here when there is something to see or to decide.'], other: 'Something should be different', question: 'What should be different?', ...said }),
];
/** What a ticket is for: the everyday words when an agent wrote them, else the ticket's own. */
const about = (ticket) => (!ticket ? dim('Getting it.') : [ticket.plain?.about ? text(ticket.plain.about) : prose(ticket.what || ticket.title),
  !ticket.plain?.about && ticket.criteria.length > 0 && [el('strong', null, 'It is done when'), el('ul', null, ticket.criteria.map((one) => el('li', null, one.text)))]]);

const approving = (item) => decide(item, { yes: 'Yes, it looks good', final: true, accept: () => send({ action: 'approve', id: item.id }, { quiet: true }), thanks: ['Good, you said yes', afterYes(app.today)],
  other: 'Something should change', question: 'What should change?', say: (value) => sendWords('changes', item.id, value, { start: true, quiet: true, keep: true }), sayThanks: 'You will be asked to look again when it is done.' });

const answer = (item) => (value) => settle(item, () => sendWords('answer', item.id, value, { start: true, quiet: true, keep: true }), 'Thank you, that helps', 'The work goes on with your answer. You will be asked when there is something to see.');
const answering = (item, seen) => question(item, item.one.needs.question, item.one.words?.choices || [], answer(item), seen);

function open(item) {
  const { kind, id, one, name } = item, held = waiting(id);
  if (held) return [el('h2', null, name), held];
  if (kind === 'question') {
    return question(item, one.question.text, one.question.options.map((option) => ({ label: option.label, about: option.description })), async (value) => {
      try {
        // The run is still going, so it only has to hear it. A choice goes back as the run named it.
        await send({ action: 'live-answer', ticket: id, question: one.question.id, text: one.question.options.find((option) => option.label === value)?.value ?? value }, { quiet: true });
        clear('say:' + id);
        mine().thanks = { id, name, mark: markOf(item), title: 'Thank you, that helps', words: 'The work goes on with your answer.' };
        redraw();
      } catch (error) { toast(error.message); }
    });
  }
  if (kind === 'answer') return answering(item);
  if (kind === 'plan') return plan(item, [about(whole(id, one)), el('strong', null, 'The plan'), prose(one.planText)], { say: (value) => sendWords('answer', id, value, { start: true, quiet: true, keep: true }), sayThanks: 'It is made with what you said in mind.' });
  // Written again, not built: it comes back here to be read.
  if (kind === 'draft') return plan(item, about(whole(id, one)), { builds: false, say: (value) => send({ action: 'draft', edit: id, text: value, keep: true }, { quiet: true }), sayThanks: 'The plan is being written again. It shows up here in a few minutes.' });
  if (kind === 'answered') return [el('h2', null, name), text('You have already dealt with this. The work can go on.'), canAct() && bar(primary('Go on', () => settle(item, () => {}, 'Good, the work goes on', 'You will be asked here when there is something to see.'), 'on:' + id))];
  return [
    el('h2', null, name), text(one.words?.about || 'It is made, and waits for you to look at it.'),
    one.needs.question !== 'Waits for your approval.' && !one.words?.about && prose(one.needs.question),
    lookable(one) ? bar(go('Open it and look', 'files/' + enc(id), { className: 'button primary' })) : [dim('There is no page or picture to open for this one.'), checks(one.words), approving(item)],
  ];
}
const checks = (plain) => plain?.check?.length > 0 && el('div', { className: 'stack' }, el('strong', null, 'Worth checking'), el('ul', null, plain.check.map((one) => el('li', null, one))));

const titled = (one) => one.plain || one.title;
/** Work that could not begin yet. The board goes on trying, so there is nothing to do and no reason to give. */
const kept = (today, id) => today.kept.find((one) => one.id === id);
const soon = (one) => (one.told ? 'It starts a little later than usual. The person who looks after this board has been told, and you do not have to do anything.' : 'It starts in a moment. You do not have to do anything.');
/** What is not being built yet but will be: runs getting ready, and those the board tries again. */
const starting = (today) => [...new Set([...today.jobs.filter((job) => job.kind === 'run' && job.state === 'running').flatMap(({ ids }) => ids), ...today.kept.map(({ id }) => id)])]
  .filter((id) => !today.runs.some((run) => run.ticket === id && run.state === 'running'));
/** Finished work that is not in the project yet, where there is something to see. */
const made = (today) => today.needs.filter((one) => one.needs?.kind === 'merge' && lookable(one));
function news(today) {
  const writing = today.jobs.filter((job) => job.kind === 'draft'), failed = writing.filter((job) => job.state === 'failed');
  return [
    el('section', null, el('h2', null, 'Being made now'),
      writing.some((job) => job.state === 'running') && el('p', null, el('strong', null, 'A wish is being written out as a plan'), el('span', { className: 'line dim' }, 'You will be asked to read it in a few minutes.')),
      today.runs.filter((run) => run.state === 'running').map((run) => el('p', null, link(titled(run) || run.ticket, 'ticket/' + enc(run.ticket), { className: 'title' }), run.waits ? el('span', { className: 'line dim' }, 'Waits for ' + run.waits.id + ', which changes the same file') : el('span', { className: 'line dim' }, 'Started ', el('span', { since: run.startedAt }), ' ago. You will be asked when there is something to see.'))),
      starting(today).map((id) => el('p', null, el('strong', null, titled(app.rows?.get(id) || { title: id })), el('span', { className: 'line dim' }, soon(kept(today, id) || {})))),
      !writing.some((job) => job.state === 'running') && !starting(today).length && !today.runs.some((run) => run.state === 'running') && dim('Nothing right now.')),
    made(today).length > 0 && el('section', null, el('h2', null, 'Made, to look at'), dim('Someone technical puts these into the project.'),
      made(today).map((one) => link(titled(one), 'files/' + enc(one.id), { className: 'title', key: 'made:' + one.id }))),
    el('section', null, el('h2', null, 'Finished since yesterday'), today.recent.length ? today.recent.map((one) => link(titled(one), 'ticket/' + enc(one.id), { className: 'title' })) : dim('Nothing yet.')),
    failed.length > 0 && el('section', null, el('h2', null, 'A wish that did not work'), text('It could not be written out as a plan. You can send it again.'), bar(go('Ask again', 'new'), canAct() && button('Close this', act({ action: 'dismiss', job: failed[0].id }), { key: 'dismiss' }))),
  ];
}

export const home = {
  title: 'Home', needsRows: true,
  render({ today, params }) {
    const items = asks(today), s = mine(), beside = isWide();
    const chosen = items.find((one) => one.id === params.id);
    const thanks = !chosen || !unsettled([chosen], s.thanks).length ? s.thanks : null;
    const left = unsettled(items, thanks), item = chosen && !thanks ? chosen : left[0];
    const show = (id) => { mine().thanks = null; navigate('today/' + enc(id)); };
    const row = (one, at) => el('a', { className: 'open pick', href: '#/today/' + enc(one.id), key: 'item:' + one.id, onclick: () => { mine().thanks = null; }, ariaCurrent: !thanks && one === item && (beside || chosen) ? 'true' : null },
      el('span', { className: 'dot', ariaHidden: 'true' }, String(at + 1)), el('span', { className: 'grow' }, el('span', { className: 'warn line' }, one.label), el('strong', null, one.name)));
    const box = thanks ? [icon('check', 'done'), el('h2', null, thanks.title), text(thanks.words), left.length > 0 && bar(button('Go to the next one', () => show(left[0].id), { className: 'primary', key: 'next' }))] : item && open(item);
    const panel = box && el('div', { className: 'card box' }, box);
    const rest = technical(today);
    // On a phone, what was chosen has the screen to itself.
    if (!beside && chosen && !thanks) return [back('Home', 'today'), panel];
    return [
      // On a phone the list comes alone, and a thank-you before it.
      !beside && thanks && panel,
      el('div', { className: 'stack' }, el('h1', null, headline(left.length)), el('p', { className: 'dim' }, left.length > 1 ? 'Take them in any order. Each takes a minute or two.' : left.length ? 'It takes a minute or two.' : 'All done. You can close this page.')),
      today.problem && el('div', { className: 'banner warn' }, 'New work cannot start right now. Someone technical can see why in the Detailed view.'),
      (left.length > 0 || (beside && thanks)) && el('div', { className: 'inbox' }, el('div', { className: 'stack' }, thanks && !left.some((one) => one.id === thanks.id) && el('div', { className: 'open pick done' }, el('span', { className: 'dot good' }, icon('check')), el('span', { className: 'grow' }, el('span', { className: 'good line' }, 'Done'), el('strong', null, thanks.name))), left.map(row)), beside && panel),
      el('div', { className: 'pair news' }, news(today)),
      rest > 0 && dim(rest === 1 ? 'One more thing waits for someone technical. It is in the Detailed view.' : rest + ' more things wait for someone technical. They are in the Detailed view.'),
    ];
  },
};

const GROUPS = [['needs', 'Needs you', 'It waits until you have a moment.'], ['technical', 'Waits for someone technical', 'You can leave these alone.'], ['building', 'Being made now', 'You will be asked when there is something to see.'], ['next', 'Coming next', 'These wait to be started.'], ['later', 'Maybe later', 'Nobody has decided on these yet.'], ['finished', 'Finished', '']];
export const all = {
  title: 'All work', tab: 'tickets', needsRows: true,
  render({ today, rows }) {
    const items = new Set(asks(today).map(({ id }) => id)), every = [...rows.values()], names = new Map(every.map((one) => [one.id, titled(one)]));
    const place = (one) => (kept(today, one.id) ? 'building' : items.has(one.id) ? 'needs' : one.group === 'needs' || (one.draft && one.group === 'later') ? 'technical' : one.group);
    const make = (one) => ask({ title: 'Make this now?', label: 'Yes, make it', note: titled(one) + '\n\n' + (today.git.mode === 'merge' ? 'If the automatic checks go well, it is put into the project by itself.' : 'You will be asked when there is something to see or to decide.'), submit: async () => {
      await send({ action: 'run', ids: [one.id], parallel: 1, keep: true }, { quiet: true });
      toast('It is being made.');
    } });
    const line = (one, where) => el('div', { className: 'bar' }, el('a', { className: 'open grow', href: '#/' + (where === 'needs' ? 'today/' : 'ticket/') + enc(one.id), key: 'row:' + one.id }, el('span', { className: 'grow' }, el('strong', null, titled(one)), el('span', { className: 'dim' }, where === 'technical' && one.draft ? 'Has to be read by someone technical' : kept(today, one.id) ? soon(kept(today, one.id)) : standing(one, names))), icon('next')),
      where === 'next' && can(one, 'run') && !today.problem && button('Make it', () => make(one), { aria: 'Make it: ' + titled(one), key: 'make:' + one.id, disabled: app.busy }));
    return [el('h1', null, 'All work'), GROUPS.map(([id, heading, note]) => {
      const found = every.filter((one) => place(one) === id);
      if (id === 'finished') found.sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }));
      const cut = id === 'finished' && !mine().finished ? 5 : found.length;
      return found.length > 0 && el('section', null, el('h2', null, heading), note && el('p', { className: 'dim' }, note), list(found.slice(0, cut).map((one) => line(one, id))),
        found.length > cut && bar(button('Show all ' + found.length, () => { mine().finished = true; redraw(); }, { key: 'all' })));
    }), !every.length && text('There is nothing here yet.')];
  },
};

const getTicket = async ({ id = '' }) => (await read('/api/ticket?id=' + enc(id))).data;
export const one = {
  title: 'All work', tab: 'tickets', load: getTicket,
  render({ today, data: ticket }) {
    const item = asks(today).find(({ id }) => id === ticket.id);
    return [back('All work', 'tickets'), el('div', { className: 'stack' }, el('h1', null, titled({ ...ticket, plain: ticket.plain?.title })), el('p', { className: 'dim' }, standing({ ...ticket, needs: ticket.needs?.kind, plan: ticket.plan, stopped: ticket.stopped?.kind, noDesign: ticket.missingDesigns.length > 0 }, new Map()))),
      !item && ticket.needs?.kind === 'merge' && (ticket.review.length > 0 || ticket.designs) && bar(go('Open it and look', 'files/' + enc(ticket.id), { className: 'button primary' })),
      item && bar(go('Open what is asked', 'today/' + enc(ticket.id), { className: 'button primary' })), el('div', { className: 'card box' }, about(ticket))];
  },
};

/** What was made, to be tried or looked at, with the decision beside it. */
export const look = {
  title: 'Look', tab: 'today',
  // A page or a video starts over when the screen is drawn again.
  watch: (today, { id }) => [today.readOnly, app.busy, today.needs.find((row) => row.id === id)],
  async load({ id = '', file }) {
    const [ticket, found] = await Promise.all([getTicket({ id }), read('/api/files?id=' + enc(id))]);
    const files = found.data.files.filter((one) => !one.problem), review = files.filter((one) => one.group === 'review'), shown = review.length ? review : files;
    const at = Math.max(0, shown.findIndex((one) => one.path === file));
    return { ticket, files: shown, at, shown: shown[at] ? await content(id, shown[at]) : null };
  },
  render({ today, data, params }) {
    const { ticket, files, at, shown } = data, { id } = ticket, item = asks(today).find((one) => one.id === id && ['approve', 'answer'].includes(one.kind));
    const label = (file) => file.what || file.path.split('/').at(-1);
    const held = waiting(id);
    return [back('Home', 'today/' + enc(params.id)), el('div', { className: 'stack' }, el('h1', null, ticket.plain?.title || ticket.title), files[at]?.kind === 'page' && el('p', { className: 'dim' }, 'Try it here. Nothing you press can break anything.')),
      el('div', { className: 'sides' },
        el('div', { className: 'shown' }, files.length > 1 && el('div', { className: 'tabs', role: 'group', ariaLabel: 'What to look at' }, files.map((file, index) => button(label(file), () => navigate('files/' + enc(id) + '?file=' + enc(file.path), { replace: true }), { ariaPressed: String(index === at), key: 'show:' + index }))),
          files[at] ? stage(files[at], shown) : text('There is nothing to open here.'), files[at]?.url && files[at].kind !== 'text' && bar(el('a', { href: files[at].url, target: '_blank', rel: 'noopener' }, 'Open it larger'))),
        el('div', null, el('div', { className: 'card box' }, item?.kind === 'answer' ? held || answering(item, true) : item ? [el('h2', null, 'Is it right?'), checks(ticket.plain), held || approving(item)] : ticket.needs?.kind === 'merge' ? [el('h2', null, 'It is made'), checks(ticket.plain), text('Someone technical puts it into the project. If something should be different, tell them, or ask for it here.'), bar(go('Ask for a change', 'new', { className: 'button' }))] : [el('h2', null, 'Nothing to decide here now'), bar(go('Back to Home', 'today', { className: 'button primary' }))])))];
  },
};

const STARTS = ['Change the words on a page: ', 'Something looks wrong: ', 'People keep asking for '];
export const wish = {
  title: 'Ask for something', tab: 'new',
  render({ today }) {
    const s = mine(), key = 'say:wish';
    const next = el('section', null, el('h2', null, 'What happens next'), el('ol', null, ['In a few minutes, a short plan shows up on Home.', 'You read it, and say yes or what should be different.', 'It gets made, and you are asked when there is something to look at.'].map((one) => el('li', null, one))));
    if (s.sent) return [el('h1', null, 'Got it'), el('div', { className: 'card box' }, text(s.sent)), next, bar(go('Back to Home', 'today', { className: 'button primary' }), button('Ask for something else', () => { mine().sent = null; redraw(); }, { key: 'again' }))];
    const box = () => document.querySelector('[data-key="' + key + '"]');
    const begin = (words) => { const node = box(); node.value = words + node.value; node.dispatchEvent(new Event('input', { bubbles: true })); node.focus(); };
    const post = async () => {
      const value = valueOf(key);
      if (!value) return toast('Write your wish first.');
      try {
        await send({ action: 'draft', text: value, keep: true }, { quiet: true });
        clear(key);
        Object.assign(mine(), { sent: value, thanks: null });
        redraw();
        scrollTo(0, 0);
      } catch (error) { toast(error.message); }
    };
    return [el('div', { className: 'stack' }, el('h1', null, 'What would you like?'), el('p', { className: 'dim' }, 'Say it the way you would say it to a person. One wish at a time works best.')),
      field({ key, label: 'Your wish', type: 'textarea', rows: 5, maxLength: 5000 }),
      el('div', { className: 'stack' }, el('strong', null, 'Not sure how to start? Use one of these'), bar(STARTS.map((words) => button(words.replace(/[: ]+$/, ''), () => begin(words), { key: 'start:' + words })))),
      today.problem ? el('div', { className: 'banner warn' }, 'Wishes cannot be written out right now. Someone technical can see why in the Detailed view.')
        : canAct() ? bar(primary('Send my wish', post, 'send'), dim('Nothing is made until you have said yes to the plan.')) : dim('Nothing can be changed from here now.'),
      next];
  },
};
