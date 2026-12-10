// Two screens for tags.
//   tagsSettingsPanel()  Settings > Tags: add, rename and delete tags, grouped by type.
//   itemTagsPanel()      the item page: tick tags in every group, then Save tags once (you can only pick, never type a new one here).
// Deleting a tag that is in use lists the items that rely on it. Each row has an x to take the tag off that item; an item
// whose only tag this is asks for a replacement tag instead, so no item is ever left without a tag.
import { h, toast, openModal } from './ui.js';
import { loadCatalog, addTag, renameTag, deleteTag, tagUsage, detachTag, itemTagIds, setItemTags, addAlias, removeAlias } from './tags.js';

const CSS = `
.tg-type{margin:.9rem 0 0}
.tg-type h4{margin:0 0 .35rem}
.tg-list{list-style:none;margin:0;padding:0;display:grid;gap:.3rem}
.tg-row{display:flex;align-items:center;gap:.5rem;min-height:2.2rem}
.tg-row .grow{min-width:0;overflow-wrap:anywhere}
.tg-lock{font-size:.78rem;color:var(--muted)}
.tg-add{display:flex;gap:.5rem;margin-top:.45rem}
.tg-add input{flex:1;min-width:0}
.tg-chips{display:flex;flex-wrap:wrap;gap:.4rem;margin:.2rem 0 .6rem}
.tg-chip{display:inline-flex;align-items:center;gap:.3rem;padding:.2rem .35rem .2rem .65rem;border:1px solid var(--line);border-radius:999px;font-size:.88rem;background:var(--surface)}
/* a tag ticked but not saved yet */
.tg-chip.new{border-style:dashed;border-color:var(--accent)}
.tg-save{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;padding:.5rem .6rem;margin:0 0 .6rem;border:1px solid var(--accent);border-radius:12px;background:var(--surface);position:sticky;top:.5rem;z-index:1}
.tg-chip.locked{padding-right:.65rem;color:var(--muted)}
.tg-chip button{border:0;background:none;color:inherit;font-size:1.05rem;line-height:1;cursor:pointer;padding:.1rem .3rem;border-radius:50%}
.tg-picks{display:grid;gap:.45rem}
.tg-picks select{width:100%}
.tg-use{max-height:46dvh;overflow:auto}
.tg-use .tg-row{flex-wrap:wrap}
.tg-sub{list-style:none;margin:0 0 .4rem 1rem;padding:.4rem .6rem;border-left:2px solid var(--line)}
.tg-sub .tg-chips{margin:0 0 .4rem}
`;
const style = document.createElement('style');
style.textContent = CSS;
document.head.append(style);

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/* ---------- Settings > Tags ---------- */
export function tagsSettingsPanel() {
  const box = h('div', { class: 'panel' }, h('h3', {}, 'Tags'), h('p', { class: 'muted' }, 'Loading…'));
  const paint = async () => {
   try {
    const cat = await loadCatalog();
    if (cat.error && !cat.types.length) { box.replaceChildren(h('h3', {}, 'Tags'), h('p', { class: 'muted small' }, cat.error)); return; }
    const sections = cat.types.map((type) => {
      const input = h('input', { type: 'text', maxlength: 40, placeholder: `New ${type.name.toLowerCase()} tag`, 'aria-label': `New ${type.name} tag` });
      const add = h('button', { class: 'btn small', type: 'button' }, 'Add');
      const go = async () => {
        add.disabled = true;
        try { await addTag(type.id, input.value); input.value = ''; await paint(); }
        catch (e) { toast(e.message || String(e)); add.disabled = false; }
      };
      add.onclick = go;
      input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
      const rows = [...type.tags].sort(byName).flatMap((tag) => [tagRow(tag, cat, paint)].flat());
      return h('div', { class: 'tg-type' }, h('h4', {}, type.name),
        rows.length ? h('ul', { class: 'tg-list' }, rows) : h('p', { class: 'muted small' }, 'No tags yet.'),
        h('div', { class: 'tg-add' }, input, add));
    });
    box.replaceChildren(h('h3', {}, 'Tags'),
      h('p', { class: 'muted small' }, 'Every item needs at least one tag before it is published or updated. You choose tags from these lists on the item page. Renaming a tag changes it on every item.'),
      ...sections);
   } catch (e) {
    // Tags can never stop Settings from opening: whatever goes wrong shows here, inside this panel only.
    box.replaceChildren(h('h3', {}, 'Tags'), h('p', { class: 'error small' }, 'Tags could not load: ' + (e?.message || e)));
   }
  };
  paint();
  return box;
}

