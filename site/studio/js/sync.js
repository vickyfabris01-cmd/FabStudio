// Sync engine. Local data is the truth; the cloud is a replica. Two lanes, so writing never waits for a big file:
//  1. Rows: poems and details are saved to Supabase first (small and quick), so no file is ever untracked.
//  2. Files: uploaded to R2 one at a time, with progress, and retried by themselves after a failure.
// Pull: fetch rows changed on the server since last time (last write wins; a clashing poem keeps both copies).
import { CONFIG } from '../../shared/config.js';
import { sb } from '../../shared/supabase.js';
import { db, uid, now, newer } from './db.js';
import { getToken } from './auth.js';
import { uploadBlob, deleteMedia, fetchMedia, copyMedia, cancelUploads, uploadEvents } from './api.js';
import { SLOTS, progress, stopped, finished, recordFailure, failureOf, setRetry, listTransfers, nameOf, changed as transfersChanged } from './transfers.js';
import { pushTags } from './tags.js';

const T = {
  poems:    { remote: 'poems',           fields: ['id','title','stanzas','tuneId','tuneVolume','createdAt','updatedAt','deletedAt'] },
  tunes:    { remote: 'tunes',           fields: ['id','title','mime','duration','r2Key','rightsNote','createdAt','updatedAt','deletedAt'] },
  captures: { remote: 'idea_captures',   fields: ['id','poemId','mime','duration','r2Key','createdAt','updatedAt','deletedAt'] },
  bakes:    { remote: 'bakes',           fields: ['id','poemId','captureId','tuneId','tuneVolume','mime','duration','r2Key','createdAt','updatedAt','deletedAt'] },
  // The optional columns are sent only when they have a value, so every item keeps working even before a later
  // migration has been run.
  items:    { remote: 'published_items', fields: ['id','kind','poemId','title','description','mime','duration','mediaKey','thumbKey','publicMediaKey','publicThumbKey','status','publishedAt','commentsEnabled','reactionsEnabled','createdAt','updatedAt'], optional: ['thumbKind', 'allowDownload', 'altKey', 'publicAltKey', 'altMime', 'scene', 'bgKey', 'publicBgKey', 'lyrics', 'showLyrics', 'youtubeId', 'lyricsAvailable', 'isReel'] },
};
// Files that belong to each row: which field holds the file, its R2 key, and its "still to upload" flag (transfers.js).
const BLOBS = { poems: [], ...SLOTS };
const ORDER = ['poems', 'tunes', 'captures', 'bakes', 'items'];
const snake = (k) => k.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
// `optional` columns come from later migrations: they are sent only when they have a value. The ones in `CLEARABLE`
// are also sent as null when the Studio set them to null on purpose (a removed second version, removed lyrics),
// and a null that comes back from the server clears them here too.
const CLEARABLE = ['altKey', 'publicAltKey', 'altMime', 'scene', 'bgKey', 'publicBgKey', 'lyrics', 'youtubeId'];
const toRemote = (row, fields, optional = []) => ({
  ...Object.fromEntries(fields.map((f) => [snake(f), row[f] ?? null])),
  ...Object.fromEntries(optional.filter((f) => row[f] != null || (row[f] === null && CLEARABLE.includes(f))).map((f) => [snake(f), row[f]])),
});
const fromRemote = (r, fields, optional = []) => ({
  ...Object.fromEntries(fields.map((f) => [f, r[snake(f)] ?? null])),
  ...Object.fromEntries(optional.filter((f) => r[snake(f)] != null || (snake(f) in r && CLEARABLE.includes(f))).map((f) => [f, r[snake(f)] ?? null])),
});
// Columns added by later migrations (source_live_id, thumb_kind). If one is not there yet, the row is sent without them.
const NEW_COLUMN = /source_live_id|thumb_kind|allow_download|alt_key|public_alt_key|alt_mime|scene|bg_key|public_bg_key|lyrics|show_lyrics|album_title|album_pos|youtube_id|lyrics_available|is_reel/;

// While an Update (or a first publish) waits, what the public page reads stays as it is: the server changes it when the
// new files are in place (POST /publish).
const HELD = ['status', 'publishedAt', 'publicMediaKey', 'publicThumbKey', 'publicAltKey', 'publicBgKey', 'kind', 'mime', 'duration', 'altMime', 'scene', 'youtubeId', 'thumbKind'];
const isHeld = (r) => !!r.remote && (!!r.publishRequested || (r.status === 'published' && !!r.needsRepublish));
const heldFields = (r) => [...HELD, ...(r.baseline?.slots?.includes('altBlob') ? ['lyricsAvailable'] : [])];

