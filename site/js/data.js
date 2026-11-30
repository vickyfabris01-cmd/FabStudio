// Everything the public pages read or write. Viewers only ever reach published items.
import { CONFIG } from '../shared/config.js';
import { sbp } from '../shared/supabase-public.js';

export const mediaUrl = (key) => (key ? `${CONFIG.API_BASE}/public/${key}` : '');

async function must(q) {
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

// A post has a file of its own, or it plays from YouTube (youtube_id, migration 012). Before that migration the
// second kind does not exist, so each list falls back to the old filter.
const HAS_MEDIA = 'public_media_key.not.is.null,youtube_id.not.is.null';
async function withYouTube(build) {
  try { return await must(build((q) => q.or(HAS_MEDIA))); }
  catch { return await must(build((q) => q.not('public_media_key', 'is', null))); }
}
export const listItems = () => withYouTube((media) => media(sbp.from('items_public').select('*')).order('published_at', { ascending: false }).limit(120));

// The pictures for the home page hero (slot 1 to 7). Empty when none were uploaded or migration 008 is not run yet.
export const listHero = async () => { try { return await must(sbp.from('hero_images').select('slot,key,updated_at').order('slot')); } catch { return []; } };
export const getItem = (id) => must(sbp.from('items_public').select('*').eq('id', id).maybeSingle());
// The latest poems other than this one, for "More from Fabris".
export const listMore = (excludeId) =>
  withYouTube((media) => media(sbp.from('items_public').select('id,title,public_thumb_key').neq('id', excludeId)).order('published_at', { ascending: false }).limit(4));
export const listComments = (id) =>
  must(sbp.from('comments').select('id,user_id,nickname,body,created_at').eq('item_id', id).order('created_at', { ascending: false }).limit(100));

// A person can give both Like and Love, so this returns a list of types.
export const myReactions = async (id, userId) =>
  (await must(sbp.from('reactions').select('type').eq('item_id', id).eq('user_id', userId))).map((r) => r.type);
export const setReaction = (id, userId, type) =>
  must(sbp.from('reactions').upsert({ item_id: id, user_id: userId, type }, { onConflict: 'item_id,user_id,type' }));
export const clearReaction = (id, userId, type) =>
  must(sbp.from('reactions').delete().eq('item_id', id).eq('user_id', userId).eq('type', type));
export const postComment = (id, userId, nickname, body) =>
  must(sbp.from('comments').insert({ item_id: id, user_id: userId, nickname, body }));
export const deleteComment = (commentId) => must(sbp.from('comments').delete().eq('id', commentId));

// One view per account per poem. The database ignores repeats; the local note only saves a call.
export async function recordView(id, userId) {
  const key = `fp.viewed.${userId}.${id}`;
  if (localStorage.getItem(key)) return;
  try {
    await must(sbp.rpc('record_view', { p_item: id }));
    localStorage.setItem(key, '1');
  } catch { /* counting is best effort */ }
}

// Turns a database error into something a person can read.
export function friendly(e) {
  const m = String(e?.message || e || '');
  if (/row-level security|violates/i.test(m)) return 'This is not available right now. You may have been blocked, or this item has closed reactions or comments.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'No connection. Please try again.';
  return m || 'Something went wrong.';
}

// Live sessions (the safe view; chat, requests and the room itself come from the live room).
export const getLive = (id) => must(sbp.from('live_public').select('*').eq('id', id).maybeSingle());
// The next or current live, for the banner on the home page.
export const nextLive = () => must(sbp.from('live_public').select('id,title,state,starts_at').in('state', ['live', 'scheduled']).order('state', { ascending: true }).order('starts_at', { ascending: true, nullsFirst: false }).limit(1)).then((r) => r[0] || null);

// ---- playback facts and history (migration 014). Every call looks only at the signed-in viewer's own rows.
// get_progress: where this viewer got to in this item, or null.
export async function getProgress(id) {
  try { const r = await must(sbp.rpc('get_progress', { p_item: id })); return Array.isArray(r) ? r[0] || null : r || null; } catch { return null; }
}
// save_progress: best effort, never throws. On leaving the page the request is sent with keepalive so it still goes out.
export function saveProgress(params, { keepalive = false, token = '' } = {}) {
  try {
    if (keepalive && token) {
      fetch(`${CONFIG.SUPABASE_URL}/rest/v1/rpc/save_progress`, {
        method: 'POST', keepalive: true,
        headers: { apikey: CONFIG.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      }).catch(() => {});
      return;
    }
    sbp.rpc('save_progress', params).then(() => {}, () => {});
  } catch { /* progress is best effort */ }
}
export const recordOutbound = (id) => { try { sbp.rpc('record_outbound', { p_item: id }).then(() => {}, () => {}); } catch { /* best effort */ } };
export const myHistory = (limit = 50) => must(sbp.rpc('my_history', { p_limit: limit }));
export const hideHistory = (id) => must(sbp.rpc('hide_history', { p_item: id }));
export const myReactionsList = (limit = 50) => must(sbp.rpc('my_reactions', { p_limit: limit }));

// ---- suggestions (migration 015). The ranking happens in the database; these only ask for it. A visitor with no
// account gets New and most liked. Every call fails quietly (null), so a page without the migration still works.
async function rpcRows(name, params) { try { const r = await must(sbp.rpc(name, params)); return Array.isArray(r) ? r : []; } catch { return null; } }
export const feedRanked = (limit = 60) => rpcRows('suggest_feed', { p_limit: limit });
export const relatedRanked = (id, limit = 6) => rpcRows('suggest_related', { p_item: id, p_limit: limit });
export const continueRows = (limit = 10) => rpcRows('continue_items', { p_limit: limit });
export const itemsByIds = async (ids) => {
  if (!ids.length) return [];
  try { return await must(sbp.from('items_public').select('id,title,public_thumb_key,duration,kind,thumb_kind').in('id', ids)); } catch { return []; }
};
export function logImpressions(surface, ids, ranks) {
  try { sbp.rpc('log_impressions', { p_surface: surface, p_items: ids, p_ranks: ranks }).then(() => {}, () => {}); } catch { /* best effort */ }
}
export function logTap(surface, id) {
  try { sbp.rpc('log_tap', { p_surface: surface, p_item: id }).then(() => {}, () => {}); } catch { /* best effort */ }
}

// ---- smart search (migration 016)
// The tags, their types, the aliases and which item has which tag, for the search that runs in the browser. Tags that cannot
// be read (before the migrations) simply give an empty catalogue: search then works on titles and descriptions only.
async function pageAll(build) {
  const out = [];
  for (let from = 0; from < 20000; from += 1000) {
    const rows = await must(build().range(from, from + 999));
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}
export async function searchCatalog() {
  try {
    const [types, tags, aliases, itemTags] = await Promise.all([
      must(sbp.from('tag_types').select('id,name')),
      must(sbp.from('tags').select('id,name,type_id,system_key')),
      must(sbp.from('tag_aliases').select('tag_id,alias')).catch(() => []),
      pageAll(() => sbp.from('item_tags').select('item_id,tag_id')),
    ]);
    const typeName = new Map(types.map((t) => [t.id, t.name]));
    return { tags: tags.map((t) => ({ id: t.id, name: t.name, type: typeName.get(t.type_id) || '' })), aliases, itemTags };
  } catch { return { tags: [], aliases: [], itemTags: [] }; }
}
export const mySearches = async (limit = 8) => { try { return await must(sbp.rpc('my_searches', { p_limit: limit })); } catch { return []; } };
export const saveSearch = (q) => { try { sbp.rpc('save_search', { p_query: q }).then(() => {}, () => {}); } catch { /* best effort */ } };
export const deleteSearch = (q) => must(sbp.rpc('delete_search', { p_query: q }));
export const clearSearches = () => must(sbp.rpc('clear_searches'));
export const logSearch = (q, bucket, item = null) => { try { sbp.rpc('log_search', { p_query: q, p_bucket: bucket, p_item: item }).then(() => {}, () => {}); } catch { /* best effort */ } };

// Profile page: the viewer's own likes and comments (newest first), and their own photo.
export const myLikes = (limit = 20) => must(sbp.rpc('my_likes', { p_limit: limit }));
export const myComments = (limit = 20) => must(sbp.rpc('my_comments', { p_limit: limit }));
