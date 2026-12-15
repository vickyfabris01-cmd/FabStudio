// Background publishing.
// A publish job keeps running while you move around the app, shows its progress (in percent) on every
// screen, and starts again by itself if the app was closed before it finished.
// It uses the normal sync for the uploads, so there is only ever one upload path.
import { db, now } from './db.js';
import { syncAndWait, pushRows, getSyncState } from './sync.js';
import { failureOf } from './transfers.js';
import { publishItem, uploadEvents } from './api.js';
import { itemTagIds, pushTags } from './tags.js';
import { h, toast } from './ui.js';
import { sb } from '../../shared/supabase.js';

const ACTIVE = ['queued', 'running', 'waiting'];
const jobs = new Map();   // item id -> { id, title, state, pct, label, error, promise }
const waitingJobs = [];   // jobs that have not started yet
const listeners = new Set();
let current = null;
let bar = null;
let lock = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const permanent = (e, silent = false) => { e.permanent = true; e.silent = silent; return e; };

/* ---------- what screens can ask ---------- */
export const jobFor = (id) => jobs.get(id) || null;
export const isBusy = (id) => { const j = jobs.get(id); return !!j && ACTIVE.includes(j.state); };
export function onPublishJobs(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// What every Publish and every Update needs, so listeners can choose to listen or to watch:
// an audio version, a video version, a thumbnail and at least one tag (the tags are checked separately, they live online).
// The item's own file is one version; altKey is the other (an audio item's MP4, a video item's audio).
// A linked YouTube video does not count as the video: it does not play in the app.
// Live shows, and posts that only play from YouTube (no file of their own), are left out.
const ytOnlyRow = (r) => !!r.youtubeId && !r.mediaKey && !r.publicMediaKey;
export function missingForPublish(row) {
  if (!row || row.kind === 'live' || ytOnlyRow(row)) return [];
  const audio = row.kind === 'audio' || (row.kind === 'video' && !!row.altKey);
  const video = row.kind === 'video' || (row.kind === 'audio' && !!row.altKey);
  const out = [];
  if (!audio && !row.isReel) out.push('audio');   // a reel is video only
  if (!video) out.push('video');
  if (!row.thumbKey) out.push('thumbnail');
  return out;
}
const NAMES = { audio: 'an audio version', video: 'a video version', thumbnail: 'a thumbnail' };
// The missing things as one sentence, or '' when nothing is missing.
export function publishProblem(row) {
  const m = missingForPublish(row).map((k) => NAMES[k]);
  if (!m.length) return '';
  const list = m.length === 1 ? m[0] : `${m.slice(0, -1).join(', ')} and ${m[m.length - 1]}`;
  return row.isReel
    ? `Add ${list} first. A reel needs a video, a thumbnail and a tag before it is published or updated.`
    : `Add ${list} first. Every item needs an audio, a video, a thumbnail and a tag before it is published or updated.`;
}

/* ---------- the progress bar shown on every screen ---------- */
const CSS = `
#pubbar{display:none;position:fixed;left:0;right:0;top:var(--pubtop,3.4rem);z-index:4;padding:.45rem 1rem .55rem;background:var(--surface);border-bottom:1px solid var(--line)}
body.publishing #pubbar{display:block}
body.publishing #view{padding-top:3.7rem}
#pubbar .pb-row{display:flex;justify-content:space-between;gap:.8rem;font-size:.85rem}
#pubbar .pb-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#pubbar .pb-pct{flex:none;font-variant-numeric:tabular-nums;font-weight:600;color:var(--accent)}
#pubbar progress{display:block;margin:.35rem 0 0}
body.publishing .bake-controls{top:calc(var(--pubtop,3.4rem) + 3.3rem) !important}
h1,h2,h3{overflow-wrap:anywhere}
`;
const style = document.createElement('style');
style.textContent = CSS;
document.head.append(style);

function mountBar() {
  if (bar) return bar;
  const title = h('span', { class: 'pb-title' });
  const pct = h('span', { class: 'pb-pct' });
  const prog = h('progress', { max: 100, value: 0 });
  const el = h('div', { id: 'pubbar', role: 'status' }, h('div', { class: 'pb-row' }, title, pct), prog);
  document.body.append(el);
  bar = { el, title, pct, prog };
  return bar;
}

function paintBar() {
  document.body.classList.toggle('publishing', !!current);
  if (!current) return;
  const b = mountBar();
  const header = document.querySelector('.bar');
  if (header) document.documentElement.style.setProperty('--pubtop', `calc(${header.offsetHeight}px + env(safe-area-inset-top))`);
  const more = waitingJobs.length ? ` (+${waitingJobs.length} waiting)` : '';
  b.title.textContent = `${current.label}: ${current.title || 'item'}${more}`;
  b.pct.textContent = current.pct + '%';
  b.prog.value = current.pct;
}

function change(job, patch) {
  Object.assign(job, patch);
  for (const fn of [...listeners]) { try { fn(job); } catch (e) { console.warn(e); } }
  paintBar();
}

/* ---------- keep the screen awake while publishing, so the phone does not pause the upload ---------- */
async function acquire() {
  if (lock || !current || document.hidden) return;
  try {
    lock = (await navigator.wakeLock?.request('screen')) || null;
    lock?.addEventListener('release', () => { lock = null; });
  } catch { lock = null; }
}
function release() {
  try { lock?.release(); } catch { /* already released */ }
  lock = null;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) acquire(); });

