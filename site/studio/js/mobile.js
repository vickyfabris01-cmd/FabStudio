// Phone screens (under 900px): Home with quick starts, the More menu, the rows used by the short Settings list,
// and the two Tags screens (the list, and one tag). Design only: every action calls what the app already had.
// The laptop keeps its own Home and Settings.
import { h, tabIcon, toast, pencilIcon, micIcon, uploadIcon, fmtDate } from './ui.js';
import { loadStats, summarize, loadAccounts } from './stats-data.js';
import { loadCatalog, addTag, renameTag, deleteTag, tagUsage } from './tags.js';
import { wordsEditor, openDeleteModal } from './tags-panel.js';

/* ---------- small building blocks ---------- */
export const row = ({ icon, title, sub, onclick, danger }) => h('button', { class: 'm-row' + (danger ? ' danger' : ''), type: 'button', onclick },
  icon ? h('span', { class: 'm-ic' }, tabIcon(icon, 20)) : null,
  h('span', { class: 'm-tx' }, h('b', {}, title), sub ? h('small', { class: 'muted' }, sub) : null),
  h('span', { class: 'm-ch' }, tabIcon('chevron', 16)));
export const group = (label, ...rows) => h('div', { class: 'm-group' }, label ? h('p', { class: 'm-lb muted small' }, label) : null, h('div', { class: 'm-list' }, ...rows));
// A screen opened from a list: "‹ Back" on the left, the title next to it.
export const subHeader = (title, backLabel, onBack) => h('div', { class: 'toolbar m-subbar' },
  h('button', { class: 'm-back', type: 'button', onclick: onBack }, tabIcon('back', 18), h('span', {}, backLabel)), h('h2', {}, title), h('span', { class: 'm-back-gap' }));

/* ---------- Home ---------- */
// api: { go, nav, db, poemName, newPoem, upload, makeRecFab }
export async function mobileHomeView(api) {
  const { go, nav, db, poemName } = api;
  const fab = api.makeRecFab();   // the red button: it appears only while a recording runs (the Record tile starts it)

  const quick = h('div', { class: 'm-quick' }, [
    ['New poem', () => pencilIcon(24), () => api.newPoem()],
    ['Record', () => micIcon(24), () => fab.click()],
    ['Bake a poem', () => tabIcon('bake', 24), () => nav.bake()],
    ['Upload', () => uploadIcon(24), () => api.upload()],
  ].map(([label, icon, fn]) => h('button', { class: 'm-qs', type: 'button', onclick: fn }, h('span', { class: 'm-qi' }, icon()), label)));

  const poems = (await db.poems.toArray()).filter((p) => !p.deletedAt).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const items = (await db.items.toArray()).filter((r) => r.kind !== 'live');
  const drafts = items.filter((r) => r.status !== 'published');
  const posts = items.filter((r) => r.status === 'published').sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 4);
  const last = poems[0];
  const contRows = [
    last ? row({ icon: 'poems', title: poemName(last), sub: `Poem, edited ${fmtDate(last.updatedAt)}`, onclick: () => api.openPoem(last.id) }) : null,
    drafts.length ? row({ icon: 'posts', title: `${drafts.length} draft${drafts.length === 1 ? '' : 's'}`, sub: 'Waiting in Studio', onclick: () => go('studio') }) : null,
  ].filter(Boolean);

  const tile = (label) => { const v = h('b', {}, '–'); return { v, el: h('button', { class: 'm-stat', type: 'button', onclick: () => go('performance') }, h('span', { class: 'muted small' }, label), v) }; };
  const tViews = tile('Views'); const tPosts = tile('Posts'); const tLives = tile('Lives'); const tAcc = tile('Accounts');
  loadAccounts().then((a) => { if (a) tAcc.v.textContent = String(a.total); });
  loadStats().then((d) => {
    const s = summarize(d);
    tViews.v.textContent = String(s.totalViews); tPosts.v.textContent = String(s.postCount); tLives.v.textContent = String(s.liveCount);
  }, () => { /* the tiles keep their dash */ });

  const urls = [];
  const thumb = (r) => {
    if (r.thumbBlob && r.thumbBlob.size) { const u = URL.createObjectURL(r.thumbBlob); urls.push(u); return h('img', { class: 'm-thumb', src: u, alt: '', loading: 'lazy' }); }
    return h('div', { class: 'm-thumb m-thumb-empty' });
  };
  const recent = posts.length
    ? h('div', { class: 'm-posts' }, posts.map((r) => h('button', { class: 'm-post', type: 'button', onclick: () => nav.open(r.id) }, thumb(r), h('span', { class: 'm-pt' }, r.title || 'Untitled'))))
    : h('p', { class: 'muted small' }, 'Published posts show up here.');

  // Capture an idea (new in the redesign): the typed text becomes a new poem, saved the same way the editor saves one.
  const idea = h('textarea', { rows: 3, placeholder: 'Jot a line, a stanza, a title…', 'aria-label': 'Capture an idea' });
  const keep = h('button', { class: 'btn primary small', type: 'button' }, 'Save as poem');
  keep.onclick = async () => { keep.disabled = true; try { if (await api.captureIdea(idea.value)) idea.value = ''; else toast('Write something first.'); } finally { keep.disabled = false; } };
  const capture = h('div', { class: 'm-capture card' }, h('b', {}, 'Capture an idea'), idea, h('div', { class: 'row' }, h('span', { class: 'muted small grow' }, 'Saved on this device first.'), keep));

  const el = h('section', { class: 'view m-home' },
    h('div', { class: 'toolbar' }, h('h2', {}, 'Home')),
    capture,
    h('p', { class: 'm-lb muted small' }, 'Quick starts'), quick,
    contRows.length ? group('Continue', ...contRows) : null,
    h('p', { class: 'm-lb muted small' }, 'Stats'), h('div', { class: 'm-stats' }, tViews.el, tPosts.el, tLives.el, tAcc.el),
    h('p', { class: 'm-lb muted small' }, 'Recent posts'), recent,
    fab);
  el._dispose = () => urls.forEach((u) => URL.revokeObjectURL(u));
  return el;
}

