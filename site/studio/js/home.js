// The tablet and laptop Home page (redesign, 2026-12): greeting, headline numbers, a Posts overview, the next
// scheduled live, a box to capture an idea, and quick starts. The sidebar leads to every other page.
// Design only, except two additions the redesign brought in (display of data the app already loads):
// "Next live" and "Capture an idea" (saves a poem the same way the editor does).
import { h, tabIcon, pencilIcon, micIcon, uploadIcon, fmtDate, toast } from './ui.js';
import { loadStats, summarize, loadAccounts } from './stats-data.js';
import * as auth from './auth.js';
import { sb } from '../../shared/supabase.js';

const greeting = () => {
  const hr = new Date().getHours();
  return hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
};
const ago = (iso) => {
  const d = Math.round((Date.now() - Date.parse(iso)) / 86400000);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};

export async function homeView(api) {
  const { go, nav, db } = api;
  const owner = await auth.ownerInfo().catch(() => null);
  const who = owner?.name || '';

  /* ----- headline numbers ----- */
  const tile = (label) => { const v = h('b', {}, '–'); const sub = h('span', { class: 'muted small' }); return { v, sub, el: h('button', { class: 'home-tile', type: 'button', onclick: () => go('performance') }, h('span', { class: 'muted small' }, label), v, sub) }; };
  const tViews = tile('Total views'); const tPosts = tile('Posts'); const tLives = tile('Lives'); const tAcc = tile('Accounts'); const tTop = tile('Most watched live');
  const strip = h('div', { class: 'home-strip' }, tViews.el, tPosts.el, tLives.el, tAcc.el, tTop.el);

  /* ----- Posts overview: local posts and drafts, plus lives ----- */
  let filter = 'all';
  let rows = [];
  const body = h('div', { class: 'ov-body' }, h('p', { class: 'muted small' }, 'Loading…'));
  const chips = h('div', { class: 'seg chips' });
  const KIND = { audio: 'Audio', video: 'Video', live: 'Live' };
  const paint = () => {
    chips.replaceChildren(...[['all', 'All'], ['draft', 'Drafts'], ['published', 'Published'], ['live', 'Live']].map(([k, l]) =>
      h('button', { class: 'chip' + (filter === k ? ' on' : ''), type: 'button', onclick: () => { filter = k; paint(); } }, l)));
    const shown = rows.filter((r) => filter === 'all' || (filter === 'live' ? r.kind === 'live' : filter === 'draft' ? r.status !== 'published' && r.kind !== 'live' : r.status === 'published' && r.kind !== 'live')).slice(0, 6);
    if (!shown.length) { body.replaceChildren(h('p', { class: 'muted small' }, rows.length ? 'Nothing here yet.' : 'Your posts and lives show up here.')); return; }
    body.replaceChildren(h('div', { class: 'ov-row ov-hd muted' }, h('span', {}, 'Post'), h('span', {}, 'Type'), h('span', {}, 'Status'), h('span', {}, 'Views'), h('span', {}, 'Likes'), h('span', {}, 'Comments')),
      ...shown.map((r) => h('button', { class: 'ov-row', type: 'button', onclick: () => (r.kind === 'live' ? nav.openLive(r.id) : nav.open(r.id)) },
        h('span', { class: 'ov-t' }, h('b', {}, r.title || 'Untitled'), h('small', { class: 'muted' }, r.when)),
        h('span', { class: 'muted' }, KIND[r.kind] || r.kind),
        h('span', { class: 'badge st-' + (r.kind === 'live' || r.status === 'published' ? 'published' : 'draft') }, r.kind === 'live' ? (r.state === 'live' ? 'On air' : 'Ended') : r.status === 'published' ? 'Published' : 'Draft'),
        h('span', {}, String(r.views ?? '–')), h('span', {}, String(r.likes ?? '–')), h('span', {}, String(r.comments ?? '–')))));
  };
  const overview = h('section', { class: 'card home-ov' },
    h('div', { class: 'toolbar' }, h('h3', {}, 'Posts overview'), h('button', { class: 'linkbtn', type: 'button', onclick: () => go('studio') }, 'View all')),
    chips, body);
  paint();

  /* ----- Next live ----- */
  const nextBody = h('p', { class: 'muted small' }, 'Loading…');
  const nextCard = h('section', { class: 'card home-next' }, h('h3', {}, 'Next live'), nextBody);
  (async () => {
    if (!navigator.onLine) { nextBody.textContent = 'Needs internet.'; return; }
    const { data, error } = await sb.from('live_sessions').select('item_id,starts_at,state').eq('state', 'scheduled').order('starts_at', { ascending: true, nullsFirst: false });
    if (error) { nextBody.textContent = 'Not available right now.'; return; }
    const upcoming = (data || []).filter((r) => r.starts_at).find((r) => Date.parse(r.starts_at) > Date.now() - 3600000) || (data || [])[0];
    if (!upcoming) { nextBody.textContent = 'Nothing scheduled.'; return; }
    const { data: it } = await sb.from('published_items').select('title').eq('id', upcoming.item_id).maybeSingle();
    nextBody.replaceWith(h('div', { class: 'next-live' },
      h('b', {}, it?.title || 'Untitled'),
      h('span', { class: 'muted small' }, upcoming.starts_at ? new Date(upcoming.starts_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'No start time yet'),
      h('button', { class: 'btn soft small', type: 'button', onclick: () => nav.openLive(upcoming.item_id) }, 'Open')));
  })();

  /* ----- Capture an idea ----- */
  const idea = h('textarea', { rows: 4, placeholder: 'Jot a line, a stanza, a title…', 'aria-label': 'Capture an idea' });
  const save = h('button', { class: 'btn primary', type: 'button' }, 'Save as poem');
  save.onclick = async () => {
    save.disabled = true;
    try { if (await api.captureIdea(idea.value)) idea.value = ''; else toast('Write something first.'); } finally { save.disabled = false; }
  };
  const capture = h('section', { class: 'card home-capture' }, h('h3', {}, 'Capture an idea'), idea,
    h('div', { class: 'row' }, h('span', { class: 'muted small grow' }, 'Saved on this device first.'), save));

  /* ----- quick starts ----- */
  const fab = api.makeRecFab();
  const quick = h('div', { class: 'home-quick' }, [
    ['New poem', () => pencilIcon(22), () => api.newPoem()],
    ['Record', () => micIcon(22), () => fab.click()],
    ['Bake a poem', () => tabIcon('bake', 22), () => nav.bake()],
    ['Upload', () => uploadIcon(22), () => api.upload()],
  ].map(([label, icon, fn]) => h('button', { class: 'qa', type: 'button', onclick: fn }, h('span', { class: 'q' }, icon()), label)));

  const el = h('section', { class: 'view home' },
    h('div', { class: 'home-head' },
      h('div', {}, h('h2', {}, who ? `${greeting()}, ${who}` : greeting()), h('p', { class: 'muted' }, new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }))),
      h('button', { class: 'btn primary', type: 'button', onclick: () => api.newPoem() }, 'New poem')),
    strip,
    h('div', { class: 'home-cols' }, overview, h('div', { class: 'home-side' }, nextCard, capture)),
    quick, fab);

  /* ----- data ----- */
  loadAccounts().then((a) => { if (a) tAcc.v.textContent = String(a.total); });
  const local = db.items.toArray().then((all) => all.filter((i) => !i.deletedAt && i.kind !== 'live'));
  loadStats().then(async (d) => {
    const s = summarize(d);
    tViews.v.textContent = String(s.totalViews);
    tPosts.v.textContent = String(s.postCount);
    tLives.v.textContent = String(s.liveCount);
    if (s.mostWatched) { tTop.v.textContent = String(s.mostWatched.views); tTop.sub.textContent = s.mostWatched.title; } else tTop.sub.textContent = 'No lives yet';
    const counts = new Map(d.posts.map((p) => [p.id, p]));
    const posts = (await local).map((i) => ({ id: i.id, kind: i.kind, title: i.title, status: i.status, when: i.status === 'published' ? `Published ${ago(i.publishedAt || i.updatedAt)}` : `Edited ${ago(i.updatedAt)}`, at: Date.parse(i.publishedAt || i.updatedAt) || 0, views: counts.get(i.id)?.views, likes: counts.get(i.id)?.likes, comments: counts.get(i.id)?.comments }));
    const lives = d.lives.map((l) => ({ id: l.id, kind: 'live', state: l.state, title: l.title, status: 'published', when: l.startedAt ? `${l.state === 'live' ? 'On air since' : 'Ended'} ${fmtDate(l.startedAt)}` : '', at: Date.parse(l.startedAt) || 0, views: l.views, likes: '–', comments: '–' }));
    rows = [...posts, ...lives].sort((a, b) => b.at - a.at);
    paint();
  }, async (e) => {
    tViews.sub.textContent = e.message || 'Numbers not available';
    rows = (await local).map((i) => ({ id: i.id, kind: i.kind, title: i.title, status: i.status, when: `Edited ${ago(i.updatedAt)}`, at: Date.parse(i.updatedAt) || 0 })).sort((a, b) => b.at - a.at);
    paint();
  });
  return el;
}
