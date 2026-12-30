/** Starts the page: the first screen is loaded with it, the others when they are opened. */
import { start } from './core.js';
import { jumps } from './jump.js';
import * as today from './today.js';

jumps();
/** The other screens have styles of their own, which the first one does without. */
let more;
const styles = () => (more ??= new Promise((done) => {
  const sheet = document.createElement('link');
  Object.assign(sheet, { rel: 'stylesheet', href: new URL('more.css', import.meta.url).pathname, onload: done, onerror: () => { sheet.remove(); more = undefined; done(); } });
  document.head.append(sheet);
}));
const screen = (load) => () => Promise.all([load(), styles()]).then(([module]) => module);
const simple = (name) => screen(() => import('./simple.js').then((module) => module[name]));
const detailed = {
  today: () => today,
  tickets: screen(() => import('./tickets.js')),
  ticket: screen(() => import('./ticket.js')),
  files: screen(() => import('./files.js')),
  new: screen(() => import('./new.js')),
  build: screen(() => import('./build.js')),
  runs: screen(() => import('./runs.js')),
  run: screen(() => import('./run.js')),
  project: screen(() => import('./project.js')),
  cost: screen(() => import('./cost.js')),
  settings: screen(() => import('./settings.js')),
  actions: screen(() => import('./actions.js')),
};
start({ detailed, simple: { today: simple('home'), tickets: simple('all'), ticket: simple('one'), files: simple('look'), new: simple('wish') } });