/* ---------- the job ---------- */
async function snapshot(poemId) {
  return { poemTitle: '', poemStanzas: [] }; // poem text stays in Studio and is never published
}

async function whenOnline(job) {
  if (navigator.onLine) return;
  change(job, { state: 'waiting', label: 'Waiting for internet' });
  await new Promise((resolve) => {
    const go = () => { window.removeEventListener('online', go); job.wake = null; resolve(); };
    job.wake = go;   // Cancel also ends the wait
    window.addEventListener('online', go);
  });
  change(job, { state: 'running', label: 'Preparing' });
}

const gone = () => permanent(new Error('That item is gone.'), true);
const signedOut = () => permanent(new Error('Sign in again in Settings, then publish again.'));
const check = (job) => { if (job.cancelled) throw permanent(new Error('Stopped.'), true); };
const PENDING = [['mediaPending', 'blob', 'mediaKey'], ['thumbPending', 'thumbBlob', 'thumbKey'], ['altPending', 'altBlob', 'altKey'], ['bgPending', 'bgBlob', 'bgKey']];

// What the public page reads from the row besides the file keys. The server sets these together with the new files.
function publicFields(row) {
  const out = { kind: row.kind, mime: row.mime ?? null, duration: row.duration ?? null, alt_mime: row.altMime ?? null, scene: row.scene ?? null, youtube_id: row.youtubeId ?? null };
  if (row.thumbKind) out.thumb_kind = row.thumbKind;
  if (row.lyricsAvailable != null) out.lyrics_available = !!row.lyricsAvailable;
  return out;
}

async function markReel(id) {
  const { error } = await sb.from('published_items').update({ is_reel: true }).eq('id', id);
  if (!error) return;
  if (/is_reel/.test(error.message || '')) throw permanent(new Error('Reels need the database update 022_reels.sql. Run it in Supabase, then publish again.'));
  throw new Error(error.message);
}

// One try. Progress: 0-80 uploading the files, 85 copying to the public site, 95 finishing, 100 done.
async function attempt(job) {
  const id = job.id;
  await whenOnline(job);
  check(job);
  let row = await db.items.get(id);
  if (!row) throw gone();
  if (row.title) job.title = row.title;
  // Every new publish is at most 12 minutes (items published earlier keep working).
  if (row.status !== 'published' && row.kind !== 'live' && row.duration > 720.5) {
    throw permanent(new Error('Items can be at most 12 minutes. Cut it into parts (a long live is published from its recap in parts).'));
  }
  // Audio, video and thumbnail, checked before anything uploads (tags are checked after the upload, below).
  const missing = publishProblem(row);
  if (missing) throw permanent(new Error(missing));

  // How many bytes still have to go up, so the upload can be shown as a percentage.
  const pend = PENDING.filter(([flag, blob]) => row[flag] && row[blob]).map(([, blob, key]) => [row[key], row[blob].size]);
  const total = pend.reduce((n, p) => n + p[1], 0);
  const sent = {};
  const onProgress = (e) => {
    const { key, loaded } = e.detail;
    if (!pend.some((p) => p[0] === key)) return;
    sent[key] = loaded;
    const done = Object.values(sent).reduce((n, v) => n + v, 0);
    change(job, { label: 'Uploading', pct: Math.max(job.pct, Math.min(80, Math.round((done / total) * 80))) });
  };
  uploadEvents.addEventListener('progress', onProgress);
  try {
    change(job, { label: total ? 'Uploading' : 'Syncing', pct: Math.max(job.pct, 1) });
    await syncAndWait(id);
  } finally {
    uploadEvents.removeEventListener('progress', onProgress);
  }
  check(job);

  row = await db.items.get(id);
  if (!row) throw gone();
  if (getSyncState().state === 'auth') throw signedOut();
  if (PENDING.some(([flag]) => row[flag]) || row.dirty) {
    for (const [, , key] of PENDING) {
      const f = row[key] ? await failureOf(row[key]) : null;
      if (f?.permanent) throw permanent(new Error(f.error));
    }
    throw new Error(getSyncState().error || 'The upload did not finish.');
  }

  // Every publish and every Update needs at least one tag, and the tags must be on the server before the item goes public.
  if (row.kind !== 'live') {
    const tags = await itemTagIds(id);
    if (tags === null) throw new Error('Could not read the tags. Check your connection.');
    if (!tags.length) throw permanent(new Error('Add at least one tag first. Tags are on the item page.'));
    if (!(await pushTags(id))) throw new Error('The tags could not be saved yet.');
  }

  // A reel must be marked as one online before it goes public, or it would show among the poems.
  if (row.isReel) await markReel(id);

  check(job);
  change(job, { label: 'Publishing', pct: Math.max(job.pct, 85) });
  // The server copies into a new folder, checks every file, and only then points the public page at them.
  const out = await publishItem(id, row.mediaKey, row.thumbKey, {
    altKey: row.altKey || undefined, bgKey: row.bgKey || undefined,
    commit: true, row: publicFields(row), sizes: Object.fromEntries(pend),
  });

  change(job, { label: 'Finishing', pct: 95 });
  await db.items.update(id, {
    status: 'published', publishedAt: out.publishedAt || row.publishedAt || now(), publicMediaKey: out.publicMediaKey,
    publicThumbKey: out.publicThumbKey, publicAltKey: out.publicAltKey || null, publicBgKey: out.publicBgKey || null, ...(await snapshot(row.poemId)), publishRequested: 0, needsRepublish: 0, updatedAt: now(), dirty: 1,
  });
  try { await pushRows(); } catch (e) { if (!out.committed) throw e; /* the page is already switched; the rest syncs later */ }
  row = await db.items.get(id);
  if (!out.committed && row?.dirty) throw new Error('The files are ready but the page did not update. Tap Publish again.');
}