let running = null;      // the sync in progress (rows and pull)
let rowsChain = Promise.resolve();
let filesRun = null;     // the file lane
let retryTimer = null;
let timer = null;
const inflight = new Map();   // file key -> upload in progress

let state = { state: 'idle', pending: 0, error: null, last: null };

// Adds "where it failed" and a plain hint to an error, so Settings shows something useful.
function hostOf(url) {
  try { return new URL(url).host; } catch { return String(url || '(not set)'); }
}
function tag(e, where) {
  if (e && e.tagged) return e;
  const raw = String(e?.message || e?.error_description || e || 'unknown error');
  const bits = [where, raw];
  if (e?.status) bits.push('HTTP ' + e.status);
  if (e?.code) bits.push('code ' + e.code);
  if (e?.details) bits.push(String(e.details));
  if (e?.hint) bits.push('hint: ' + e.hint);
  if (/failed to fetch|networkerror|load failed/i.test(raw)) {
    bits.push(`no answer from the server (CORS block, wrong address or no network). Page ${location.origin}, Worker ${hostOf(CONFIG.API_BASE)}, Supabase ${hostOf(CONFIG.SUPABASE_URL)}`);
  }
  console.error('[sync]', where, e);
  const err = new Error(bits.join(' | '));
  err.status = e?.status;
  err.tagged = true;
  return err;
}

function emit(patch) {
  state = { ...state, ...patch };
  window.dispatchEvent(new CustomEvent('sync-state', { detail: state }));
}
export const getSyncState = () => state;

const within = (promise, ms = 20000) => Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new TypeError('Failed to fetch (no answer)')), ms))]);
const offlineError = (e) => /failed to fetch|networkerror|load failed/i.test(String(e?.message || e));

export async function pendingCount() {
  let n = 0;
  for (const t of ORDER) n += await db[t].where('dirty').equals(1).count();
  return n + (await listTransfers()).filter((t) => t.state !== 'done').length;
}

/* ---------- lane 1: rows ---------- */
// The same poem changed here and on another device: the other text is kept as a copy before this one is saved over it.
async function keepOtherPoem(local) {
  const { data: r, error } = await within(sb.from('poems').select('*').eq('id', local.id).maybeSingle());
  if (error) throw error;
  if (!r || r.deleted_at || local.deletedAt) return;
  const moved = local.serverAt ? r.server_updated_at !== local.serverAt : newer(r.updated_at, local.updatedAt);
  const text = (title, stanzas) => JSON.stringify([title || '', stanzas || []]);
  if (!moved || text(r.title, r.stanzas) === text(local.title, local.stanzas)) return;
  await db.poems.put({
    id: uid(), title: `${r.title || 'Untitled'} (other device)`, stanzas: r.stanzas || [], tuneId: r.tune_id || null, tuneVolume: r.tune_volume ?? 0.5,
    createdAt: now(), updatedAt: now(), dirty: 1,
  });
}

async function saveRow(name, row) {
  const cfg = T[name];
  if (name === 'items' && isHeld(row)) {
    const skip = heldFields(row);
    const fields = cfg.fields.filter((f) => !skip.includes(f));
    const optional = cfg.optional.filter((f) => !skip.includes(f));
    const { data, error } = await within(sb.from(cfg.remote).update(toRemote(row, fields, optional)).eq('id', row.id).select('id'));
    if (error) throw error;
    if (data?.length) return null;   // otherwise it is not on the server yet: saved whole below
  }
  const send = (optional) => {
    const q = sb.from(cfg.remote).upsert(toRemote(row, cfg.fields, optional), { onConflict: 'id' });
    return within(name === 'poems' ? q.select('server_updated_at') : q);
  };
  let { data, error } = await send(cfg.optional);
  // Before migration 008 there is no thumb_kind column: send the row without the newer columns instead of failing.
  if (error && cfg.optional && NEW_COLUMN.test(error.message || '')) ({ data, error } = await send([]));
  if (error) throw error;
  return data?.[0]?.server_updated_at || null;
}

