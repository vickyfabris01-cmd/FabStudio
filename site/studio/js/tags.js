// Tags in the Studio: the catalogue (types and tags), the tags of each item, and what happens when a tag is deleted.
// The catalogue and the item tags live in Supabase (migration 014), so changing them needs internet. The catalogue is
// kept on this device so the pickers still open offline. Each item keeps its chosen tag ids in `tagIds` on the local
// item row (never sent anywhere as a column); pushTags() copies them to item_tags when online, before every publish.
import { sb } from '../../shared/supabase.js';
import { db } from './db.js';

const CATALOG = 'tags:catalog';
// A request that never answers (weak mobile signal) must not leave a screen waiting for ever.
const within = (promise, ms = 8000) => Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('The connection is too slow. Try again.')), ms))]);

/* ---------- the catalogue ---------- */
// { types: [{ id, name, tags: [{ id, name, system }] }], error }  (error is set when the database update is not run yet)
export async function loadCatalog() {
  if (navigator.onLine) {
    try {
      const [types, tags, aliases] = await within(Promise.all([
        sb.from('tag_types').select('id,name,sort').order('sort'),
        sb.from('tags').select('id,type_id,name,system_key').order('name'),
        sb.from('tag_aliases').select('id,tag_id,alias').order('alias'),      // before migration 016 this just comes back empty
      ]));
      if (types.error) throw types.error;
      if (tags.error) throw tags.error;
      const al = aliases.error ? [] : aliases.data;
      const cat = {
        types: types.data.map((t) => ({
          id: t.id, name: t.name,
          tags: tags.data.filter((x) => x.type_id === t.id).map((x) => ({
            id: x.id, name: x.name, system: !!x.system_key,
            aliases: al.filter((a) => a.tag_id === x.id).map((a) => ({ id: a.id, alias: a.alias })),
          })),
        })),
      };
      await db.meta.put({ key: CATALOG, value: cat });
      return cat;
    } catch (e) {
      const cached = (await db.meta.get(CATALOG))?.value;
      if (cached) return cached;
      const missing = /relation .* does not exist|schema cache|tag_types/i.test(String(e?.message || e));
      return { types: [], error: missing ? 'Tags are not set up yet. Run migration 014 in Supabase, then come back.' : (e?.message || 'Could not load the tags.') };
    }
  }
  return (await db.meta.get(CATALOG))?.value || { types: [], error: 'Tags need internet the first time.' };
}

const clean = (name) => String(name || '').replace(/\s+/g, ' ').trim();
const fail = (r) => { if (r.error) throw new Error(/duplicate key|unique/i.test(r.error.message) ? 'That tag already exists in this type.' : r.error.message); return r.data; };

export async function addTag(typeId, name) {
  const n = clean(name);
  if (!n) throw new Error('Type a name for the tag.');
  if (n.length > 40) throw new Error('Use 40 characters or fewer.');
  return fail(await sb.from('tags').insert({ type_id: typeId, name: n }).select('id,name').single());
}
export async function renameTag(id, name) {
  const n = clean(name);
  if (!n) throw new Error('Type a name for the tag.');
  if (n.length > 40) throw new Error('Use 40 characters or fewer.');
  fail(await sb.from('tags').update({ name: n }).eq('id', id));
}

/* ---------- aliases: other words for a tag ("evening" for Night). The search understands them. ---------- */
export async function addAlias(tagId, alias, cat = null) {
  const a = clean(alias).toLowerCase();
  if (!a) throw new Error('Type the word.');
  if (a.length > 40) throw new Error('Use 40 characters or fewer.');
  if (cat && cat.types.some((t) => t.tags.some((x) => x.name.toLowerCase() === a))) throw new Error('That word is already the name of a tag.');
  const r = await sb.from('tag_aliases').insert({ tag_id: tagId, alias: a });
  if (r.error) throw new Error(/duplicate key|unique/i.test(r.error.message) ? 'Another tag already uses that word.' : /relation .* does not exist|schema cache/i.test(r.error.message) ? 'Run migration 016 in Supabase first.' : r.error.message);
}
export async function removeAlias(id) {
  fail(await sb.from('tag_aliases').delete().eq('id', id));
}

