/** On a page longer than two screens: to its top and its bottom, over the bar at the foot. */
import { el } from './core.js';

const page = document.documentElement;
const to = (label, arrow, place) => el('button', { type: 'button', ariaLabel: label, title: label, onclick: () => scrollTo({ top: place(), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) }, el('span', { ariaHidden: 'true' }, arrow));
const up = to('To the top', '\u2191', () => 0), down = to('To the bottom', '\u2193', () => page.scrollHeight);
const box = el('div', { id: 'jump', hidden: true }, up, down);

/** Whether a button of the page is under this one. No button is smaller than this one, so its corners tell. */
const covers = (one) => {
  const { left, right, top, bottom } = one.getBoundingClientRect();
  return [[left, top], [right - 1, top], [left, bottom - 1], [right - 1, bottom - 1]]
    .some(([x, y]) => document.elementsFromPoint(x, y).some((under) => under.matches('main button, main .button')));
};

function look() {
  const left = page.scrollHeight - window.innerHeight - scrollY;
  box.hidden = page.scrollHeight < window.innerHeight * 2;
  // Only the way that leads somewhere, so that as little as possible is covered.
  up.hidden = scrollY < 8;
  down.hidden = left < 8;
  if (box.hidden) return;
  // It steps aside for a button, unless someone is on it with the keyboard. It keeps its place, so nothing moves.
  const aside = [up, down].map((one) => !one.hidden && !one.matches(':focus-visible') && covers(one));
  [up, down].forEach((one, at) => { one.style.visibility = aside[at] ? 'hidden' : ''; });
}
export function jumps() {
  document.getElementById('foot').after(box);
  addEventListener('scroll', look, { passive: true });
  addEventListener('resize', look);
  // Sections fold and screens change without a scroll.
  new window.ResizeObserver(look).observe(document.getElementById('main'));
}