let openWords = null;   // the tag whose words are being edited (stays open while the list repaints)

// The other words for a tag, as chips with an x, and a box to add one. The search understands them.
export function wordsEditor(tag, cat, repaint) {
  const chips = (tag.aliases || []).map((a) => h('span', { class: 'tg-chip' }, a.alias,
    h('button', { type: 'button', 'aria-label': `Remove ${a.alias}`, onclick: async () => {
      try { await removeAlias(a.id); await repaint(); } catch (e) { toast(e.message || String(e)); }
    } }, '\u00d7')));
  const input = h('input', { type: 'text', maxlength: 40, placeholder: `Another word for ${tag.name}`, 'aria-label': `Another word for ${tag.name}` });
  const add = h('button', { class: 'btn small', type: 'button' }, 'Add');
  const go = async () => {
    add.disabled = true;
    try { await addAlias(tag.id, input.value, cat); await repaint(); }
    catch (e) { toast(e.message || String(e)); add.disabled = false; }
  };
  add.onclick = go;
  input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  return h('li', { class: 'tg-sub' },
    chips.length ? h('div', { class: 'tg-chips' }, chips) : h('p', { class: 'muted small' }, 'No other words yet. Add words people might type for this tag, such as evening for Night.'),
    h('div', { class: 'tg-add' }, input, add));
}

function tagRow(tag, cat, repaint) {
  if (tag.system) return h('li', { class: 'tg-row' }, h('span', { class: 'grow' }, tag.name), h('span', { class: 'tg-lock' }, 'set by the Lyrics switch'));
  const name = h('span', { class: 'grow' }, tag.name);
  const row = h('li', { class: 'tg-row' }, name);
  const rename = h('button', { class: 'btn small', type: 'button' }, 'Rename');
  const del = h('button', { class: 'btn small danger', type: 'button' }, 'Delete');
  rename.onclick = () => {
    const input = h('input', { type: 'text', value: tag.name, maxlength: 40, 'aria-label': 'Tag name' });
    const save = h('button', { class: 'btn small primary', type: 'button' }, 'Save');
    const cancel = h('button', { class: 'btn small', type: 'button', onclick: () => repaint() }, 'Cancel');
    const go = async () => {
      if (input.value.trim() === tag.name) return repaint();
      save.disabled = true;
      try { await renameTag(tag.id, input.value); toast('Renamed.'); await repaint(); }
      catch (e) { toast(e.message || String(e)); save.disabled = false; }
    };
    save.onclick = go;
    input.onkeydown = (e) => { if (e.key === 'Enter') go(); if (e.key === 'Escape') repaint(); };
    row.replaceChildren(input, save, cancel);
    input.focus();
    input.select();
  };
  del.onclick = async () => {
    del.disabled = true;
    try {
      const used = await tagUsage(tag.id);
      if (!used.length) { await deleteTag(tag.id); toast(`Deleted “${tag.name}”.`); await repaint(); return; }   // not used: it just goes
      openDeleteModal(tag, used, cat, repaint);
    } catch (e) { toast(e.message || String(e)); }
    del.disabled = false;
  };
  const n = (tag.aliases || []).length;
  const words = h('button', { class: 'btn small', type: 'button', 'aria-expanded': String(openWords === tag.id) }, n ? `Words (${n})` : 'Words');
  words.onclick = () => { openWords = openWords === tag.id ? null : tag.id; repaint(); };
  row.append(words, rename, del);
  if (openWords === tag.id) return [row, wordsEditor(tag, cat, repaint)];
  return row;
}

