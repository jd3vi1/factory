/** Everything the board can do, in one list that can be searched: a screen to open, or a command to start. */
import { app, ask, bar, button, canAct, el, field, icon, navigate, read, remember, send, tag } from './core.js';

export const title = 'All actions';
export const tab = 'actions';

const shown = new WeakSet();
export async function load(params) {
  const { data } = await read('/api/commands');
  // Once a visit, and not on a phone, where it would bring up the keyboard.
  if (!shown.has(params) && matchMedia('(min-width: 900px)').matches) setTimeout(() => document.querySelector('[data-key="actions:q"]')?.focus({ preventScroll: true }));
  shown.add(params);
  return data;
}

/** Asks first, then starts it and goes to where it can be watched. */
function start({ label, note, body, fields }) {
  ask({
    title: label + '?', note, label, fields,
    submit: async (values) => {
      const { job } = await send(body(values));
      if (job) navigate('run/' + job);
    },
  });
}

function groups(today, has) {
  const t = today.commands.ui.replace(/ ui$/, ''), main = today.git.main;
  const go = (name, about, route, command, missing) => ({ name, about, route, command, missing });
  const run = (name, about, command, label, body, missing, fields) => ({ name, about, command, label, body, missing, fields });
  return [
    ['Build', [
      go('Build one ticket, or several', 'Opens the tickets. Pick some, then build them.', 'tickets', today.commands.run + ' <id>'),
      go('Build the whole queue', 'Opens the build screen for everything that is ready.', 'build', today.commands.run),
      go('Work through the night, with a budget', 'Opens the build screen. Choose to run unattended there.', 'build', today.commands.run + ' --unattended'),
      go('Hand a ticket to another agent', 'Open the ticket, build it, and choose the other agent.', 'tickets', today.commands.run + ' --handoff'),
      go('Watch or stop what runs', 'Opens the runs and their output.', 'runs', t + ' status'),
    ]],
    ['Tickets', [
      go('Have an agent write a ticket', 'Say what you want in a line or two. You accept the draft first.', 'new?tab=describe', t + ' draft'),
      go('Write a ticket yourself', 'Opens a form with every field.', 'new?tab=write', t + ' new'),
      run('Design what is missing', 'Makes a design ticket for every open ticket whose design is not there. Build those to have them drawn.', t + ' design --missing', 'Make the design tickets',
        () => ({ action: 'design' }), !has.designs && 'Add "designs" to the settings file.'),
      go('Import issues from GitHub', 'Copies open issues into drafts.', 'new?tab=import', t + ' import github', !has.issues && 'Needs the gh CLI. Install it, then run gh auth login.'),
      go('Answer, approve or send back', 'Opens what waits for you.', 'today', t + ' answer'),
      go('Move, note or change the agent', 'Open a ticket from the list.', 'tickets', t + ' move'),
    ]],
    ['Project', [
      go('Merge what is finished', 'Opens what is ready to merge and release.', 'project', t + ' merge'),
      run('Release what is merged', 'Versions, logs and tags the tickets that reached ' + main + '.', t + ' release', 'Make the release',
        () => ({ action: 'release' }), !has.releases && 'Each run releases its own tickets here. Change release.when in the settings file to release separately.'),
      run('Run the checks', has.gate.length ? 'On this folder: ' + has.gate.join(', ') + '.' : 'The gate, on this folder.', t + ' gate', 'Run the checks',
        () => ({ action: 'gate' }), !has.gate.length && 'Add a "gate" step to the settings file.'),
      ...(has.verify.length ? has.verify : [null]).map((kind) => run(kind ? 'Run one check: ' + kind : 'Run one focused check', 'One check only, with its own log.', t + ' verify ' + (kind || '<kind>'), kind ? 'Run ' + kind : 'Run it',
        ({ args }) => ({ action: 'verify', kind, args: args.split(/\s+/).filter(Boolean) }), !kind && 'Add checks under "verify.commands" in the settings file.',
        [{ key: 'args', label: 'Arguments, if any', hint: 'Separate them with spaces.' }])),
      run('Test what is on ' + main, has.afterRelease.length ? 'Runs ' + has.afterRelease.join(', ') + '. A new failure becomes a ticket.' : 'The slow checks. A new failure becomes a ticket.', t + ' verify-main', 'Test ' + main,
        () => ({ action: 'verify-main' }), !has.afterRelease.length && 'Add "afterRelease" checks to the settings file.'),
      run('Sync with ' + (has.remote || 'the remote'), 'Brings in what is new there, such as tickets changed on another computer. Nothing is pushed.', t + ' sync', 'Sync',
        () => ({ action: 'sync' }), !has.remote && 'This project has no Git remote. Add one with git remote add.'),
      go('Check and repair the setup', 'Opens the health of the project, with a repair button.', 'project', t + ' doctor --fix'),
      go('See cost and suggestions', 'What the runs took, and what would save.', 'cost', t + ' usage --suggest'),
      go('Change a setting', 'Opens the settings.', 'settings', 'factory.config.json'),
      run('Send a test notice', 'Checks that notices reach you.', t + ' notify', 'Send it',
        () => ({ action: 'notify' }), !has.notifies && 'Set FACTORY_NTFY_URL where the board is started, or "notify" in the settings file.'),
      run('Restart the board', 'Starts it again with the factory that is installed. Not while something it started still runs.', t + ' ui', 'Restart',
        () => ({ action: 'restart' })),
      run('Look for a newer factory', 'Asks npm. If there is one, the board offers to install it.', t + ' ui --update', 'Look',
        () => ({ action: 'update-look' }), !today.update && 'Start the board with --update and the command that installs factory.'),
    ]],
  ];
}