/* ---------- where a tag is used ---------- */
// [{ id, title, others }]  others = how many other (not locked) tags the item has; 0 means this is its only tag.
export async function tagUsage(tagId) {
  const used = fail(await sb.from('item_tags').select('item_id').eq('tag_id', tagId));
  const ids = used.map((r) => r.item_id);
  if (!ids.length) return [];
  const [all, titles] = await Promise.all([
    sb.from('item_tags').select('item_id,tag_id,tags(system_key)').in('item_id', ids),
    sb.from('published_items').select('id,title').in('id', ids),
  ]);
  const count = new Map();
  for (const r of fail(all)) if (!r.tags?.system_key) count.set(r.item_id, (count.get(r.item_id) || 0) + 1);
  const name = new Map(fail(titles).map((r) => [r.id, r.title]));
  return ids.map((id) => ({ id, title: name.get(id) || 'Untitled', others: Math.max(0, (count.get(id) || 0) - 1) }));
}

// Takes the tag off one item. With `replaceWith` the replacement is added first, so the item is never left without a tag.
export async function detachTag(itemId, tagId, replaceWith = null) {
  if (replaceWith) fail(await sb.from('item_tags').upsert({ item_id: itemId, tag_id: replaceWith }, { onConflict: 'item_id,tag_id' }));
  fail(await sb.from('item_tags').delete().eq('item_id', itemId).eq('tag_id', tagId));
  await db.items.update(itemId, { tagIds: undefined, tagsDirty: 0 }).catch(() => {});   // re-read from the server next time
}
export async function deleteTag(tagId) {
  fail(await sb.from('tags').delete().eq('id', tagId));
}

/* ---------- the tags of one item ---------- */
// The ids of the item's own tags (the locked Lyrics tag is not in the list), or null when they cannot be known yet.
export async function itemTagIds(id) {
  const row = await db.items.get(id);
  if (row?.tagsDirty && row.tagIds) return row.tagIds;     // a change that has not reached the server yet wins
  if (navigator.onLine) {
    try {
      const { data, error } = await within(sb.from('item_tags').select('tag_id,tags(system_key)').eq('item_id', id));
      if (error) throw error;
      const ids = data.filter((r) => !r.tags?.system_key).map((r) => r.tag_id);
      if (row) await db.items.update(id, { tagIds: ids });
      return ids;
    } catch { /* use what this device has */ }
  }
  return row?.tagIds || null;
}

export async function setItemTags(id, ids) {
  await db.items.update(id, { tagIds: [...new Set(ids)], tagsDirty: 1 });
  try { await pushTags(id); } catch { /* it is tried again before publishing and the next time the page opens */ }
}

// Copies the item's chosen tags to the server. Returns true when they are there (or nothing was waiting).
export async function pushTags(id) {
  const row = await db.items.get(id);
  if (!row || !row.tagsDirty) return true;
  if (!navigator.onLine) return false;
  const { data: remote } = await sb.from('published_items').select('id').eq('id', id).maybeSingle();
  if (!remote) return false;                               // the draft has not synced yet
  const want = new Set(row.tagIds || []);
  const { data, error } = await sb.from('item_tags').select('tag_id,tags(system_key)').eq('item_id', id);
  if (error) throw error;
  const have = data.filter((r) => !r.tags?.system_key).map((r) => r.tag_id);
  const drop = have.filter((t) => !want.has(t));
  const add = [...want].filter((t) => !have.includes(t));
  if (drop.length) fail(await sb.from('item_tags').delete().eq('item_id', id).in('tag_id', drop));
  if (add.length) fail(await sb.from('item_tags').insert(add.map((tag_id) => ({ item_id: id, tag_id }))));
  await db.items.update(id, { tagsDirty: 0 });
  return true;
}