export function openDeleteModal(tag, used, cat, repaint) {
  const left = new Set(used.map((u) => u.id));
  const del = h('button', { class: 'btn danger', type: 'button', disabled: true }, 'Delete tag');
  const cancel = h('button', { class: 'btn', type: 'button' }, 'Close');
  const note = h('p', { class: 'muted small' });
  const list = h('ul', { class: 'tg-list tg-use' });
  const { close } = openModal(h('h3', {}, `Delete “${tag.name}”?`),
    h('p', { class: 'muted small' }, 'These items use this tag. Take it off each one first. An item whose only tag this is needs another tag in its place.'),
    list, note, h('div', { class: 'row', style: 'justify-content:flex-end' }, cancel, del));
  const refreshState = () => {
    del.disabled = left.size > 0;
    note.textContent = left.size ? `${left.size} item${left.size === 1 ? '' : 's'} left.` : 'No item uses this tag any more.';
  };
  const others = cat.types.flatMap((t) => t.tags.filter((x) => !x.system && x.id !== tag.id).map((x) => ({ ...x, type: t.name })));
  for (const u of used) {
    const row = h('li', { class: 'tg-row' }, h('span', { class: 'grow' }, u.title));
    const done = () => { left.delete(u.id); row.remove(); refreshState(); };
    if (u.others > 0) {
      row.append(h('button', {
        class: 'btn small', type: 'button', 'aria-label': `Remove the tag from ${u.title}`, onclick: async (e) => {
          e.currentTarget.disabled = true;
          try { await detachTag(u.id, tag.id); done(); } catch (err) { toast(err.message || String(err)); e.currentTarget.disabled = false; }
        },
      }, '×'));
    } else {
      const pick = h('select', { 'aria-label': `Replacement tag for ${u.title}` }, h('option', { value: '' }, 'Replace with…'),
        others.map((o) => h('option', { value: o.id }, `${o.type}: ${o.name}`)));
      const go = h('button', { class: 'btn small primary', type: 'button', disabled: true }, 'Replace');
      pick.onchange = () => { go.disabled = !pick.value; };
      go.onclick = async () => {
        go.disabled = true;
        try { await detachTag(u.id, tag.id, pick.value); done(); } catch (err) { toast(err.message || String(err)); go.disabled = false; }
      };
      row.append(pick, go);
    }
    list.append(row);
  }
  refreshState();
  cancel.onclick = () => { close(); repaint(); };
  del.onclick = async () => {
    del.disabled = true;
    try { await deleteTag(tag.id); toast(`Deleted “${tag.name}”.`); close(); repaint(); }
    catch (e) { toast(e.message || String(e)); del.disabled = false; }
  };
}

/* ---------- the item page ---------- */
// getItem(): the current item row (for the locked Lyrics chip). onChange(ids): called once the saved tags are known,
// and after every Save. wide: laptop layout (every group open, the groups side by side in columns); on a phone the
// groups fold and the list scrolls inside its own box.
// Ticking does not save: tick as many tags as you like in any group, then press Save tags once.
// box.flush() saves ticks that are still waiting (Publish calls it first, so nothing ticked is lost).
// Ticks that are not saved survive the page being redrawn (after a file change, say); they go with Save, Cancel or discard().
const drafts = new Map();   // item id -> ticked tag ids not saved yet

