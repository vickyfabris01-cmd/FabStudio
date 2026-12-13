// Talks to the FabStudio Worker. Large files go up in 8 MB parts and can resume.
import { CONFIG } from '../../shared/config.js';
import { getToken } from './auth.js';
import { db } from './db.js';

const PART = 8 * 1024 * 1024;
const q = encodeURIComponent;

// Other modules listen here to see how far an upload has got. detail = { key, loaded, total }, in bytes.
// The home page hero pictures: a 16:9 JPEG goes to one of 7 slots in the public bucket. Returns the new key.
export async function putHero(slot, blob) {
  const res = await call(`/hero/put?slot=${slot}`, { method: 'PUT', body: blob, headers: { 'Content-Type': 'image/jpeg' } });
  return (await res.json()).key;
}

export const uploadEvents = new EventTarget();
const report = (key, loaded, total) => uploadEvents.dispatchEvent(new CustomEvent('progress', { detail: { key, loaded, total } }));

const STALL_MS = 60000;    // no movement for this long = the connection is stuck: stop, and try again later
const stalled = () => new TypeError('Failed to fetch (the connection stopped moving)');

async function call(path, { method = 'GET', json, body, headers = {}, timeout = STALL_MS } = {}) {
  const token = await getToken();
  if (!token) throw new Error('not-signed-in');
  const ctl = new AbortController();
  let timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(CONFIG.API_BASE + path, {
      method, signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + token, ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: json ? JSON.stringify(json) : body,
    });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json()).error || ''; } catch { /* no body */ }
      const err = new Error(detail || `api-${res.status}`);
      err.status = res.status;
      throw err;
    }
    // the answer is read here too, with the clock restarting each time something arrives
    const parts = [];
    const reader = res.body?.getReader();
    if (reader) {
      for (;;) {
        clearTimeout(timer);
        timer = setTimeout(() => ctl.abort(), timeout);
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
      }
    }
    return new Response(new Blob(parts, { type: res.headers.get('Content-Type') || '' }), { status: res.status, headers: res.headers });
  } catch (e) {
    throw ctl.signal.aborted ? stalled() : e;
  } finally {
    clearTimeout(timer);
  }
}

const running = new Map();   // key -> { xhr, cancelled } so an upload can be stopped (the item is being deleted)

// A PUT that tells how many bytes have been sent (fetch cannot do that). Resolves with the response text.
async function put(key, path, body, headers, onBytes) {
  const token = await getToken();
  if (!token) throw new Error('not-signed-in');
  return await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const job = running.get(key);
    if (job) job.xhr = xhr;
    let timer = null;
    let stuck = false;
    const watch = () => { clearTimeout(timer); timer = setTimeout(() => { stuck = true; xhr.abort(); }, STALL_MS); };
    const end = (fn, v) => { clearTimeout(timer); fn(v); };
    xhr.open('PUT', CONFIG.API_BASE + path);
    xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => { watch(); if (e.lengthComputable) onBytes(e.loaded); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return end(resolve, xhr.responseText);
      const err = new Error(`api-${xhr.status}`);
      err.status = xhr.status;
      end(reject, err);
    };
    xhr.onerror = () => end(reject, new TypeError('Failed to fetch'));
    xhr.onabort = () => end(reject, stuck ? stalled() : cancelled());
    watch();
    xhr.send(body);
  });
}
const cancelled = () => Object.assign(new Error('Upload cancelled'), { cancelled: true });

