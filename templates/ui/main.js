/** Starts the page: the first screen is loaded with it, the others when they are opened. */
import { start } from './core.js';
import { jumps } from './jump.js';
import * as today from './today.js';

jumps();
start({
  today: () => today,
  tickets: () => import('./tickets.js'),
  ticket: () => import('./ticket.js'),
  files: () => import('./files.js'),
  new: () => import('./new.js'),
  build: () => import('./build.js'),
  runs: () => import('./runs.js'),
  run: () => import('./run.js'),
  project: () => import('./project.js'),
  cost: () => import('./cost.js'),
  settings: () => import('./settings.js'),
  actions: () => import('./actions.js'),
});