const WAITS = [4, 8, 16, 30, 60, 120, 120];
async function run(job) {
  change(job, { state: 'running', pct: 1, label: 'Preparing' });
  try {
    for (let tries = 0; ; ) {
      try { await attempt(job); break; }
      catch (e) {
        // Network trouble and server errors are tried again. Anything else stops the job.
        const again = !e.permanent && (!e.status || e.status >= 500 || e.status === 409);
        if (!again || job.cancelled) throw e;
        if (!navigator.onLine) continue;               // being offline does not count: it waits for the connection
        if (tries >= WAITS.length) throw e;
        change(job, { label: 'Connection problem, trying again' });
        await Promise.race([sleep(WAITS[tries] * 1000), new Promise((r) => { job.wake = r; })]);
        job.wake = null;
        tries++;
      }
    }
    await db.items.update(job.id, { publishRequested: 0, publishError: '' }).catch(() => {});
    change(job, { state: 'done', pct: 100, label: 'Published' });
    toast(`Published: ${job.title || 'item'}`);
    setTimeout(() => { if (jobs.get(job.id) === job) jobs.delete(job.id); }, 5000);
    job.resolve();
  } catch (e) {
    const msg = e.message || String(e);
    // The reason is kept on the item, so it is still there after the app is closed.
    await db.items.update(job.id, { publishRequested: 0, publishError: job.cancelled ? '' : msg }).catch(() => {});
    if (job.cancelled) jobs.delete(job.id);
    change(job, { state: 'error', label: job.cancelled ? 'Stopped' : 'Failed', error: msg });
    if (!e.silent) toast(`Publishing failed: ${msg}`);
    job.reject(e);
  }
}

// Stops a publish that is waiting or running (the item is being unpublished or deleted).
export function cancelPublish(id) {
  const job = jobs.get(id);
  if (!job) return;
  job.cancelled = true;
  const i = waitingJobs.indexOf(job);
  if (i >= 0) {
    waitingJobs.splice(i, 1);
    jobs.delete(id);
    change(job, { state: 'error', label: 'Stopped', error: 'Stopped.' });
    job.reject(new Error('Stopped.'));
  } else job.wake?.();
}

async function pump() {
  if (current) return;
  const job = waitingJobs.shift();
  if (!job) return;
  current = job;
  acquire();
  try { await run(job); }
  finally {
    current = null;
    paintBar();
    if (waitingJobs.length) pump(); else release();
  }
}

// Queues an item for publishing and returns at once. The promise settles when the job ends.
export function requestPublish(id, title = '') {
  const existing = jobs.get(id);
  if (existing && ACTIVE.includes(existing.state)) return existing.promise;
  const job = { id, title, state: 'queued', pct: 0, label: 'Waiting', error: '' };
  job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
  job.promise.catch(() => {}); // nobody has to listen
  jobs.set(id, job);
  waitingJobs.push(job);
  db.items.update(id, { publishRequested: 1, publishError: '' }).catch(() => {}); // remembered, so it resumes after a restart
  change(job, {});
  pump();
  return job.promise;
}

/* ---------- carry on after the app was closed or the phone was offline ---------- */
async function resumePending() {
  if (!navigator.onLine || !(await db.meta.get('owner'))) return;
  const rows = await db.items.filter((x) => x.publishRequested === 1).toArray();
  for (const r of rows) {
    if (r.op || (r.status === 'published' && !r.needsRepublish)) { await db.items.update(r.id, { publishRequested: 0 }); continue; }
    requestPublish(r.id, r.title);
  }
}
setTimeout(() => { resumePending().catch(() => {}); }, 2500);
window.addEventListener('online', () => setTimeout(() => { resumePending().catch(() => {}); }, 800));