async function pushRow(name, r) {
  const table = db[name];
  const files = BLOBS[name];
  if (name === 'poems') await keepOtherPoem(r);
  let fresh = await table.get(r.id);
  if (!fresh || fresh.deleting) return;
  const serverAt = await saveRow(name, fresh);
  if (fresh.deletedAt && files.some((f) => fresh[f.key])) {
    await cancelUploads(files.map((f) => fresh[f.key]));
    for (const f of files) if (fresh[f.key]) await within(deleteMedia(fresh[f.key]), 65000);
    await table.where('id').equals(r.id).modify((x) => {
      for (const f of files) { x[f.key] = null; x[f.pending] = 0; delete x[f.blob]; }
    });
    fresh = await table.get(r.id);
    await saveRow(name, fresh);
  }
  // Clear the flag only if the row was not edited while we were saving.
  await table.where('id').equals(r.id).and((x) => x.updatedAt === fresh.updatedAt)
    .modify(name === 'items' ? { dirty: 0, remote: 1 } : { dirty: 0 });
  if (serverAt) await table.update(r.id, { serverAt });
}

// An item deleted on another device stays deleted: its local copy goes, together with anything still uploading.
async function forgetItem(row) {
  await cancelUploads(BLOBS.items.map((f) => row[f.key]));
  await db.items.delete(row.id);
}

async function doPushRows() {
  const errors = [];
  for (const name of ORDER) {
    const rows = await db[name].where('dirty').equals(1).toArray();
    for (const r of rows) {
      if (r.deleting) continue;   // waiting to be deleted (ops.js)
      try {
        await pushRow(name, r);
      } catch (e) {
        if (/item_deleted/.test(e?.message || '')) { await forgetItem(r); continue; }
        errors.push(tag(e, `push ${name} ${String(r.id).slice(0, 8)}`));
        if (offlineError(e)) throw errors[0];   // no point trying the rest just now
      }
    }
  }
  // ticked tags that have not reached the server yet
  for (const r of await db.items.filter((x) => x.tagsDirty === 1 && !x.deleting).toArray()) {
    try { await within(pushTags(r.id)); } catch (e) { errors.push(tag(e, 'save tags')); }
  }
  if (errors.length) {
    if (errors.length > 1) errors[0].message += ` (+${errors.length - 1} more)`;
    throw errors[0];
  }
}
export const rowsIdle = () => rowsChain;
export function pushRows() {
  const run = rowsChain.then(doPushRows);
  rowsChain = run.catch(() => {});
  return run;
}

/* ---------- lane 2: files ---------- */
uploadEvents.addEventListener('progress', (e) => progress(e.detail.key, e.detail.loaded, e.detail.total));

const stillSame = (row, f, key, blob) => row && row[f.key] === key && row[f.blob]?.size === blob.size && row[f.blob]?.type === blob.type;

async function sendFile(name, id, f) {
  const row = await db[name].get(id);
  if (!row || row.deletedAt || row.deleting || !row[f.pending] || !row[f.blob]) return;
  if (row.dirty && !row.remote && name === 'items') return;   // its details are saved online first
  const key = row[f.key];
  const blob = row[f.blob];
  let copied = false;
  // A bake and the Studio draft made from it are the same sound: send it once, then copy it on the server.
  if (name === 'items' && f.blob === 'blob' && row.bakeId) {
    const bake = await db.bakes.get(row.bakeId);
    if (bake && !bake.deletedAt && bake.blob?.size === blob.size) {
      if (bake.blobPending) await uploadFile('bakes', bake.id, BLOBS.bakes[0]);
      try { await copyMedia(bake.r2Key, key, blob.size); copied = true; } catch (e) { if (!e.status) throw e; /* send it instead */ }
    }
  }
  if (!copied) await uploadBlob(key, blob);
  await db.transaction('rw', db[name], async () => {
    if (stillSame(await db[name].get(id), f, key, blob)) await db[name].update(id, { [f.pending]: 0 });
  });
  await finished(key, await nameOf(name, row, f), blob.size);
}

// One upload of one file. A second call for the same file waits for the first one.
export function uploadFile(name, id, f) {
  const k = `${name}:${id}:${f.blob}`;
  let p = inflight.get(k);
  if (!p) {
    p = (async () => {
      const key = (await db[name].get(id))?.[f.key];
      try { await sendFile(name, id, f); }
      catch (e) {
        if (e.cancelled) return;
        const permanent = e.status === 400 || e.status === 413;
        const why = e.status === 413 ? 'The file is too large for the server.' : offlineError(e) ? 'Connection lost. It will try again.' : (e.message || String(e));
        if (navigator.onLine) await recordFailure(key, why, permanent);
        throw tag(e, `upload ${key}`);
      } finally { stopped(key); }
    })().finally(() => inflight.delete(k));
    inflight.set(k, p);
  }
  return p;
}