/* ---------- More ---------- */
export function moreView({ go }) {
  return h('section', { class: 'view m-more' },
    h('div', { class: 'toolbar' }, h('h2', {}, 'More')),
    group('Make',
      row({ icon: 'bake', title: 'Bake', sub: 'Record a poem over its music', onclick: () => go('bake') }),
      row({ icon: 'live', title: 'Live', sub: 'Lives and their recaps', onclick: () => go('live') })),
    group('Insight', row({ icon: 'performance', title: 'Performance', sub: 'Views, accounts and lives', onclick: () => go('performance') })),
    group('App', row({ icon: 'site', title: 'Site', sub: 'Open the public pages', onclick: () => go('site') }),
      row({ icon: 'settings', title: 'Settings', sub: 'Sync, tags and suggestions', onclick: () => go('settings') })));
}

/* ---------- Tags: the list ---------- */
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
export function tagsListView({ openTag }) {
  const box = h('div', { class: 'm-tags' });
  const list = h('div', { class: 'm-taglist' }, h('p', { class: 'muted small' }, 'Loading…'));
  const search = h('input', { type: 'search', placeholder: 'Search tags', 'aria-label': 'Search tags' });
  let cat = null;
  let openType = null;     // the type left open (the first one at start)
  const matches = (tag, q) => !q || tag.name.toLowerCase().includes(q) || (tag.aliases || []).some((a) => a.alias.toLowerCase().includes(q));

  const paintList = () => {
    if (!cat) return;
    const q = search.value.trim().toLowerCase();
    if (openType === null && cat.types.length) openType = cat.types[0].id;
    const sections = cat.types.map((type) => {
      const tags = [...type.tags].sort(byName);
      const shown = tags.filter((t) => matches(t, q));
      if (q && !shown.length) return null;
      const input = h('input', { type: 'text', maxlength: 40, placeholder: `New ${type.name.toLowerCase()} tag`, 'aria-label': `New ${type.name} tag` });
      const add = h('button', { class: 'btn small', type: 'button' }, 'Add');
      const go = async () => {
        add.disabled = true;
        try { await addTag(type.id, input.value); input.value = ''; openType = type.id; cat = await loadCatalog(); paintList(); }
        catch (e) { toast(e.message || String(e)); add.disabled = false; }
      };
      add.onclick = go;
      input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
      const d = h('details', { class: 'm-type', open: !!q || openType === type.id },
        h('summary', {}, h('span', {}, type.name), h('small', { class: 'muted' }, String(tags.length))),
        h('div', { class: 'm-list' }, shown.map((t) => {
          const n = (t.aliases || []).length;
          if (t.system) return h('div', { class: 'm-row static' }, h('span', { class: 'm-tx' }, h('b', {}, t.name), h('small', { class: 'muted' }, 'Set by the Lyrics switch')));
          return row({ title: t.name, sub: n ? `${n} other word${n === 1 ? '' : 's'}` : null, onclick: () => openTag(t.id) });
        })),
        q ? null : h('div', { class: 'tg-add' }, input, add));
      d.addEventListener('toggle', () => { if (d.open) openType = type.id; else if (openType === type.id) openType = ''; });
      return d;
    }).filter(Boolean);
    list.replaceChildren(...(sections.length ? sections : [h('p', { class: 'muted small' }, q ? 'No tag matches.' : 'No tag types yet.')]));
  };
  search.oninput = paintList;
  box.append(search, list);
  loadCatalog().then((c) => {
    if (c.error && !c.types.length) { list.replaceChildren(h('p', { class: 'muted small' }, c.error)); return; }
    cat = c; paintList();
  }, (e) => list.replaceChildren(h('p', { class: 'error small' }, 'Tags could not load: ' + (e?.message || e))));
  return box;
}