function row({ name, about, route, command, label, body, fields, missing }) {
  const words = el('span', { className: 'grow' }, el('strong', null, name), el('span', { className: 'dim small' }, about), command && el('span', { className: 'dim small' }, el('code', null, command)),
    missing && el('span', { className: 'line unset' }, tag('Not set up', 'wait'), el('span', { className: 'line small' }, missing)));
  const node = route && !missing ? el('a', { className: 'open', href: '#/' + route, key: 'go:' + name }, words, icon('next'))
    : el('div', { className: 'stack' }, el('div', { className: 'open' }, words), !route && !missing && canAct() && bar(button(label, () => start({ label, note: about, body, fields }), { key: 'do:' + name, disabled: app.busy, aria: label + ': ' + name })));
  return el('li', { data: { find: (name + ' ' + about + ' ' + (command || '')).toLowerCase() } }, node);
}

/** Hides what does not match, without drawing anew, so the caret stays where it is. */
function filter(box, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  let found = 0;
  for (const group of box.querySelectorAll('section')) {
    let some = 0;
    for (const item of group.querySelectorAll('li')) {
      item.hidden = !words.every((word) => item.dataset.find.includes(word));
      if (!item.hidden) some++;
    }
    group.hidden = !some;
    found += some;
  }
  box.querySelector('[role=status]').hidden = found > 0;
}

export function render({ today, data }) {
  const state = remember('actions', { q: '' });
  const [build, tickets, project] = groups(today, data).map(([name, rows]) => el('section', null, el('h2', null, name), el('ul', { className: 'list' }, rows.map(row))));
  const box = el('div', { className: 'stack' }, el('p', { role: 'status', hidden: true }, 'Nothing matches. Try another word.'), el('div', { className: 'sides' }, el('div', null, build, tickets), el('div', null, project)));
  filter(box, state.q);
  return [
    el('h1', null, 'All actions'),
    el('p', { className: 'dim' }, 'Everything the board can do. Search, or press / from any page.'),
    !canAct() && el('div', { className: 'banner' }, 'Nothing can be started from here now: the board is read-only or there is no connection.'),
    field({ key: 'actions:q', label: 'What do you want to do?', type: 'search', value: state.q, oninput: (event) => { state.q = event.target.value; filter(box, state.q); } }),
    box,
  ];
}