async function nextFile(skip) {
  for (const [name, slots] of Object.entries(BLOBS)) {
    if (!slots.length) continue;
    const rows = await db[name].filter((r) => !r.deletedAt && !r.deleting && slots.some((f) => r[f.pending] && r[f.blob])).toArray();
    for (const row of rows) {
      if (name === 'items' && row.dirty && !row.remote) continue;
      for (const f of slots) {
        if (!row[f.pending] || !row[f.blob] || skip.has(row[f.key])) continue;
        const fail = await failureOf(row[f.key]);
        if (fail && (fail.permanent || fail.nextAt > Date.now())) continue;
        return { name, id: row.id, f, key: row[f.key] };
      }
    }
  }
  return null;
}

// Wakes the file lane when the next failed file is due again.
async function planRetry() {
  clearTimeout(retryTimer);
  const due = (await db.meta.where('key').startsWith('xfer:').toArray()).filter((x) => !x.permanent).map((x) => x.nextAt);
  if (due.length) retryTimer = setTimeout(() => pushFiles(), Math.max(1000, Math.min(...due) - Date.now()));
}

export function pushFiles() {
  if (filesRun) return filesRun;
  filesRun = (async () => {
    const tried = new Set();
    let failure = null;
    while (navigator.onLine && (await getToken())) {
      const next = await nextFile(tried);
      if (!next) break;
      tried.add(next.key);
      emit({ state: 'uploading' });
      try { await uploadFile(next.name, next.id, next.f); }
      catch (e) { failure = failure || e; if (offlineError(e)) break; }
    }
    const pending = await pendingCount();
    if (failure) emit({ state: 'error', error: String(failure.message || failure), pending });
    else if (state.state === 'uploading') emit({ state: 'idle', error: null, pending, last: now() });
    await planRetry();
    transfersChanged();
  })().finally(() => { filesRun = null; });
  return filesRun;
}
setRetry(() => pushFiles());

async function pullTable(name) {
  const cfg = T[name];
  const table = db[name];
  const files = BLOBS[name];
  const metaKey = 'pull:' + name;
  let step = 'read changes';
  try {
    let since = (await db.meta.get(metaKey))?.value || '1970-01-01T00:00:00Z';
    for (;;) {
      step = 'read changes';
      const { data, error } = await within(sb.from(cfg.remote).select('*').gt('server_updated_at', since)
        .order('server_updated_at', { ascending: true }).limit(500));
      if (error) throw error;
      if (!data.length) break;
      step = 'save locally';
      for (const rr of data) {
        const row = fromRemote(rr, cfg.fields, cfg.optional);
        const local = await table.get(row.id);
        if (!local || (!local.dirty && !local.deleting && newer(row.updatedAt, local.updatedAt))) {
          const merged = { ...(local || {}), ...row, dirty: 0 };
          if (name === 'poems') merged.serverAt = rr.server_updated_at;
          if (local && name === 'items' && isHeld(local)) for (const f of heldFields(local)) merged[f] = local[f];
          if (name === 'items') merged.remote = 1;
          if (!local) for (const f of files) merged[f.pending] = 0;
          if (!local && name === 'captures') merged.status = 'done';
          if (merged.deletedAt) for (const f of files) { delete merged[f.blob]; merged[f.pending] = 0; }
          await table.put(merged);
        }
      }
      since = data[data.length - 1].server_updated_at;
      await db.meta.put({ key: metaKey, value: since });
      if (data.length < 500) break;
    }
    if (name === 'items') {
      // Items deleted elsewhere are removed here too (items are hard-deleted, not tombstoned).
      step = 'check deleted items';
      const { data: ids, error } = await sb.from(cfg.remote).select('id');
      if (error) throw error;
      const have = new Set(ids.map((r) => r.id));
      await db.items.filter((x) => x.remote === 1 && !x.dirty && !x.deleting && !have.has(x.id)).delete();
      // Migration 021 keeps a note of every deleted item, so one with unsaved changes here cannot come back.
      const gone = await within(sb.from('deleted_items').select('id'));
      if (!gone.error) for (const g of gone.data || []) { const x = await db.items.get(g.id); if (x && !x.deleting) await forgetItem(x); }
      // the tags of every item, so they can be seen and changed without internet
      const t = await within(sb.from('item_tags').select('item_id,tag_id,tags(system_key)'));
      if (!t.error) {
        const by = new Map();
        for (const r of t.data || []) if (!r.tags?.system_key) by.set(r.item_id, [...(by.get(r.item_id) || []), r.tag_id]);
        await db.items.toCollection().modify((x) => { if (!x.tagsDirty && x.remote) x.tagIds = by.get(x.id) || []; });
      }
    }
  } catch (e) {
    throw tag(e, `pull ${name} (${step})`);
  }
}