export function itemTagsPanel({ id, getItem, onChange, wide = false }) {
  const box = h('div', { class: 'panel tg-panel' + (wide ? ' wide' : '') }, h('h3', {}, 'Tags'), h('p', { class: 'muted small' }, 'Loading…'));
  let cat = null;
  let ids = null;          // what is saved
  let draft = null;        // what is ticked now
  let saving = false;
  const openGroups = new Set();   // phone: groups you opened stay open while the panel redraws
  let scrollTop = 0;              // phone: the list keeps its place while the panel redraws
  const find = (tagId) => { for (const t of cat.types) { const x = t.tags.find((y) => y.id === tagId); if (x) return { ...x, type: t.name }; } return null; };
  const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  const pending = () => ids != null && draft != null && !same(ids, draft);
  const setDraft = (next) => { draft = next; if (pending()) drafts.set(id, [...draft]); else drafts.delete(id); paint(); };

  const save = async () => {
    if (!pending() || saving) return true;
    saving = true;
    paint();
    try {
      const next = [...draft];
      await setItemTags(id, next);
      ids = next;
      drafts.delete(id);
      toast('Tags saved.');
      onChange?.(ids);
      return true;
    } catch (e) { toast(e.message || String(e)); return false; }
    finally { saving = false; paint(); }
  };

  function paint() {
    if (!cat || cat.error && !cat.types.length) { box.replaceChildren(h('h3', {}, 'Tags'), h('p', { class: 'muted small' }, cat?.error || 'Tags are not available.')); return; }
    if (ids == null) { box.replaceChildren(h('h3', {}, 'Tags'), h('p', { class: 'muted small' }, 'Tags load when you are online.')); return; }
    if (draft == null) draft = [...ids];

    // the chips show what is ticked; an x unticks (it is saved with the rest)
    const chips = draft.map(find).filter(Boolean).map((t) => h('span', { class: 'tg-chip' + (ids.includes(t.id) ? '' : ' new') }, t.name,
      h('button', { type: 'button', 'aria-label': `Remove ${t.name}`, disabled: saving, onclick: () => setDraft(draft.filter((x) => x !== t.id)) }, '×')));
    if (getItem?.()?.lyricsAvailable) chips.push(h('span', { class: 'tg-chip locked', title: 'Set by the Lyrics available switch' }, 'Lyrics'));

    // One group per tag type, every tag a checkbox. Ticking only changes the list above; nothing is saved yet.
    const groups = cat.types.map((type) => {
      const all = type.tags.filter((t) => !t.system).sort(byName);
      const n = all.filter((t) => draft.includes(t.id)).length;
      const boxes = all.map((t) => {
        const cb = h('input', { type: 'checkbox', checked: draft.includes(t.id), disabled: saving, 'aria-label': t.name });
        cb.onchange = () => setDraft(cb.checked ? [...new Set([...draft, t.id])] : draft.filter((x) => x !== t.id));
        return h('label', { class: 'tg-opt' }, cb, h('span', {}, t.name));
      });
      const head = [type.name, n ? h('span', { class: 'tg-n' }, String(n)) : null];
      const body = all.length ? h('div', { class: 'tg-opts' }, boxes) : h('p', { class: 'muted small' }, `No ${type.name.toLowerCase()} tags yet.`);
      if (wide) return h('div', { class: 'tg-group open' }, h('div', { class: 'tg-head' }, head), body);   // laptop: always open
      const open = openGroups.has(type.id) || (!openGroups.size && (n > 0 || cat.types.length === 1));
      const d = h('details', { class: 'tg-group', open }, h('summary', {}, head), body);
      if (open) openGroups.add(type.id);
      d.ontoggle = () => { if (d.open) openGroups.add(type.id); else openGroups.delete(type.id); };
      return d;
    });
    const picks = h('div', { class: 'tg-picks' }, groups);
    if (!wide) { picks.onscroll = () => { scrollTop = picks.scrollTop; }; requestAnimationFrame(() => { picks.scrollTop = scrollTop; }); }

    const changed = pending();
    const bar = changed ? h('div', { class: 'tg-save' },
      h('span', { class: 'grow small' }, saving ? 'Saving…' : `${draft.length} ticked, not saved yet.`),
      h('button', { class: 'btn small', type: 'button', disabled: saving, onclick: () => setDraft([...ids]) }, 'Cancel'),
      h('button', { class: 'btn small primary', type: 'button', disabled: saving || !draft.length, onclick: save }, 'Save tags')) : null;

    // (replaceChildren would print an empty slot as the word "null", so those are dropped first)
    box.replaceChildren(...[h('h3', {}, 'Tags'),
      chips.length ? h('div', { class: 'tg-chips' }, chips) : h('p', { class: 'error small' }, 'No tags yet. An item needs at least one before it can be published or updated.'),
      bar,
      picks,
      changed && !draft.length ? h('p', { class: 'error small' }, 'Keep at least one tag ticked.') : null,
      h('p', { class: 'muted small' }, 'Tick as many as fit, in any group, then Save tags. New tags and renaming are in Settings.')].filter(Boolean));
  }
  (async () => {
    [cat, ids] = await Promise.all([loadCatalog(), itemTagIds(id)]);
    if (ids != null && drafts.has(id)) draft = drafts.get(id).filter((x) => cat.types.some((t) => t.tags.some((y) => y.id === x)));
    paint();
    if (ids != null) onChange?.(ids);
  })();
  box.repaint = paint;
  box.flush = save;                                     // true when everything ticked is saved
  box.hasPending = pending;
  box.discard = () => { drafts.delete(id); if (ids) draft = [...ids]; };
  box.savedCount = () => (ids == null ? null : ids.length);
  return box;
}
