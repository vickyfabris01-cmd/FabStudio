// The About page (/about/). For now it holds what used to be the home page hero: the picture of the day (up to 7,
// uploaded in the Studio), what the site offers, the live (now or next) when there is one, and a way to join.
// The text of this page is still to be written; it goes under the hero card.
import { h } from '../shared/dom.js';
import { isMember } from './auth-ui.js';
import { listHero, mediaUrl, nextLive } from './data.js';

// The hero picture of the day: every visitor sees the same one, and it changes at midnight in Nairobi.
function pictureOfTheDay(list) {
  if (!list.length) return null;
  const day = Math.floor((Date.now() + 3 * 3600 * 1000) / 86400000);
  return list[day % list.length];
}

function liveText(l) {
  return l.state === 'live' ? '\u25cf Live now \u00b7 Join' : `Next live \u00b7 ${l.starts_at ? new Date(l.starts_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : l.title}`;
}

export function mount(page) {
  const hero = h('section', { class: 'hero-card' });
  const inner = h('div', { class: 'hero-in' });
  inner.innerHTML = '<div class="hero-brand"><img class="hero-mark" src="/img/fabris-poet-mark.png" alt="" width="44" height="44"><span class="tagline">Words \u00b7 Music \u00b7 Soul</span></div>' +
    '<h1>Join Fabris for electrifying Luo poems.</h1><p>Listen, react, and watch live performances.</p>';
  const cta = h('div', { class: 'about-actions' });
  const listen = h('a', { class: 'hero-live', href: '/' }, 'Listen to the poems');
  const invite = h('a', { class: 'hero-invite', href: `/auth/signup/?next=${encodeURIComponent('/about/')}` }, 'Create account');
  cta.append(listen, invite);
  inner.append(cta);
  hero.append(inner);
  page.view.replaceChildren(hero);

  const paint = () => { invite.hidden = isMember(); };
  paint(); page.onAuth(paint);

  nextLive().then((l) => {
    if (!l || !page.alive()) return;
    cta.prepend(h('a', { class: 'hero-live' + (l.state === 'live' ? ' on' : ''), href: `/live/?id=${l.id}` }, liveText(l)));
  }).catch(() => {});

  listHero().then((pics) => {
    const pic = pictureOfTheDay(pics);
    if (!pic || !page.alive()) return;
    const img = h('img', { class: 'hero-bg', src: mediaUrl(pic.key), alt: '', fetchpriority: 'high', decoding: 'async' });
    img.onload = () => img.classList.add('on');
    hero.classList.add('has-bg');
    hero.prepend(img, h('div', { class: 'hero-shade' }));
  }, () => {});
}
