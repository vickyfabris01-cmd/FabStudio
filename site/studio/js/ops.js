// Unpublish and Delete as queued jobs. The job is written on the item itself (`op`), so it survives closing the app, waits
// for internet, and is retried until the server confirms it. Each step on the server is safe to repeat.
import { sb } from '../../shared/supabase.js';
import { db, now } from './db.js';
import { getToken } from './auth.js';
import { unpublishItem, deleteItemFiles, cancelUploads } from './api.js';
import { cancelPublish, isBusy, onPublishJobs } from './publisher.js';
import { syncSoon, rowsIdle } from './sync.js';

let running = null;
let again = false;
let timer = null;
const changed = () => window.dispatchEvent(new CustomEvent('ops-changed'));
const fileKeys = (row) => [row.mediaKey, row.thumbKey, row.altKey, row.bgKey].filter(Boolean);
const within = (promise, ms = 30000) => Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new TypeError('Failed to fetch')), ms))]);

// What to show on a row or an item page with a job waiting.
export function opText(row) {
  const verb = row.op === 'delete' ? 'delete' : 'unpublish';
  if (!navigator.onLine) return `Waiting for internet to ${verb}`;
  if (row.opError) return `Could not ${verb} yet: ${row.opError}`;
  return row.op === 'delete' ? 'Deleting…' : 'Unpublishing…';
}

export async function queueUnpublish(id) {
  cancelPublish(id);
  await db.items.update(id, { op: 'unpublish', opError: '', opTried: 0, publishRequested: 0, publishError: '' });
  changed();
  return runOps();
}

export async function queueDelete(id) {
  const row = await db.items.get(id);
  if (!row) return;
  cancelPublish(id);
  await db.items.update(id, { op: 'delete', deleting: 1, opError: '', opTried: 0, publishRequested: 0, publishError: '' });
  changed();
  await cancelUploads(fileKeys(row));
  return runOps();
}

// Only before anything was sent to the server; after that the job has to finish.
export async function cancelOp(id) {
  const row = await db.items.get(id);
  if (!row?.op) return false;
  if (row.opTried) return false;
  await db.items.update(id, { op: null, deleting: 0, opError: '' });
  changed();
  syncSoon(500);
  return true;
}

async function dropLocal(row) {
  await db.items.delete(row.id);
  for (const k of fileKeys(row)) { await db.uploads.delete(k); await db.meta.delete('xfer:' + k); }
}

async function doUnpublish(row) {
  const res = await unpublishItem(row.id, { commit: true });
  const off = { public_media_key: null, public_thumb_key: null, public_alt_key: null, public_bg_key: null };
  if (!res.committed) {   // an older Worker removes the files only
    const { error } = await within(sb.from('published_items').update({ status: 'unpublished', ...off, updated_at: now() }).eq('id', row.id));
    if (error) throw error;
  }
  await db.items.update(row.id, {
    status: 'unpublished', publicMediaKey: null, publicThumbKey: null, publicAltKey: null, publicBgKey: null,
    needsRepublish: 0, op: null, opError: '', opTried: 0, updatedAt: now(), dirty: 1,
  });
  syncSoon(500);
}

async function doDelete(row) {
  const res = await deleteItemFiles(row.id, { commit: true });
  if (!res.committed) {
    const { error } = await within(sb.from('published_items').delete().eq('id', row.id));
    if (error) throw error;
  }
  await dropLocal(row);
}

async function pass() {
  await rowsIdle();   // a save that is already on its way finishes first, so it cannot bring the item back
  let failed = false;
  for (const found of await db.items.filter((x) => !!x.op).toArray()) {
    const row = await db.items.get(found.id);
    if (!row?.op) continue;
    // never saved online: there is nothing on the server to remove
    if (row.op === 'delete' && !row.remote) { await dropLocal(row); changed(); continue; }
    if (!navigator.onLine || !(await getToken())) continue;
    if (isBusy(row.id)) { failed = true; continue; }   // the publish job stops at its next step
    await db.items.update(row.id, { opTried: 1 });
    try {
      if (row.op === 'delete') await doDelete(row); else await doUnpublish(row);
    } catch (e) {
      failed = true;
      const message = /failed to fetch|networkerror|load failed/i.test(e.message || '') ? 'connection lost' : (e.message || String(e));
      await db.items.update(row.id, { opError: message });
    }
    changed();
  }
  clearTimeout(timer);
  if (failed) timer = setTimeout(() => runOps(), 20000);
}

export function runOps() {
  if (running) { again = true; return running; }
  running = (async () => { do { again = false; await pass(); } while (again); })()
    .catch((e) => console.warn('[ops]', e))
    .finally(() => { running = null; });
  return running;
}

let started = false;
export function startOps() {
  if (started) return;
  started = true;
  window.addEventListener('online', () => setTimeout(runOps, 800));
  // a job waiting for a publish to stop carries on as soon as it has
  onPublishJobs((j) => { if (j.state === 'done' || j.state === 'error') setTimeout(runOps, 100); });
  setInterval(() => { if (!document.hidden) runOps(); }, 60000);
  runOps();
}