// Full sync = save waiting rows, then pull what changed elsewhere; files then upload on their own. Used at start-up,
// from the Sync now button and after signing in. Automatic syncs (syncSoon, the timer, coming back online) only push.
export function syncNow({ pull = true } = {}) {
  if (running) return running;
  running = (async () => {
    try {
      if (!navigator.onLine) return emit({ state: 'offline', pending: await pendingCount() });
      if (!(await getToken())) return emit({ state: 'auth', pending: await pendingCount() });
      emit({ state: 'syncing', error: null });
      let pushError = null;
      let pullError = null;
      try { await pushRows(); } catch (e) { pushError = e; }
      if (pull) {
        for (const n of ORDER) {
          try { await pullTable(n); } catch (e) { pullError = pullError || e; }
        }
      }
      const failure = pushError || pullError;
      if (failure) throw failure;
      emit({ state: 'idle', pending: await pendingCount(), last: now() });
    } catch (e) {
      emit({ state: 'error', error: String(e.message || e.status || e), pending: await pendingCount() });
    }
  })().finally(() => { running = null; pushFiles(); });
  return running;
}

// Saves the rows, and waits for files: those of one item (used before publishing), or all of them.
export async function syncAndWait(itemId = null) {
  while (running) await running;
  if (!navigator.onLine) return emit({ state: 'offline', pending: await pendingCount() });
  if (!(await getToken())) return emit({ state: 'auth', pending: await pendingCount() });
  let failure = null;
  try { await pushRows(); } catch (e) { failure = e; }
  if (!failure) {
    if (itemId) {
      for (const f of BLOBS.items) {
        try { await uploadFile('items', itemId, f); } catch (e) { failure = e; break; }
      }
    } else await pushFiles();
  }
  if (!failure) { try { await pushRows(); } catch (e) { failure = e; } }
  emit(failure ? { state: 'error', error: String(failure.message || failure), pending: await pendingCount() }
    : { state: 'idle', error: null, pending: await pendingCount() });
}

// The automatic sync: runs only when something is waiting to be pushed. With nothing waiting it
// does nothing at all, so the pill stays quiet. Offline is still shown.
export async function syncIfPending() {
  if (running) return;
  const rows = (await Promise.all(ORDER.map((t) => db[t].where('dirty').equals(1).count()))).reduce((a, b) => a + b, 0);
  const tags = await db.items.filter((x) => x.tagsDirty === 1).count();
  const pending = await pendingCount();
  if (!navigator.onLine) return emit({ state: 'offline', pending });
  if (!pending) {
    if (state.state === 'offline') emit({ state: 'idle', pending: 0 });
    return;
  }
  if (!rows && !tags) return pushFiles();
  return syncNow({ pull: false });
}

export function syncSoon(ms = 3000) {
  clearTimeout(timer);
  timer = setTimeout(syncIfPending, ms);
  pendingCount().then((pending) => emit({ pending }));
}

let loopStarted = false;
export function startSyncLoop() {
  if (loopStarted) return;
  loopStarted = true;
  // back online: files that were waiting out a failure are tried at once
  window.addEventListener('online', async () => {
    await db.meta.where('key').startsWith('xfer:').filter((x) => !x.permanent).delete();
    syncSoon(500);
  });
  window.addEventListener('offline', () => syncIfPending());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncSoon(500); });
  // Every minute: look at the local queue only. This retries a failed push and never touches the network when nothing waits.
  setInterval(() => { if (!document.hidden) syncIfPending(); }, 60000);
  syncNow(); // once when the app opens: push anything waiting and pull changes from other devices
}

// Returns the audio file for a row, downloading it from R2 if this device does not have it yet.
export async function getBlob(table, row) {
  if (row.blob) return row.blob;
  if (!row.r2Key || row.deletedAt) return null;
  try {
    const blob = await fetchMedia(row.r2Key);
    await db[table].update(row.id, { blob });
    return blob;
  } catch {
    return null;
  }
}