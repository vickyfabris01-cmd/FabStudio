// Settings > Favourites: what viewers like most, in points (view 0.5, like 1, comment 1.5; migration 019), then what people
// searched for. Everything here is a total across all members; no viewer is ever shown.
import { sb } from '../../shared/supabase.js';
import { h, toast } from './ui.js';
import { addAlias, loadCatalog } from './tags.js';

const KINDS = { audio: 'Audio', video: 'Video', live: 'Live' };
const SOURCES = { view: 'Views', like: 'Likes', comment: 'Comments', replay: 'Finished more than once', search: 'Opened from search' };
const count = (n, word) => `${n} ${word}${Number(n) === 1 ? '' : 's'}`;
const pts = (n) => count(Math.round(Number(n || 0) * 10) / 10, 'point');   // points are tenths; this hides float noise like 0.30000001

export function suggestPanel({ compact = false } = {}) {
  const box = h('div', { class: 'panel' }, h('h3', {}, 'Favourites'), h('p', { class: 'muted small' }, 'Loading\u2026'));
  async function paint() {
    try {
      const ov = await sb.rpc('favourites_overview');
      if (ov.error) throw ov.error;
      const o = ov.data || {};
      const list = (rows, line) => rows && rows.length
        ? h('ul', { class: 'list' }, rows.map((r) => h('li', {}, line(r))))
        : h('p', { class: 'muted small' }, 'No points yet.');

      // What people searched (migration 016). No identities exist in it. Missing before that migration: the section just hides.
      const sr = await sb.rpc('search_overview');
      const so = sr.error ? null : sr.data || {};
      const cat = so ? await loadCatalog() : null;
      const termList = (rows, empty) => rows && rows.length
        ? h('ul', { class: 'list' }, rows.map((r) => h('li', {}, `\u201c${r.term}\u201d \u00b7 ${r.n} time${r.n === 1 ? '' : 's'}`)))
        : h('p', { class: 'muted small' }, empty);
      const suggest = so && so.suggestions && so.suggestions.length
        ? h('ul', { class: 'list' }, so.suggestions.map((sg) => h('li', { class: 'stack' },
            h('span', {}, `\u201c${sg.term}\u201d \u00b7 ${sg.n} time${sg.n === 1 ? '' : 's'}, then they opened items tagged:`),
            h('div', { class: 'row' }, (sg.tags || []).map((t) => h('button', { class: 'btn small', type: 'button', onclick: async (e) => {
              e.currentTarget.disabled = true;
              try { await addAlias(t.id, sg.term, cat); toast(`\u201c${sg.term}\u201d now means ${t.name}.`); await paint(); }
              catch (err) { toast(err.message || String(err)); e.currentTarget.disabled = false; }
            } }, `Add as ${t.name}`)))))
          )
        : h('p', { class: 'muted small' }, 'No suggestions yet. They appear when people search words nobody has named and then open an item.');
      // On a phone (compact) each report is a closed section with a short summary, so the screen stays short.
      const sec = (title, summary, ...nodes) => compact
        ? [h('details', { class: 'acc' }, h('summary', {}, h('span', {}, title), summary ? h('small', { class: 'muted' }, summary) : null), ...nodes)]
        : [h('h4', {}, title), ...nodes];
      const searchSection = so ? [
        ...sec('Searched, nothing found', `${(so.none || []).length}`, termList(so.none, 'None yet.')),
        ...sec('Searched, only part found', `${(so.partial || []).length}`, termList(so.partial, 'None yet.')),
        ...sec('Suggested words (aliases)', `${(so.suggestions || []).length}`, suggest),
      ] : [];

      box.replaceChildren(h('h3', {}, 'Favourites'),
        h('p', { class: 'muted small' }, 'Points: 0.1 each for a view, a like, a comment, finishing it more than once, and opening it from a search, each once per viewer and item (at most 0.5). These are totals across all members: you never see who gave them.'),
        ...sec('Most favourite items', `${(o.items || []).length} items`,
          list(o.items, (i) => `${i.title || 'Untitled'}: ${pts(i.points)}, ${count(i.viewers, 'viewer')}, ${count(i.likes, 'like')}`)),
        ...sec('Top tags by points', `${(o.tags || []).length} tags`, list(o.tags, (t) => `${t.name}: ${pts(t.points)}`)),
        ...(o.sources ? sec('Points by source', `${o.sources.length} sources`,
          list(o.sources, (x) => `${SOURCES[x.source] || x.source}: ${count(x.count, 'time')}, ${pts(x.points)}`)) : []),
        ...sec('Points by item kind', `${(o.kinds || []).length} kinds`, list(o.kinds, (k) => `${KINDS[k.kind] || k.kind}: ${pts(k.points)}`)),
        ...searchSection);
    } catch (e) {
      const missing = /favourites_overview|schema cache|does not exist/i.test(String(e?.message || e));
      box.replaceChildren(h('h3', {}, 'Favourites'), h('p', { class: 'muted small' }, missing ? 'Not set up yet. Run migrations 019 and 020 in Supabase, then come back.' : 'Could not load: ' + (e?.message || e)));
    }
  }
  if (navigator.onLine) paint(); else box.replaceChildren(h('h3', {}, 'Favourites'), h('p', { class: 'muted small' }, 'Needs internet.'));
  return box;
}
