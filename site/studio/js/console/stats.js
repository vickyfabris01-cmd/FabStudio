// The live counts: Views, Watching, Love, Shares. They sit in the chat header as one slim row (icon + number,
// no boxes). Hover shows the name. +1 floats up on a new view or watcher, and -1 floats away when someone leaves.
// All counts are for this live.
import { h, eyeIcon, loveIcon, shareIcon } from '../ui.js';

export function statCards(engine) {
  const mk = (icon, label) => {
    const v = h('b', { class: 'stat-v' }, '–');
    return { v, el: h('div', { class: 'stat', title: label, 'aria-label': label }, icon, h('span', { class: 'stat-l' }, label), v) };
  };
  const views = mk(eyeIcon(14), 'Views'); const watching = mk(h('span', { class: 'stat-live', 'aria-hidden': 'true' }), 'Watching now');
  const love = mk(loveIcon(14), 'Love');
  love.el.classList.add('is-love');
  const shares = mk(shareIcon(14), 'Shares');
  const el = h('div', { class: 'c-stats' }, views.el, watching.el, love.el, shares.el);
  let pv = null; let pw = null;

  const float = (card, diff) => {
    if (!diff || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const f = h('span', { class: 'stat-fl ' + (diff > 0 ? 'up' : 'down') }, `${diff > 0 ? '+' : '-'}${Math.min(9, Math.abs(diff))}`);
    card.append(f);
    setTimeout(() => f.remove(), 1500);
  };

  function paint() {
    const s = engine.s;
    views.v.textContent = String(s.views);
    watching.v.textContent = s.watching == null ? '–' : String(s.watching);
    love.v.textContent = String(s.love);
    shares.v.textContent = String(s.shares || 0);
    if (pv != null) float(views.el, s.views - pv);
    if (pw != null && s.watching != null) float(watching.el, s.watching - pw);
    pv = s.views; pw = s.watching == null ? pw : s.watching;
  }
  return { el, paint };
}
