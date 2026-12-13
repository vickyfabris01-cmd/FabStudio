// Files waiting to go up: what each one is, how far it got, why it failed, and the "Uploads" list.
// What is still to upload is read from the rows themselves (their "pending" flags), so it survives closing the app.
import { db } from './db.js';
import { h, fmtSize } from './ui.js';

// The files of each table, in the order they upload. sync.js uses the same list.
export const SLOTS = {
  tunes: [{ blob: 'blob', key: 'r2Key', pending: 'blobPending', what: 'tune' }],
  captures: [{ blob: 'blob', key: 'r2Key', pending: 'blobPending', what: 'voice recording' }],
  bakes: [{ blob: 'blob', key: 'r2Key', pending: 'blobPending', what: 'baked audio' }],
  items: [
    { blob: 'blob', key: 'mediaKey', pending: 'mediaPending', what: 'main' },
    { blob: 'thumbBlob', key: 'thumbKey', pending: 'thumbPending', what: 'thumbnail' },
    { blob: 'altBlob', key: 'altKey', pending: 'altPending', what: 'alt' },      // the second version (video of audio, audio of video)
    { blob: 'bgBlob', key: 'bgKey', pending: 'bgPending', what: 'screen background' },
  ],
};

const live = new Map();   // key -> { loaded, total } while it is going up
const done = new Map();   // key -> { name, size } uploaded since the app opened
const listeners = new Set();
let retryNow = () => {};
export const setRetry = (fn) => { retryNow = fn; };
export function onTransfers(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function changed() { for (const fn of [...listeners]) { try { fn(); } catch (e) { console.warn(e); } } }

export function progress(key, loaded, total) { live.set(key, { loaded, total }); changed(); }
export function stopped(key) { if (live.delete(key)) changed(); }
export async function finished(key, name, size) {
  live.delete(key);
  done.set(key, { name, size });
  await db.meta.delete('xfer:' + key);
  changed();
}

/* ---------- failures (kept on the device, so the reason is still there after a restart) ---------- */
export const failureOf = async (key) => (await db.meta.get('xfer:' + key)) || null;
export const clearFailure = (key) => db.meta.delete('xfer:' + key);
export async function recordFailure(key, message, permanent) {
  const tries = ((await failureOf(key))?.tries || 0) + 1;
  const wait = [5, 15, 30, 60, 120, 300][Math.min(tries, 6) - 1];
  await db.meta.put({ key: 'xfer:' + key, error: message, tries, permanent: !!permanent, nextAt: Date.now() + wait * 1000 });
  live.delete(key);
  changed();
}

// How far the uploads that are running now have got, as one percentage, or null when nothing is going up.
export function overall() {
  let loaded = 0;
  let total = 0;
  for (const x of live.values()) { loaded += x.loaded; total += x.total; }
  return total ? Math.min(99, Math.round((loaded / total) * 100)) : null;
}

export async function nameOf(table, row, slot) {
  if (table === 'items') {
    const what = slot.what === 'main' ? (row.kind === 'video' ? 'video' : 'audio')
      : slot.what === 'alt' ? (row.kind === 'video' ? 'audio' : 'video') : slot.what;
    return `${row.title || 'Untitled'}: ${what}`;
  }
  if (table === 'tunes') return `${row.title || 'Tune'}: ${slot.what}`;
  const poem = row.poemId ? await db.poems.get(row.poemId) : null;
  return `${poem?.title || 'Poem'}: ${slot.what}`;
}

// Every file still to go up (and those that just did). match(table, row) narrows it to one poem or item.
export async function listTransfers(match = null) {
  const out = [];
  for (const [table, slots] of Object.entries(SLOTS)) {
    const rows = await db[table].toArray();
    for (const row of rows) {
      if (row.deletedAt || row.deleting || (match && !match(table, row))) continue;
      for (const s of slots) {
        const key = row[s.key];
        if (!key) continue;
        if (row[s.pending] && row[s.blob]) {
          const l = live.get(key);
          const f = await failureOf(key);
          const state = l ? 'uploading' : !navigator.onLine ? 'waiting' : f ? 'failed' : 'queued';
          out.push({ key, table, id: row.id, name: await nameOf(table, row, s), size: row[s.blob].size, pct: l ? Math.round((l.loaded / l.total) * 100) : 0, state, error: f?.error || '' });
        } else if (done.has(key)) out.push({ key, table, id: row.id, ...done.get(key), pct: 100, state: 'done', error: '' });
      }
    }
  }
  return out;
}

const WORDS = { waiting: 'Waiting for internet', queued: 'Waiting its turn', done: 'Uploaded ✓' };

// A list that keeps itself up to date and hides when there is nothing to show.
export function uploadsPanel({ match = null, heading = 'Uploads' } = {}) {
  const body = h('div', {});
  const box = h('div', { class: 'panel uploads', hidden: true }, h('h3', {}, heading), body);
  let timer = null;
  let attached = false;
  let drawing = false;
  let again = false;
  const draw = async () => {
    if (drawing) { again = true; return; }
    drawing = true;
    try {
      const list = await listTransfers(match);
      box.hidden = !list.length;
      body.replaceChildren(...list.map((t) => h('div', { class: 'up-row' },
        h('div', { class: 'row' }, h('span', { class: 'grow up-name' }, t.name), h('span', { class: 'sub' }, fmtSize(t.size))),
        h('progress', { max: 100, value: t.pct }),
        h('div', { class: 'row' },
          h('span', { class: 'sub grow' + (t.state === 'failed' ? ' error' : '') },
            t.state === 'uploading' ? `Uploading ${t.pct}%` : t.state === 'failed' ? `Failed: ${t.error}` : WORDS[t.state]),
          t.state === 'failed' ? h('button', { class: 'btn small', type: 'button', onclick: async () => { await clearFailure(t.key); changed(); retryNow(); } }, 'Retry') : null))));
    } finally {
      drawing = false;
      if (again) { again = false; schedule(); }
    }
  };
  const schedule = () => { if (!timer) timer = setTimeout(() => { timer = null; draw(); }, 400); };
  const off = onTransfers(() => {
    if (box.isConnected) attached = true;
    else if (attached) return off();   // the screen was left
    schedule();
  });
  draw();
  return box;
}
