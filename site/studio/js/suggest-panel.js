// Settings > Suggestions: the four numbers that tune the engine, a button to rebuild the groups, and what the engine can
// tell you: groups (size and favourite tags only, never who), how often each place's suggestions are tapped, and how far
// people get in each item. Everything here is an aggregate; no viewer is ever shown.
import { sb } from '../../shared/supabase.js';
import { h, toast } from './ui.js';
import { addAlias, loadCatalog } from './tags.js';

const FIELDS = [
  ['window', 'Plays that shape a viewer\u2019s taste', 3, 30, 1, 'The latest plays counted for each viewer. Fewer reacts faster.'],
  ['fade', 'How much an older play counts', 0.5, 0.95, 0.05, 'Each older play counts this share of the one after it. Lower forgets faster.'],
  ['groups', 'Number of taste groups', 1, 8, 1, 'About 3 to 5 suits 50 to 150 viewers.'],
  ['refresh_minutes', 'Rebuild the groups every (minutes)', 15, 1440, 15, 'Which groups a viewer is near is always worked out fresh; this is how often the groups themselves are rebuilt.'],
];
const SURFACES = { feed: 'Home feed', related: 'More from Fabris', end: 'End card', search: 'Search' };

export function suggestPanel({ compact = false } = {}) {
  const box = h('div', { class: 'panel' }, h('h3', {}, 'Suggestions'), h('p', { class: 'muted small' }, 'Loading\u2026'));
  async function paint() {
    try {
      const [set, ov] = await Promise.all([
        sb.from('suggest_settings').select('key,value'),
        sb.rpc('suggest_overview'),
      ]);
      if (set.error || ov.error) throw (set.error || ov.error);
      const val = Object.fromEntries((set.data || []).map((r) => [r.key, r.value]));
      const inputs = FIELDS.map(([key, label, min, max, step, help]) => {
        const input = h('input', { type: 'number', min, max, step, value: val[key] ?? '', inputmode: 'decimal', 'aria-label': label });
        return { key, input, row: h('div', { class: 'stack' }, h('label', { class: 'small' }, label), input, h('p', { class: 'muted small' }, help)) };
      });
      const save = h('button', { class: 'btn small primary', type: 'button' }, 'Save');
      save.onclick = async () => {
        save.disabled = true;
        try {
          const rows = inputs.map(({ key, input }) => ({ key, value: Number(input.value) })).filter((r) => Number.isFinite(r.value));
          const { error } = await sb.from('suggest_settings').upsert(rows, { onConflict: 'key' });
          if (error) throw error;
          toast('Saved.');
        } catch (e) { toast(e.message || String(e)); }
        save.disabled = false;
      };
      const rebuild = h('button', { class: 'btn small', type: 'button' }, 'Rebuild groups now');
      rebuild.onclick = async () => {
        rebuild.disabled = true;
        try { const { error } = await sb.rpc('rebuild_groups_now'); if (error) throw error; toast('Groups rebuilt.'); await paint(); }
        catch (e) { toast(e.message || String(e)); rebuild.disabled = false; }
      };

      const o = ov.data || {};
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
      // Items suggested least on the end card and in More from Fabris (migration 018). Hidden before that migration.
      const cv = await sb.rpc('suggest_coverage');
      const cover = cv.error ? [] : sec('Suggested least (last 30 days)', `${(cv.data || []).length} items`,
        (cv.data || []).length
          ? h('ul', { class: 'list' }, cv.data.map((r) => h('li', {}, `${r.title || 'Untitled'}: shown ${r.shown}, tapped ${r.tapped}`)))
          : h('p', { class: 'muted small' }, 'No published items yet.'));
      const groups = (o.groups || []).length
        ? h('ul', { class: 'list' }, o.groups.map((g) => h('li', {}, `Group ${g.id}: ${g.size} viewer${g.size === 1 ? '' : 's'}${g.tags?.length ? ' \u00b7 ' + g.tags.join(', ') : ''}`)))
        : h('p', { class: 'muted small' }, 'No groups yet. They appear once viewers have played a few items.');
      const surfaces = (o.surfaces || []).length
        ? h('ul', { class: 'list' }, o.surfaces.map((s) => h('li', {}, `${SURFACES[s.surface] || s.surface}: shown ${s.shown}, tapped ${s.tapped}${s.shown ? ` (${Math.round((s.tapped / s.shown) * 100)}%)` : ''}`)))
        : h('p', { class: 'muted small' }, 'Nothing shown yet.');
      const items = (o.items || []).length
        ? h('ul', { class: 'list' }, o.items.map((i) => h('li', {}, `${i.title || 'Untitled'}: ${i.plays} play${i.plays === 1 ? '' : 's'}, ${i.viewers} viewer${i.viewers === 1 ? '' : 's'}${i.avg_completion != null ? `, ${Math.round(i.avg_completion * 100)}% of it heard on average` : ''}`)))
        : h('p', { class: 'muted small' }, 'No plays yet.');

      box.replaceChildren(h('h3', {}, 'Suggestions'),
        h('p', { class: 'muted small' }, 'Tune how the engine reads viewers. These are aggregates: you never see who a group or a number belongs to.'),
        ...inputs.map((x) => x.row), h('div', { class: 'row' }, save, rebuild),
        ...sec('Taste groups', `${(o.groups || []).length}`, o.built_at ? h('p', { class: 'muted small' }, `Last built ${new Date(o.built_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`) : null, groups),
        ...sec('Where suggestions are tapped', `${(o.surfaces || []).length} places`, surfaces),
        ...sec('How items are played', `${(o.items || []).length} items`, items), ...cover,
        ...searchSection);
    } catch (e) {
      const missing = /suggest_overview|suggest_settings|schema cache|does not exist/i.test(String(e?.message || e));
      box.replaceChildren(h('h3', {}, 'Suggestions'), h('p', { class: 'muted small' }, missing ? 'Not set up yet. Run migration 015 in Supabase, then come back.' : 'Could not load: ' + (e?.message || e)));
    }
  }
  if (navigator.onLine) paint(); else box.replaceChildren(h('h3', {}, 'Suggestions'), h('p', { class: 'muted small' }, 'Needs internet.'));
  return box;
}