// Tells one file from another of the same size, so a replaced file never continues the old one's upload.
async function fingerprint(blob) {
  const edge = 64 * 1024;
  const buf = await new Blob([blob.slice(0, edge), blob.slice(Math.max(0, blob.size - edge))]).arrayBuffer();
  const sum = await crypto.subtle.digest('SHA-1', buf);
  return [...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Stops the uploads of these files and forgets their unfinished parts.
export async function cancelUploads(keys) {
  for (const key of keys.filter(Boolean)) {
    const job = running.get(key);
    if (job) { job.cancelled = true; job.xhr?.abort(); }
    const st = await db.uploads.get(key);
    if (!st) continue;
    await db.uploads.delete(key);
    try { await call('/upload/abort', { method: 'POST', json: { key, uploadId: st.uploadId } }); } catch { /* storage drops unfinished uploads by itself */ }
  }
}

// Copies a file already in private storage, so the same sound is not sent twice.
export async function copyMedia(from, to, size) {
  await call('/upload/copy', { method: 'POST', json: { from, to, size }, timeout: 180000 });
}

export async function uploadBlob(key, blob) {
  const type = blob.type || 'application/octet-stream';
  const size = blob.size;
  const job = { xhr: null, cancelled: false };
  running.set(key, job);
  const stop = () => { if (job.cancelled) throw cancelled(); };
  try {
    if (size <= PART) {
      report(key, 0, size);
      await put(key, `/upload/object?key=${q(key)}`, blob, { 'Content-Type': type }, (n) => report(key, n, size));
      report(key, size, size);
      return;
    }
    const print = await fingerprint(blob);
    let st = await db.uploads.get(key);
    if (!st || st.size !== size || st.print !== print) {
      const r = await (await call('/upload/start', { method: 'POST', json: { key, contentType: type, size } })).json();
      st = { key, uploadId: r.uploadId, size, print, parts: [] };
      await db.uploads.put(st);
    }
    const total = Math.ceil(size / PART);
    report(key, Math.min(size, st.parts.length * PART), size); // parts sent earlier count too
    try {
      for (let n = st.parts.length + 1; n <= total; n++) {
        stop();
        const base = (n - 1) * PART;
        const chunk = blob.slice(base, n * PART);
        const text = await put(key, `/upload/part?key=${q(key)}&uploadId=${q(st.uploadId)}&partNumber=${n}`, chunk, {}, (sent) => report(key, base + sent, size));
        const r = JSON.parse(text);
        st.parts.push({ partNumber: n, etag: r.etag });
        stop();
        await db.uploads.put(st);
        report(key, Math.min(size, n * PART), size);
      }
      await call('/upload/complete', { method: 'POST', json: { key, uploadId: st.uploadId, parts: st.parts }, timeout: 180000 });
      await db.uploads.delete(key);
      report(key, size, size);
    } catch (e) {
      // upload expired or refused: start over next time (500 covers a finished upload whose answer was lost)
      if (e.status === 404 || e.status === 400 || e.status === 500) await db.uploads.delete(key);
      throw e;
    }
  } finally {
    running.delete(key);
  }
}

export async function deleteMedia(key) {
  await call(`/upload/object?key=${q(key)}`, { method: 'DELETE' });
}

export async function fetchMedia(key) {
  return await (await call(`/media?key=${q(key)}`)).blob();
}

// ---- Phase 2: publishing (each needs internet and the owner's sign-in)
// commit: true asks the server to switch the database row itself (answer has committed: true). An older Worker ignores it.
export async function publishItem(itemId, mediaKey, thumbKey, extra = {}) {
  return await (await call('/publish', { method: 'POST', json: { itemId, mediaKey, thumbKey, ...extra }, timeout: 300000 })).json();
}
export async function unpublishItem(itemId, extra = {}) {
  return await (await call('/unpublish', { method: 'POST', json: { itemId, ...extra } })).json();
}
export async function deleteItemFiles(itemId, extra = {}) {
  return await (await call('/item/delete', { method: 'POST', json: { itemId, ...extra } })).json();
}
export async function checkFiles() {
  return await (await call('/check', { timeout: 180000 })).json();
}
export async function removeLeftovers(ids) {
  return await (await call('/check/clean', { method: 'POST', json: { ids }, timeout: 180000 })).json();
}
export async function liveAssets({ itemId, thumbKey, recordingKey }) {
  return await (await call('/live/assets', { method: 'POST', json: { itemId, thumbKey, recordingKey } })).json();
}