/* ---------- Tags: one tag ---------- */
export function tagDetailView({ tagId, back }) {
  const box = h('div', { class: 'm-tagd' }, h('p', { class: 'muted small' }, 'Loading…'));
  let editing = false;
  const paint = async () => {
    let cat;
    try { cat = await loadCatalog(); } catch (e) { box.replaceChildren(h('p', { class: 'error small' }, 'Tags could not load: ' + (e?.message || e))); return; }
    let tag = null;
    for (const t of cat.types) { const x = t.tags.find((y) => y.id === tagId); if (x) tag = x; }
    if (!tag) { back(); return; }                                   // deleted: back to the list
    const used = tag.system ? [] : await tagUsage(tagId).catch(() => []);

    const nameRow = h('div', { class: 'm-field' });
    if (editing) {
      const input = h('input', { type: 'text', value: tag.name, maxlength: 40, 'aria-label': 'Tag name' });
      const save = h('button', { class: 'btn small primary', type: 'button' }, 'Save');
      const go = async () => {
        if (input.value.trim() === tag.name) { editing = false; return paint(); }
        save.disabled = true;
        try { await renameTag(tag.id, input.value); toast('Renamed.'); editing = false; await paint(); }
        catch (e) { toast(e.message || String(e)); save.disabled = false; }
      };
      save.onclick = go;
      input.onkeydown = (e) => { if (e.key === 'Enter') go(); if (e.key === 'Escape') { editing = false; paint(); } };
      nameRow.append(input, save, h('button', { class: 'btn small', type: 'button', onclick: () => { editing = false; paint(); } }, 'Cancel'));
      setTimeout(() => { input.focus(); input.select(); }, 0);
    } else {
      nameRow.append(h('span', { class: 'grow' }, tag.name), tag.system ? null : h('button', { class: 'btn small', type: 'button', onclick: () => { editing = true; paint(); } }, 'Rename'));
    }

    const usedBox = tag.system ? h('p', { class: 'muted small' }, 'This tag is set by the Lyrics switch on each item.')
      : used.length ? h('ul', { class: 'm-used' }, used.map((u) => h('li', {}, u.title || 'Untitled')))
      : h('p', { class: 'muted small' }, 'No item uses this tag.');

    const del = h('button', { class: 'btn danger m-del', type: 'button' }, 'Delete tag');
    del.onclick = async () => {
      del.disabled = true;
      try {
        const u = await tagUsage(tag.id);
        if (!u.length) { await deleteTag(tag.id); toast(`Deleted “${tag.name}”.`); back(); return; }   // not used: it just goes
        openDeleteModal(tag, u, cat, paint);                                                              // used: the same window as before
      } catch (e) { toast(e.message || String(e)); }
      del.disabled = false;
    };

    box.replaceChildren(h('div', { class: 'm-tagbody' },
      h('p', { class: 'm-lb muted small' }, 'Name'), nameRow,
      tag.system ? null : [h('p', { class: 'm-lb muted small' }, 'Other words people type'), h('ul', { class: 'tg-list' }, wordsEditor(tag, cat, paint))],
      h('p', { class: 'm-lb muted small' }, tag.system ? 'Used by' : `Used by ${used.length} item${used.length === 1 ? '' : 's'}`), usedBox,
      tag.system ? null : del));
  };
  paint();
  return box;
}
