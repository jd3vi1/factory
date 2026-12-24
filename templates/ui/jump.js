/** On a page longer than two screens: to its top and its bottom, over the bar at the foot. */
import { el } from './core.js';

const page = document.documentElement;
const to = (label, arrow, place) => el('button', { type: 'button', ariaLabel: label, title: label, onclick: () => scrollTo({ top: place(), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) }, el('span', { ariaHidden: 'true' }, arrow));
const up = to('To the top', '\u2191', () => 0), down = to('To the bottom', '\u2193', () => page.scrollHeight);
const box = el('div', { id: 'jump', hidden: true }, up, down);

function look() {
  const left = page.scrollHeight - window.innerHeight - scrollY;
  box.hidden = page.scrollHeight < window.innerHeight * 2;
  // Only the way that leads somewhere, so that as little as possible is covered.
  up.hidden = scrollY < 8;
  down.hidden = left < 8;
}
export function jumps() {
  document.getElementById('foot').after(box);
  addEventListener('scroll', look, { passive: true });
  addEventListener('resize', look);
  // Sections fold and screens change without a scroll.
  new window.ResizeObserver(look).observe(document.getElementById('main'));
}
