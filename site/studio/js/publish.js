// Publishing: turn a baked poem, an audio file or a video into something the public can play.
// Drafts are made offline. Publishing runs in the background (publisher.js) and carries on when you
// leave the page. Unpublishing and deleting need internet.
import { sb } from '../../shared/supabase.js';
import { db, now, BASE_FIELDS } from './db.js';
import { syncSoon } from './sync.js';
import { queueUnpublish, queueDelete, cancelOp, runOps, opText } from './ops.js';
import { uploadsPanel } from './transfers.js';
import { fetchMedia, deleteMedia } from './api.js';
import { requestPublish, jobFor, isBusy, onPublishJobs, publishProblem, missingForPublish } from './publisher.js';
import { thumbFromVideo, thumbFromYouTube } from './thumbs.js';
import { pickThumbnail } from './thumb-picker.js';
import { createSelection, selectBar, tickBox } from './select.js';
import { downloadName, extOf } from '../../shared/dl-name.js';
import { saveAudio, saveBlob } from './download.js';
import { extractAudio } from './mp4-audio.js';
import { scenePanel } from './scene-panel.js';
import { publicUrl, pickYouTubeVideo, youtubeStudioUrl, youtubeThumbUrl } from './youtube.js';
import { itemTagsPanel } from './tags-panel.js';
import { itemTagIds } from './tags.js';
import { h, fmtDur, fmtSize, fmtDate, fmtAgo, extFor, toast, probeDuration, openModal, popMenu, micIcon, uploadIcon, dotsIcon, eyeIcon, loveIcon, likeIcon, commentIcon, shareIcon, pencilIcon, playIcon, pauseIcon } from './ui.js';

// One place to change the upload limits.
// Every published item (and every recap part) is at most 12 minutes. Items published before this rule keep working.
// (The Worker has its own cap, MAX_UPLOAD_MB in wrangler.toml: keep it at least as high as videoMB.)
export const LIMITS = { videoSeconds: 720, videoMB: 600, audioSeconds: 720, audioMB: 100 };

// The device's default for the "Allow download" switch of new items (Settings changes it).
export const allowDownloadDefault = () => { try { return JSON.parse(localStorage.getItem('fabstudio.prefs') || '{}').allowDownload !== false; } catch { return true; } };
const AUDIO_EXT = ['mp3', 'm4a', 'webm', 'ogg'];
const STATUS = { draft: 'Draft', published: 'Published', unpublished: 'Unpublished' };
const MB = 1048576;

const pickFile = (accept) => new Promise((resolve) => {
  const input = h('input', { type: 'file', accept });
  input.onchange = () => resolve(input.files[0] || null);
  input.oncancel = () => resolve(null);
  input.click();
});

// A reel must be taller than it is wide. A file this browser cannot open counts as not portrait.
function isPortrait(file) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    const done = (ok) => { clearTimeout(timer); URL.revokeObjectURL(url); resolve(ok); };
    const timer = setTimeout(() => done(false), 15000);
    v.preload = 'metadata';
    v.onloadedmetadata = () => done(v.videoHeight > v.videoWidth);
    v.onerror = () => done(false);
    v.src = url;
  });
}
const REEL_BIG_MB = 30;   // above this a reel costs viewers a lot of data, so Studio says so

// Returns an error message, or '' when the file is fine. kind: 'audio', 'video' or 'reel' (a portrait video).
export async function checkSource(file, kind) {
  if (kind === 'reel') {
    const problem = await checkSource(file, 'video');
    if (problem) return problem;
    return (await isPortrait(file)) ? '' : 'A reel must be a portrait video (taller than it is wide) that this device can play.';
  }
  const ext = extFor(file.type, file.name);
  if (kind === 'video') {
    if (ext !== 'mp4') return 'Videos must be MP4 (H.264).';
    if (file.size > LIMITS.videoMB * MB) return `Videos can be at most ${LIMITS.videoMB} MB.`;
    const d = await probeDuration(file);
    if (d > LIMITS.videoSeconds) return `Videos can be at most ${Math.round(LIMITS.videoSeconds / 60)} minutes.`;
    return '';
  }
  if (!AUDIO_EXT.includes(ext)) return 'Audio must be MP3, M4A, WebM or OGG.';
  if (file.size > LIMITS.audioMB * MB) return `Audio can be at most ${LIMITS.audioMB} MB.`;
  const d = await probeDuration(file);
  if (d > LIMITS.audioSeconds) return `Audio can be at most ${Math.round(LIMITS.audioSeconds / 60)} minutes. Cut it into parts.`;
  return '';
}

const newest = (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt);
const poemLabel = (p) => p.title || (p.stanzas?.[0] || '').split('\n')[0] || 'Untitled';
const withUrl = (blob, img) => { const u = URL.createObjectURL(blob); img.onload = () => URL.revokeObjectURL(u); img.src = u; return img; };

async function snapshot(poemId) {
  return { poemTitle: '', poemStanzas: [] }; // poem text stays in Studio and is never published
}

/* ---------- drafts made by the app ---------- */
function itemRow(o) {
  const t = now();
  return {
    id: o.id, kind: o.kind, poemId: o.poemId || null, title: o.title, description: '', poemTitle: '', poemStanzas: [],
    mime: o.mime, duration: o.duration, mediaKey: `items/${o.id}.${extFor(o.mime, o.name || '')}`, thumbKey: o.thumb ? `thumbs/${o.id}.jpg` : null,
    publicMediaKey: null, publicThumbKey: null, status: 'draft', publishedAt: null, commentsEnabled: true, reactionsEnabled: true,
    createdAt: t, updatedAt: t, dirty: 1, remote: 0, blob: o.blob, thumbBlob: o.thumb || undefined, mediaPending: 1, thumbPending: o.thumb ? 1 : 0,
    thumbKind: o.thumb ? (o.thumbKind || 'video') : null, needsRepublish: 0, allowDownload: allowDownloadDefault(), tagIds: [],
    ...(o.bakeId ? { bakeId: o.bakeId } : {}),
  };
}

// A baked poem lands in Studio as a draft, named after the poem.
export async function createDraftFromBake(bake) {
  const poem = bake.poemId ? await db.poems.get(bake.poemId) : null;
  const title = poem && !poem.deletedAt ? poemLabel(poem) : 'Baked poem';
  const id = crypto.randomUUID();
  // no thumbnail yet: it is taken from the video version when that is added
  await db.items.put(itemRow({ id, kind: 'audio', poemId: bake.poemId, title, mime: bake.mime || bake.blob.type, duration: bake.duration, blob: bake.blob, bakeId: bake.id }));
  syncSoon();
  return id;
}

// After a re-bake at a new volume, drafts made from that bake get the new audio. Published items are left alone.
export async function syncDraftFromBake(bakeId) {
  const b = await db.bakes.get(bakeId);
  if (!b || !b.blob) return;
  const drafts = await db.items.filter((x) => x.bakeId === bakeId && x.status === 'draft').toArray();
  for (const it of drafts) await db.items.update(it.id, { blob: b.blob, mime: b.mime, duration: b.duration, mediaPending: 1, updatedAt: now(), dirty: 1 });
  if (drafts.length) syncSoon();
}

/* ---------- the second version of an item: an audio item's video, a video item's audio ---------- */
// The audio taken out of a video, as the fields to save on the item. Empty when this video has no usable audio.
export async function audioOfVideo(id, file) {
  try {
    const a = await extractAudio(file);
    if (!a) return {};
    return { altBlob: a.blob, altMime: a.mime, altKey: `items/${id}.alt.m4a`, altPending: 1, altDuration: a.duration };
  } catch (e) { console.warn('Could not take the audio out of the video', e); return {}; }
}

// Adds (or replaces) the second version from a file the person chose. Returns an error text, or '' when done.
export async function setAltFile(id, file) {
  const row = await db.items.get(id);
  if (!row) return 'That item is gone.';
  if (row.kind === 'audio') {
    const ext = extFor(file.type, file.name);
    if (ext !== 'mp4') return 'The video version must be MP4 (H.264).';
    if (file.size > LIMITS.videoMB * MB) return `Videos can be at most ${LIMITS.videoMB} MB.`;
    const d = await probeDuration(file);
    if (d > LIMITS.videoSeconds) return `Videos can be at most ${Math.round(LIMITS.videoSeconds / 60)} minutes.`;
    await putAlt(row, { blob: file, mime: file.type || 'video/mp4', ext: 'mp4', duration: d });
    await frameIfNoThumb(row.id, file);
    return '';
  }
  const ext = extFor(file.type, file.name);
  if (!AUDIO_EXT.includes(ext)) return 'The audio version must be MP3, M4A, WebM or OGG.';
  if (file.size > LIMITS.audioMB * MB) return `Audio can be at most ${LIMITS.audioMB} MB.`;
  await putAlt(row, { blob: file, mime: file.type || 'audio/mpeg', ext, duration: await probeDuration(file) });
  return '';
}

// An item with no thumbnail takes one from a frame of its video. A thumbnail that is already there is never replaced.
export async function frameIfNoThumb(id, video) {
  const row = await db.items.get(id);
  if (!row || row.thumbKey || !video) return;
  let blob;
  try { blob = await thumbFromVideo(video, undefined, { portrait: !!row.isReel }); } catch { return; }   // Edit thumbnail is still there
  await db.items.update(id, {
    thumbKey: `thumbs/${id}.jpg`, thumbBlob: blob, thumbPending: 1, thumbKind: 'video',
    updatedAt: now(), dirty: 1, ...(row.status === 'published' ? { needsRepublish: 1 } : {}),
  });
  syncSoon();
}

// Saves a second version on the item (replacing any earlier one).
export async function putAlt(row, { blob, mime, ext, duration }) {
  const key = `items/${row.id}.alt.${ext}`;
  if (row.altKey && row.altKey !== key && row.remote) { try { await deleteMedia(row.altKey); } catch { /* the old file stays unused */ } }
  await db.items.update(row.id, {
    altBlob: blob, altMime: mime, altKey: key, altPending: 1, altDuration: duration, publicAltKey: null,
    updatedAt: now(), dirty: 1, ...(row.status === 'published' ? { needsRepublish: 1 } : {}),
  });
  syncSoon();
}

// A post that only plays from YouTube (it has no audio or video file of its own).
export const ytOnly = (r) => !!r.youtubeId && !r.mediaKey && !r.publicMediaKey;

// Saves the optional YouTube link of an item: listeners get a "Watch on YouTube" button that opens YouTube. Nothing plays
// in the app from it, and it does not touch the item's own audio or video files. Returns an error text, or '' when done.
export async function linkYoutube(id, videoId) {
  const row = await db.items.get(id);
  if (!row) return 'That item is gone.';
  await db.items.update(id, { youtubeId: videoId, updatedAt: now(), dirty: 1, ...(row.status === 'published' && !ytOnly(row) ? { needsRepublish: 1 } : {}) });
  syncSoon();
  return '';
}
export async function unlinkYoutube(id) {
  const row = await db.items.get(id);
  await db.items.update(id, { youtubeId: null, updatedAt: now(), dirty: 1, ...(row?.status === 'published' && !ytOnly(row) ? { needsRepublish: 1 } : {}) });
  syncSoon();
}

// A post that only plays from YouTube gets its own audio file: it becomes an audio item whose Watch side is the
// YouTube video (the same shape as any audio item with a linked YouTube video). The public page changes when Update is pressed.
// Returns an error text, or '' when done.
export async function addAudioToYoutubePost(id, file) {
  const row = await db.items.get(id);
  if (!row) return 'That item is gone.';
  if (!ytOnly(row)) return 'This item already has its own file.';
  const problem = await checkSource(file, 'audio');
  if (problem) return problem;
  const ext = extFor(file.type, file.name);
  const mime = file.type || 'audio/mpeg';
  // the picture stays the one it has on the public page; when that cannot be read, the YouTube picture is used,
  // and when that fails too the item has no thumbnail until one is chosen (Update asks for it)
  let thumb = null;
  let thumbKind = 'image';
  try {
    if (row.publicThumbKey) { const r = await fetch(publicUrl(row.publicThumbKey)); if (r.ok) thumb = await r.blob(); }
  } catch { /* the YouTube picture is tried next */ }
  if (!thumb || !thumb.size) { try { thumb = await thumbFromYouTube(row.youtubeId); thumbKind = 'youtube'; } catch { thumb = null; } }
  await db.items.update(id, {
    kind: 'audio', mime, blob: file, duration: await probeDuration(file),
    mediaKey: `items/${id}.${ext}`, mediaPending: 1,
    ...(thumb ? { thumbKey: `thumbs/${id}.jpg`, thumbBlob: thumb, thumbPending: 1, thumbKind } : {}),
    allowDownload: row.allowDownload ?? allowDownloadDefault(),
    updatedAt: now(), dirty: 1, needsRepublish: 1,
  });
  syncSoon();
  return '';
}

// Replaces the item's own file (audio of an audio item, video of a video item) with another one. Returns an error text, or '' when done.
export async function replaceMainFile(id, file) {
  const row = await db.items.get(id);
  if (!row) return 'That item is gone.';
  if (ytOnly(row)) return 'This post plays from YouTube. Upload an audio file instead.';
  const problem = await checkSource(file, row.isReel ? 'reel' : row.kind === 'video' ? 'video' : 'audio');
  if (problem) return problem;
  const ext = extFor(file.type, file.name);
  const key = `items/${id}.${ext}`;
  if (row.mediaKey && row.mediaKey !== key && row.remote) { try { await deleteMedia(row.mediaKey); } catch { /* the old file stays unused */ } }
  await db.items.update(id, {
    blob: file, mime: file.type || (row.kind === 'video' ? 'video/mp4' : 'audio/mpeg'), duration: await probeDuration(file),
    mediaKey: key, mediaPending: 1, bakeId: null,   // a later re-bake must not overwrite the file that was chosen here
    updatedAt: now(), dirty: 1, ...(row.status === 'published' ? { needsRepublish: 1 } : {}),
  });
  syncSoon();
  if (row.kind === 'video') await frameIfNoThumb(id, file);
  return '';
}

// Undo for a published item: every change that waits for Update (files, thumbnail, screen settings) goes back to what the
// public page has now. The published files are read from the public bucket, because a replaced file may already have
// overwritten the private copy. Returns an error text, or '' when done.
export async function undoChanges(id) {
  const row = await db.items.get(id);
  const base = row?.baseline;
  if (!row || !base) return 'There is nothing to undo.';
  if (!navigator.onLine) return 'Undo needs internet, to bring back the published files.';
  const SLOT = {
    blob: { key: 'mediaKey', pub: 'publicMediaKey', pending: 'mediaPending' },
    thumbBlob: { key: 'thumbKey', pub: 'publicThumbKey', pending: 'thumbPending' },
    altBlob: { key: 'altKey', pub: 'publicAltKey', pending: 'altPending' },
    bgBlob: { key: 'bgKey', pub: 'publicBgKey', pending: 'bgPending' },
  };
  const patch = {};
  for (const f of BASE_FIELDS) patch[f] = base[f] ?? null;
  const stale = [];
  // read everything first, so a failure leaves the item as it was
  for (const name of base.slots || []) {
    const s = SLOT[name];
    if (!s) continue;
    if (row[s.key] && row[s.key] !== base[s.key]) stale.push(row[s.key]);
    if (base[s.key] && base[s.pub]) {
      let blob = null;
      try { const r = await fetch(publicUrl(base[s.pub])); if (r.ok) blob = await r.blob(); } catch { /* handled below */ }
      if (!blob) return 'The published file could not be read. Check your internet and try again.';
      patch[name] = blob; patch[s.pending] = 1;     // it is put back in the private bucket, over whatever was uploaded
    } else {
      patch[name] = undefined; patch[s.pending] = 0;
    }
  }
  await db.items.update(id, { ...patch, baseline: null, needsRepublish: 0, updatedAt: now(), dirty: 1 });
  if (row.remote) for (const k of stale) { try { await deleteMedia(k); } catch { /* ignore */ } }
  syncSoon();
  return '';
}

// Takes the second version away (the file is deleted online too).
export async function removeAlt(id) {
  const row = await db.items.get(id);
  if (!row || !row.altKey) return;
  if (row.remote) { try { await deleteMedia(row.altKey); } catch { /* ignore */ } }
  await db.items.update(id, {
    altBlob: undefined, altMime: null, altKey: null, altPending: 0, altDuration: null, publicAltKey: null,
    ...(row.kind === 'audio' ? { lyricsAvailable: false } : {}),   // lyrics are only in the video, so they go with it
    updatedAt: now(), dirty: 1, ...(row.status === 'published' ? { needsRepublish: 1 } : {}),
  });
  syncSoon();
}

// The audio of a video item that was published before versions existed (or whose audio could not be taken out).
export async function makeAudioVersion(id) {
  const row = await db.items.get(id);
  if (!row || row.kind !== 'video') return 'Only a video has an audio version made from it.';
  let blob = row.blob;
  if (!blob) { if (!navigator.onLine) return 'This needs internet.'; blob = await fetchMedia(row.mediaKey); }
  const a = await extractAudio(blob);
  if (!a) return 'This video has no sound that can be copied out. Add an audio file yourself.';
  await putAlt(row, { blob: a.blob, mime: a.mime, ext: 'm4a', duration: a.duration });
  return '';
}

// An uploaded audio or video file is saved as a draft first.
export async function createDraftFromFile(type, file) {
  const problem = await checkSource(file, type);
  if (problem) throw new Error(problem);
  const reel = type === 'reel';             // a reel is a video item with isReel on, and no audio version
  const kind = reel ? 'video' : type;
  const duration = await probeDuration(file);
  const title = file.name.replace(/\.[^.]+$/, '').replace(/_+/g, ' ').trim() || 'Untitled';
  // a video gives its own thumbnail (a frame near the start); an audio file has none until its video is added
  let thumb = null;
  if (kind === 'video') { try { thumb = await thumbFromVideo(file, undefined, { portrait: reel }); } catch { thumb = null; } }
  const thumbKind = 'video';
  const id = crypto.randomUUID();
  const mime = file.type || (kind === 'video' ? 'video/mp4' : 'audio/mpeg');
  const row = itemRow({ id, kind, title, mime, duration, blob: file, thumb, thumbKind, name: file.name });
  // A video also gets its audio version, taken out of the file without re-encoding (about a second).
  if (reel) row.isReel = true;
  else if (kind === 'video') Object.assign(row, await audioOfVideo(id, file));
  await db.items.put(row);
  syncSoon();
  return id;
}

// Publishing runs in the background (see publisher.js): this only puts the item in the queue.
// The promise settles when the item is published or the job fails.
export function publishItemNow(id, title = '') {
  return requestPublish(id, title);
}

/* ---------- shared actions (used by the list menu and the item page) ---------- */
const needNet = () => { if (!navigator.onLine) throw new Error('This needs internet.'); };

// Saves an item's audio or video to this device as "Fabris Poet - <Title>.<ext>". The file comes from this
// device when it is here, otherwise it is fetched first (that needs internet).
async function downloadItem(id, alt = false) {
  const row = await db.items.get(id);
  if (!row) return false;
  const key = alt ? row.altKey : row.mediaKey;
  if (!key) return false;
  let blob = alt ? row.altBlob : row.blob;
  if (!blob) {
    needNet();
    toast('Getting the file…');
    blob = await fetchMedia(key);
    await db.items.update(id, alt ? { altBlob: blob } : { blob });
  }
  const mime = alt ? row.altMime : row.mime;
  // the audio version of a video is its second file; everything else that is not a video is audio already
  const audio = alt ? row.kind === 'video' : row.kind !== 'video';
  let name;
  if (audio) name = await saveAudio(blob, row.title, { key, mime });
  else {
    name = downloadName(row.title, extOf({ key, mime }));
    saveBlob(blob, name);
  }
  if (name) toast('Downloading ' + name);
  return false;   // nothing in the list changed
}

async function copyLink(id) {
  const link = `${location.origin}/${(await db.items.get(id))?.isReel ? 'r' : 'p'}/${id}`;
  try { await navigator.clipboard.writeText(link); toast('Link copied.'); } catch { toast(link); }
}

// Unpublish and Delete are queued (ops.js): they wait for internet and retry until the server confirms.
// Both return true when the job was taken, false when the person backed out.
const offlineNote = () => (navigator.onLine ? '' : '\nYou are offline: it stays public until this device is online again.');

async function unpublishFlow(id) {
  if (!confirm('Unpublish? Listeners lose access. Reactions and comments are kept.' + offlineNote())) return false;
  await queueUnpublish(id);
  const row = await db.items.get(id);
  toast(row?.op ? opText(row) : 'Unpublished.');
  return true;
}

async function deleteFlow(id) {
  const row = await db.items.get(id);
  if (!row) return false;
  if (row.remote) {
    const note = row.status === 'published' ? offlineNote() : '';
    if (!confirm('Delete this item completely? Its files, reactions and comments are removed for good.' + note)) return false;
  } else if (!confirm('Delete this draft?')) return false;
  await queueDelete(id);
  const left = await db.items.get(id);
  toast(left ? opText(left) : 'Deleted.');
  return true;
}

// Several at once (Select, then Delete).
async function deleteItemsFlow(ids) {
  const todo = (await Promise.all(ids.map((id) => db.items.get(id)))).filter(Boolean);
  if (!todo.length) return false;
  const online = todo.filter((r) => r.remote).length;
  if (!confirm(`Delete ${todo.length} item${todo.length === 1 ? '' : 's'}?${online ? `\n${online} saved online: files, reactions and comments are removed for good.` : ''}${todo.length - online ? `\n${todo.length - online} draft${todo.length - online === 1 ? '' : 's'} on this device.` : ''}${todo.some((r) => r.status === 'published') ? offlineNote() : ''}`)) return false;
  for (const r of todo) await queueDelete(r.id);
  const left = (await Promise.all(todo.map((r) => db.items.get(r.id)))).filter(Boolean).length;
  toast(left ? `${todo.length - left} deleted, ${left} waiting.` : `${todo.length} deleted.`);
  return true;
}

// The buttons for a job that is waiting.
function opButtons(r) {
  return [
    h('button', { class: 'btn small', type: 'button', onclick: (e) => { e.stopPropagation(); runOps(); } }, 'Retry'),
    r.opTried ? null : h('button', { class: 'btn small', type: 'button', onclick: async (e) => { e.stopPropagation(); await cancelOp(r.id); } }, 'Cancel'),
  ];
}

/* ---------- views, reactions and comments (read only here) ---------- */
const counterCache = new Map(); // item id -> counters row, so a list shows the last numbers at once
async function loadCounters() {
  if (!navigator.onLine) return;
  const { data, error } = await sb.from('counters').select('*');
  if (error) throw error;
  for (const c of data || []) counterCache.set(c.item_id, c);
}

// Love is no longer shown on posts (its data stays in the database).
const STAT_DEFS = [[eyeIcon, 'n_views', 'Views'], [likeIcon, 'n_like', 'Like'], [commentIcon, 'n_comments', 'Comments']];
// A reel shows its likes as Love, with a heart.
function statsEl(c, reel = false) {
  const defs = reel ? STAT_DEFS.map((d) => (d[1] === 'n_like' ? [loveIcon, 'n_like', 'Love'] : d)) : STAT_DEFS;
  const spans = defs.map(([icon, key, label]) => {
    const n = h('b', {}, '–');
    const s = h('span', { title: label }, icon(15), n);
    s._n = n; s._key = key;
    return s;
  });
  const el = h('div', { class: 'stats' }, spans);
  el.paint = (row) => { for (const s of spans) s._n.textContent = row ? String(row[s._key] || 0) : '–'; };
  el.paint(c);
  return el;
}

const statusText = (r) => (r.status === 'published'
  ? `${ytOnly(r) ? 'From YouTube · ' : ''}Published · ${fmtAgo(r.publishedAt || r.updatedAt)}`
  : `${STATUS[r.status] || r.status} · edited ${fmtAgo(r.updatedAt)}${r.dirty ? ' · waiting to sync' : ''}`);

/* ---------- list (the Studio tab) ---------- */
let listFilter = 'all';
const picked = createSelection();   // Select mode of the Studio list
let editNext = null;
// Extra buttons for the "version" panel of an item page (the animated screen features add theirs here).
let versionButtons = null;
export const setVersionButtons = (fn) => { versionButtons = fn; };                // set by a card's Edit: the item page then opens its edit form straight away

// Published items that have no tags yet (the first Update of each needs one). Shown once, quietly, when online.
async function untaggedNote(box, all, nav) {
  if (!navigator.onLine) return;
  try {
    const ids = all.filter((r) => r.status === 'published').map((r) => r.id);
    if (!ids.length) return;
    const { data, error } = await sb.from('item_tags').select('item_id,tags(system_key)').in('item_id', ids);
    if (error) return;
    const tagged = new Set(data.filter((r) => !r.tags?.system_key).map((r) => r.item_id));
    const missing = all.filter((r) => r.status === 'published' && !tagged.has(r.id));
    if (!missing.length || !box.isConnected) return;
    box.replaceChildren(
      h('p', {}, `${missing.length} published item${missing.length === 1 ? ' has' : 's have'} no tags yet. Each needs one before its next Update.`),
      h('button', { class: 'btn small', type: 'button', onclick: () => nav.open(missing[0].id) }, 'Tag the next one'));
    box.hidden = false;
  } catch { /* the note simply stays hidden */ }
}

export async function publishListView(nav) {
  const all = (await db.items.toArray()).filter((r) => r.kind !== 'live').sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const rows = all.filter((r) => (listFilter === 'published' ? r.status === 'published' : listFilter === 'drafts' ? r.status !== 'published' : listFilter === 'audio' ? r.kind === 'audio' : listFilter === 'video' ? r.kind === 'video' && !r.isReel : listFilter === 'reels' ? !!r.isReel : true));
  const stats = new Map(); // item id -> its stat icons
  const lines = new Map(); // item id -> its status line
  const ends = new Map();  // item id -> the badge that shows the percentage while publishing
  const agos = [];         // status lines that count time ("1 min ago") and are redrawn now and then
  const act = async (fn) => { try { if (await fn()) nav.refresh(); } catch (e) { toast(e.message || String(e)); } };

  const filters = h('div', { class: 'filters' }, [['all', 'All'], ['audio', 'Audio'], ['video', 'Video'], ['reels', 'Reels'], ['drafts', 'Drafts'], ['published', 'Published']].map(([k, l]) =>
    h('button', { class: 'fchip' + (listFilter === k ? ' on' : ''), type: 'button', onclick: () => { listFilter = k; nav.refresh(); } }, l)));

  const selBar = selectBar(picked, {
    onMode: () => nav.refresh(),
    onDelete: async () => { const ids = [...picked.ids]; if (await deleteItemsFlow(ids).catch((e) => { toast(e.message || String(e)); return false; })) { picked.on = false; picked.ids.clear(); nav.refresh(); } },
  });
  // The three-dot menu of a card: Edit, Open, Download, Copy link and Unpublish (when published), Delete.
  const menuFor = (r) => {
    const dots = h('button', {
      class: 'iconbtn', type: 'button', 'aria-label': 'More',
      onclick: (e) => {
        e.stopPropagation();
        popMenu(dots, [
          // a post that plays from YouTube has no file of its own: Edit opens its Studio page, View public page opens the site, and it leaves the site with Delete
          ...(ytOnly(r) ? [
            { label: 'Edit', onclick: () => { editNext = r.id; nav.open(r.id); } },
            { label: 'View public page', onclick: () => window.open(`/poem/?id=${r.id}`, '_blank') },
          ] : [
            { label: 'Edit', onclick: () => { editNext = r.id; nav.open(r.id); } },
            { label: 'Open', onclick: () => nav.open(r.id) },
            { label: 'Download', onclick: () => act(() => downloadItem(r.id)) },
          ]),
          ...(r.youtubeId ? [{ label: 'Open in YouTube Studio', onclick: () => window.open(youtubeStudioUrl(r.youtubeId), '_blank', 'noopener') }] : []),
          ...(r.status === 'published' ? [{ label: 'Copy link', onclick: () => copyLink(r.id) }, ...(ytOnly(r) ? [] : [{ label: 'Unpublish', onclick: () => act(() => unpublishFlow(r.id)) }])] : []),
          { label: 'Delete', danger: true, onclick: () => act(() => deleteFlow(r.id)) },
        ]);
      },
    }, dotsIcon(20));
    return h('div', { class: 'menuwrap' }, dots);
  };

  const rowStatus = (r) => (r.isReel ? 'Reel \u00b7 ' : '') + statusText(r);
  const rowEl = (r) => {
    const thumb = r.thumbBlob ? withUrl(r.thumbBlob, h('img', { class: 'thumb', alt: '' }))
      : ytOnly(r) && r.publicThumbKey ? h('img', { class: 'thumb', alt: '', src: publicUrl(r.publicThumbKey) }) : h('div', { class: 'thumb ph' });
    const job = isBusy(r.id) ? jobFor(r.id) : null;
    const failed = !r.op && !job && (jobFor(r.id)?.state === 'error' || !!r.publishError);
    const line = h('div', { class: (failed || r.opError ? 'sub error' : 'sub') + (r.status === 'published' && !failed && !r.op ? ' ok' : '') },
      r.op ? opText(r) : job ? job.label : failed ? 'Publishing failed. Open it to see why.' : rowStatus(r));
    lines.set(r.id, line);
    if (!job && !failed && !r.op) agos.push(() => { line.textContent = rowStatus(r); });

    let end;
    if (picked.on) end = null;                       // while selecting, a tap only ticks
    else if (r.op) end = h('div', { class: 'row' }, opButtons(r));
    else if (job) {
      end = h('span', { class: 'badge', style: 'color:var(--accent);border-color:var(--accent)' }, job.pct + '%');
      ends.set(r.id, end);
    } else if (r.status === 'published') {
      end = menuFor(r);
    } else {
      end = h('div', { class: 'row' }, h('button', {
        class: 'btn small primary', type: 'button',
        onclick: (e) => {
          e.stopPropagation();
          const missing = publishProblem(r);
          if (missing) { toast(missing); nav.open(r.id); return; }
          requestPublish(r.id, r.title);
          toast(navigator.onLine ? 'Publishing in the background. You can keep using the app.' : 'It will publish when you are back online.');
        },
      }, 'Publish'), menuFor(r));
    }

    const body = h('div', { class: 'grow' }, h('div', { class: 'title' }, r.title || 'Untitled'), line);
    if (r.status === 'published' && !job) {
      const st = statsEl(counterCache.get(r.id), r.isReel);
      stats.set(r.id, st);
      body.append(st);
    }
    const box = picked.on ? tickBox(picked.ids.has(r.id)) : null;
    const li = h('li', { class: 'item' + (picked.on && picked.ids.has(r.id) ? ' picked' : ''), onclick: () => {
      if (!picked.on) return nav.open(r.id);
      if (picked.ids.has(r.id)) picked.ids.delete(r.id); else picked.ids.add(r.id);
      box.checked = picked.ids.has(r.id); li.classList.toggle('picked', box.checked); selBar.paint();
    } }, box, thumb, body, end);
    return li;
  };

  const list = rows.length
    ? h('ul', { class: 'list studio-list' }, rows.map(rowEl))
    : h('p', { class: 'empty' }, listFilter === 'all'
        ? 'Nothing here yet. Tap Bake to record a poem over its tune, or use the upload button to add an audio or video file.'
        : 'Nothing in this view.');

  const upload = h('button', {
    class: 'fab', type: 'button', 'aria-label': 'Upload audio or video',
    onclick: () => {
      const m = openModal(h('h3', {}, 'Upload to Studio'),
        h('p', { class: 'muted small' }, 'The file is saved as a draft first. Publish it from the list.'),
        h('div', { class: 'stack' },
          h('button', { class: 'btn primary', onclick: () => { m.close(); chooseFile('audio'); } }, 'Audio file'),
          h('button', { class: 'btn primary', onclick: () => { m.close(); chooseFile('video'); } }, 'Video file'),
          h('button', { class: 'btn primary', onclick: () => { m.close(); chooseFile('reel'); } }, 'Reel (portrait video)'),
          h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel')));
    },
  }, uploadIcon());
  const chooseFile = async (kind) => {
    const file = await pickFile(kind === 'audio' ? 'audio/*' : 'video/mp4');
    if (!file) return;
    try {
      await createDraftFromFile(kind, file);
      toast(kind === 'reel' && file.size > REEL_BIG_MB * MB
        ? `Saved as a draft. It is ${fmtSize(file.size)}: viewers on mobile data will feel that. A 720 x 1280 export is much smaller.`
        : 'Saved as a draft. It uploads when you are online.');
      listFilter = 'drafts'; nav.refresh();
    }
    catch (e) { toast(e.message || String(e)); }
  };

  const tagNote = h('div', { class: 'panel', hidden: true });
  const live = h('button', { class: 'iconbtn mic', type: 'button', 'aria-label': 'Go live (coming later)', onclick: () => toast('Going live comes in a later phase.') }, micIcon(22));
  const el = h('section', { class: 'view' },
    h('div', { class: 'toolbar' }, h('h2', {}, 'Posts'),
      h('div', { class: 'row' }, live, h('button', { class: 'btn primary', onclick: () => nav.bake() }, 'Bake'))),
    filters, tagNote, uploadsPanel({ match: (table) => table === 'items' }), selBar.el, list, upload);
  untaggedNote(tagNote, all, nav);

  if (navigator.onLine && stats.size) {
    loadCounters().then(() => { for (const [id, st] of stats) st.paint(counterCache.get(id)); }).catch(() => {});
  }
  const clock = setInterval(() => { if (el.isConnected) agos.forEach((f) => f()); }, 30000);

  // Live percentage on each row while it publishes. When a job starts or ends, the list is redrawn.
  const off = onPublishJobs((job) => {
    if (!el.isConnected) return;
    if (job.state === 'done' || job.state === 'error') return nav.refresh();
    const end = ends.get(job.id);
    if (!end) {
      if (rows.some((r) => r.id === job.id)) nav.refresh(); // started somewhere else
      return;
    }
    end.textContent = job.pct + '%';
    const line = lines.get(job.id);
    if (line) line.textContent = job.label;
  });
  const onOps = () => { if (el.isConnected) nav.refresh(); };
  window.addEventListener('ops-changed', onOps);
  el._dispose = () => { clearInterval(clock); off(); window.removeEventListener('ops-changed', onOps); };
  return el;
}

/* ---------- item editor ---------- */
export async function itemView(id, nav, prefill = {}) {
  const existing = await db.items.get(id);
  if (existing) return existingView(existing, nav);
  const poems = (await db.poems.toArray()).filter((p) => !p.deletedAt).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const baked = (await db.bakes.toArray()).filter((b) => !b.deletedAt && b.blob).sort(newest);
  const poemById = new Map(poems.map((p) => [p.id, p]));

  const title = h('input', { placeholder: 'Title', value: existing?.title || '', 'aria-label': 'Title' });
  const desc = h('textarea', { placeholder: 'Short description (optional)', rows: 3, 'aria-label': 'Description' });
  desc.value = existing?.description || '';
  const poemSel = h('select', { 'aria-label': 'Linked poem' }, h('option', { value: '' }, 'No linked poem'), poems.map((p) => h('option', { value: p.id }, poemLabel(p))));
  poemSel.value = existing?.poemId || '';
  const comments = h('input', { type: 'checkbox', checked: existing ? existing.commentsEnabled : true });
  const reactions = h('input', { type: 'checkbox', checked: existing ? existing.reactionsEnabled : true });
  const allowDl = h('input', { type: 'checkbox', checked: allowDownloadDefault() });
  const details = h('div', { class: 'panel' },
    h('h3', {}, 'Details'), title, desc,
    h('label', {}, h('span', { class: 'muted small' }, 'Show this poem’s text on the page'), poemSel),
    h('label', { class: 'row check' }, comments, h('span', {}, 'Allow comments')),
    h('label', { class: 'row check' }, reactions, h('span', {}, 'Allow reactions')),
    h('label', { class: 'row check' }, allowDl, h('span', {}, 'Allow download')));

  const back = h('button', { class: 'btn small', onclick: () => nav.back() }, '← Posts');
  const root = h('section', { class: 'view' }, h('div', { class: 'toolbar' }, back));

  /* new item: choose source, thumbnail, details, then save as draft */
  let src = null;     // { kind, blob, mime, duration, name }
  let thumb = null;   // JPEG blob (none until a video gives a frame, or one is chosen)
  let thumbKind = 'video'; // where it came from: video, image or youtube
  const srcInfo = h('p', { class: 'muted' }, 'Choose what to publish.');
  const preview = h('img', { class: 'thumb big', alt: 'Thumbnail preview', hidden: true });
  const showThumb = (blob, kind = 'custom') => { thumb = blob; thumbKind = kind; withUrl(blob, preview); preview.hidden = false; };
  const bakeSel = h('select', { hidden: true, 'aria-label': 'Baked poem' }, baked.map((b) => {
    const p = poemById.get(b.poemId);
    return h('option', { value: b.id }, `${p ? poemLabel(p) : 'Poem'}, ${fmtDate(b.createdAt)}, ${fmtDur(b.duration)}`);
  }));
  const setSource = async (s) => {
    src = s;
    srcInfo.textContent = `${s.kind === 'video' ? 'Video' : 'Audio'}, ${fmtDur(s.duration)}, ${fmtSize(s.blob.size)}`;
    if (s.kind === 'video') { try { showThumb(await thumbFromVideo(s.blob), 'video'); } catch { /* choose another thumbnail */ } }
  };
  const useBake = async (b) => {
    if (!b) return toast('No baked audio yet. Bake a poem first.');
    if (!title.value && poemById.get(b.poemId)) title.value = poemLabel(poemById.get(b.poemId));
    if (b.poemId) poemSel.value = b.poemId;
    await setSource({ kind: 'audio', blob: b.blob, mime: b.mime || b.blob.type, duration: b.duration, name: 'bake.' + extFor(b.mime) });
  };
  const useFile = async (kind) => {
    const file = await pickFile(kind === 'video' ? 'video/mp4' : 'audio/*');
    if (!file) return;
    const problem = await checkSource(file, kind);
    if (problem) return toast(problem);
    await setSource({ kind, blob: file, mime: file.type || (kind === 'video' ? 'video/mp4' : 'audio/mpeg'), duration: await probeDuration(file), name: file.name });
  };
  const sourcePanel = h('div', { class: 'panel' }, h('h3', {}, '1. What to publish'),
    h('div', { class: 'seg' },
      h('button', { class: 'btn', onclick: async () => { bakeSel.hidden = !baked.length; await useBake(baked.find((b) => b.id === bakeSel.value) || baked[0]); } }, 'Baked poem'),
      h('button', { class: 'btn', onclick: () => useFile('audio') }, 'Audio file'),
      h('button', { class: 'btn', onclick: () => useFile('video') }, 'Video file')),
    bakeSel, srcInfo);
  bakeSel.onchange = () => useBake(baked.find((b) => b.id === bakeSel.value));

  const thumbPanel = h('div', { class: 'panel' }, h('h3', {}, '2. Thumbnail'),
    h('p', { class: 'muted small' }, 'A video gives a frame from its start; pick another moment or upload an image. An audio item gets its thumbnail when its video version is added on the item page.'),
    preview,
    h('div', { class: 'seg' }, h('button', {
      class: 'btn', type: 'button',
      onclick: async () => {
        const r = await pickThumbnail({ video: src?.kind === 'video' ? src.blob : null, current: thumb });
        if (r) showThumb(r.blob, r.kind);
      },
    }, 'Choose thumbnail')));

  const save = h('button', {
    class: 'btn primary wide',
    onclick: async () => {
      if (!src) return toast('Choose what to publish first.');
      if (!title.value.trim()) return toast('Give it a title.');
      save.disabled = true;
      try {
        const t = now();
        // A video also gets its audio version, taken out of the file without re-encoding.
        const alt = src.kind === 'video' ? await audioOfVideo(id, src.blob) : {};
        await db.items.put({
          id, kind: src.kind, poemId: poemSel.value || null, title: title.value.trim(), description: desc.value.trim(),
          poemTitle: '', poemStanzas: [], mime: src.mime, duration: src.duration,
          mediaKey: `items/${id}.${extFor(src.mime, src.name)}`, thumbKey: thumb ? `thumbs/${id}.jpg` : null,
          publicMediaKey: null, publicThumbKey: null, status: 'draft', publishedAt: null,
          commentsEnabled: comments.checked, reactionsEnabled: reactions.checked,
          createdAt: t, updatedAt: t, dirty: 1, remote: 0, blob: src.blob, thumbBlob: thumb || undefined, mediaPending: 1, thumbPending: thumb ? 1 : 0,
          thumbKind: thumb ? thumbKind : null, needsRepublish: 0, allowDownload: allowDl.checked, tagIds: [], ...alt,
        });
        syncSoon();
        toast('Draft saved. It uploads when you are online.');
        nav.open(id);
      } catch (e) { toast('Could not save: ' + (e.message || e)); save.disabled = false; }
    },
  }, 'Save draft');

  root.append(h('h2', {}, 'New item'), sourcePanel, thumbPanel, details, save);
  if (prefill.bakeId) { const b = baked.find((x) => x.id === prefill.bakeId); if (b) { bakeSel.value = b.id; bakeSel.hidden = false; await useBake(b); } }
  return root;
}

/* ---------- one screen of the item page ---------- */
// The thumbnail with play. An audio screen has a seek bar; a video plays in place.
// playable false = the greyed-out screen of a version that is not made yet; overlay says what to do.
function screenPlayer({ kind, getBlob, duration, playable, overlay = [], onPlay }) {
  const wrap = h('div', { class: 'cover-wrap' + (playable ? '' : ' off') });
  const img = h('img', { class: 'cover', alt: kind === 'video' ? 'Video screen' : 'Audio screen' });
  const ph = h('div', { class: 'cover ph' });
  let video = null; let audio = null; let mediaUrl = null; let seeking = false;
  const setThumb = (url) => {
    if (video) { if (url) video.poster = url; return; }
    if (url) { img.src = url; if (!img.isConnected) wrap.prepend(img); ph.remove(); } else { img.remove(); if (!ph.isConnected) wrap.prepend(ph); }
  };
  const pause = () => { audio?.pause(); video?.pause(); };
  const dispose = () => { pause(); if (mediaUrl) URL.revokeObjectURL(mediaUrl); };
  if (!playable) {
    wrap.append(h('div', { class: 'cover-off' }, overlay));
    return { el: wrap, setThumb, pause, dispose };
  }
  const playBtn = h('button', { class: 'cover-play', type: 'button', 'aria-label': 'Play' }, playIcon(26));
  wrap.append(playBtn);
  const cur = h('span', {}, '0:00');
  const tot = h('span', {}, fmtDur(duration));
  const seek = h('input', { type: 'range', min: 0, max: 1000, value: 0, step: 1, 'aria-label': 'Seek' });
  if (kind !== 'video') wrap.append(h('div', { class: 'cover-bar' }, cur, seek, tot));
  const lenOf = () => (audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration || 0);
  seek.oninput = () => { seeking = true; cur.textContent = fmtDur((seek.value / 1000) * lenOf()); };
  seek.onchange = () => { if (audio) audio.currentTime = (seek.value / 1000) * lenOf(); seeking = false; };
  playBtn.onclick = async () => {
    if (kind === 'video') {
      if (mediaUrl) return;
      playBtn.disabled = true;
      const blob = await getBlob();
      playBtn.disabled = false;
      if (!blob) return toast('Not on this device yet. Connect to the internet to download it.');
      mediaUrl = URL.createObjectURL(blob);
      const v = h('video', { class: 'cover', controls: true, playsinline: true });
      const poster = img.src;
      if (poster) v.poster = poster;
      v.src = mediaUrl;
      v.onplay = () => onPlay?.();
      video = v;
      wrap.replaceChildren(v);
      v.play().catch(() => {});
      return;
    }
    if (audio) { if (audio.paused) audio.play().catch(() => {}); else audio.pause(); return; }
    playBtn.disabled = true;
    const blob = await getBlob();
    playBtn.disabled = false;
    if (!blob) return toast('Not on this device yet. Connect to the internet to download it.');
    mediaUrl = URL.createObjectURL(blob);
    audio = new Audio(mediaUrl);
    audio.onplay = () => { playBtn.replaceChildren(pauseIcon(26)); onPlay?.(); };
    audio.onpause = () => playBtn.replaceChildren(playIcon(26));
    audio.onended = () => { playBtn.replaceChildren(playIcon(26)); seek.value = 0; cur.textContent = '0:00'; };
    audio.ontimeupdate = () => {
      if (seeking) return;
      const len = lenOf();
      cur.textContent = fmtDur(audio.currentTime);
      if (len) seek.value = Math.min(1000, Math.round((audio.currentTime / len) * 1000));
    };
    audio.onerror = () => toast('This audio could not be played.');
    audio.play().catch(() => {});
  };
  return { el: wrap, setThumb, pause, dispose };
}

/* ---------- saved item: the page for one item ---------- */
// Reads like the public poem page: title, picture with play, when it went out, description, the numbers
// (read only), share. Only the title and description are edited here, each with its pen.
async function existingView(first, nav) {
  const id = first.id;
  let item = first;
  const root = h('section', { class: 'view item-page' });
  const disposers = [];
  root._dispose = () => disposers.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
  // Node.replaceChildren turns null into the text "null", so empty slots are dropped first.
  const put = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  const penBtn = (label, onclick) => h('button', { class: 'iconbtn accent', type: 'button', 'aria-label': label, onclick }, pencilIcon(18));
  const published = () => item.status === 'published';
  const fromYt = () => ytOnly(item);   // plays from YouTube: no file of its own, so no file actions

  /* title */
  const titleText = h('h2', { class: 'item-title' });
  const titleBox = h('div', { class: 'edit-row' });
  const showTitle = () => {
    titleText.textContent = item.title || 'Untitled';
    titleBox.classList.remove('editing');
    put(titleBox, titleText, penBtn('Edit title', editTitle));
  };
  async function changeTitle(t) {
    // The thumbnail is a picture, so a new title never changes it.
    await db.items.update(id, { title: t, updatedAt: now(), dirty: 1 });
    item = await db.items.get(id);
    syncSoon();
    showTitle();
    paintStatus();
    paintActions();
    toast('Saved.');
  }
  function editTitle() {
    const input = h('input', { value: item.title || '', 'aria-label': 'Title', maxlength: 120 });
    const save = h('button', { class: 'btn small primary', type: 'button' }, 'Save');
    const cancel = h('button', { class: 'btn small', type: 'button', onclick: showTitle }, 'Cancel');
    const go = async () => {
      const t = input.value.trim();
      if (!t) return toast('Give it a title.');
      if (t === (item.title || '')) return showTitle();
      save.disabled = true;
      try { await changeTitle(t); } catch (e) { toast(e.message || String(e)); save.disabled = false; }
    };
    save.onclick = go;
    input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    titleBox.classList.add('editing');
    put(titleBox, h('div', { class: 'edit-form' }, input, h('div', { class: 'row' }, save, cancel)));
    input.focus();
    input.select();
  }

  /* one Edit form for the title, the description and the thumbnail (the pens below still work too) */
  function openEdit() {
    const ti = h('input', { value: item.title || '', 'aria-label': 'Title', maxlength: 120 });
    const ta = h('textarea', { rows: 5, 'aria-label': 'Description', placeholder: 'Short description (optional)', maxlength: 1000 });
    ta.value = item.description || '';
    const save = h('button', { class: 'btn primary', type: 'button' }, 'Save');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const thumbBtn = h('button', { class: 'btn', type: 'button', onclick: () => editThumb() }, 'Change thumbnail');
    const m = openModal(h('h3', {}, 'Edit'),
      h('label', {}, h('span', { class: 'muted small' }, 'Title'), ti),
      h('label', {}, h('span', { class: 'muted small' }, 'Description'), ta),
      fromYt() ? null : h('div', { class: 'row' }, thumbBtn),
      h('div', { class: 'row' }, h('span', { class: 'grow' }), cancel, save));
    cancel.onclick = () => m.close();
    save.onclick = async () => {
      const t = ti.value.trim();
      const d = ta.value.trim();
      if (!t) return toast('Give it a title.');
      save.disabled = true;
      try {
        if (d !== (item.description || '')) {
          await db.items.update(id, { description: d, updatedAt: now(), dirty: 1 });
          item = await db.items.get(id);
          syncSoon();
          paintDesc();
        }
        if (t !== (item.title || '')) await changeTitle(t); else { paintStatus(); toast('Saved.'); }
        m.close();
      } catch (e) { toast(e.message || String(e)); save.disabled = false; }
    };
    ti.focus();
  }

  /* the thumbnail, shared by both screens */
  const players = [];   // every screen on the page shows the thumbnail
  let thumbUrl = null;
  function setThumb() {
    const old = thumbUrl;
    thumbUrl = item.thumbBlob ? URL.createObjectURL(item.thumbBlob) : null;
    players.forEach((p) => p.setThumb(thumbUrl));
    if (old) URL.revokeObjectURL(old);
  }
  if (!item.thumbBlob && item.thumbKey && navigator.onLine) {
    fetchMedia(item.thumbKey).then(async (b) => { await db.items.update(id, { thumbBlob: b }); item = await db.items.get(id); setThumb(); }).catch(() => {});
  }
  async function editThumb() {
    // the frames come from the video version, whichever file it is (the item's own, or the second version of an audio item)
    const hasVid = item.kind === 'video' || (item.kind === 'audio' && !!item.altKey);
    const video = !hasVid ? null : item.kind === 'video' ? await getPrimaryBlob() : await getAltBlob();
    if (hasVid && !video) toast('The video is not on this device yet, so frames cannot be picked. Connect to the internet, or upload an image.');
    const r = await pickThumbnail({ video, youtubeId: item.youtubeId || null, current: item.thumbBlob || null, portrait: !!item.isReel });
    if (!r) return;
    await db.items.update(id, { thumbKey: item.thumbKey || `thumbs/${id}.jpg`, thumbBlob: r.blob, thumbPending: 1, thumbKind: r.kind, updatedAt: now(), dirty: 1, ...(published() ? { needsRepublish: 1 } : {}) });
    item = await db.items.get(id);
    syncSoon();
    setThumb();
    paintStatus();
    paintActions();
    toast(published() ? 'Saved. Press Update to show it on the public page.' : 'Thumbnail saved.');
  }
  const getPrimaryBlob = async () => {
    const row = await db.items.get(id);
    if (row?.blob) return row.blob;
    try { const b = await fetchMedia(row.mediaKey); await db.items.update(id, { blob: b }); return b; } catch { return null; }
  };
  const getAltBlob = async () => {
    const row = await db.items.get(id);
    if (row?.altBlob) return row.altBlob;
    if (!row?.altKey) return null;
    try { const b = await fetchMedia(row.altKey); await db.items.update(id, { altBlob: b }); return b; } catch { return null; }
  };
  disposers.push(() => { players.forEach((p) => p.dispose()); if (thumbUrl) URL.revokeObjectURL(thumbUrl); });

  /* when it went out */
  const status = h('div', { class: 'sub' });
  function paintStatus() {
    status.className = 'sub' + (published() ? ' ok' : '');
    status.textContent = published()
      ? `Published · ${fmtAgo(item.publishedAt || item.updatedAt)}`
      : `${STATUS[item.status] || item.status} · edited ${fmtAgo(item.updatedAt)}`;
  }
  const clock = setInterval(() => { if (root.isConnected) paintStatus(); }, 30000);
  disposers.push(() => clearInterval(clock));

  /* description: one line with "more...", opens to the whole text */
  let open = false;
  const descP = h('p', { class: 'desc' });
  const more = h('button', { class: 'linkbtn', type: 'button', onclick: () => { open = !open; paintDesc(); } });
  const descBox = h('div', { class: 'edit-row' });
  function paintDesc() {
    const d = item.description || '';
    descBox.classList.remove('editing');
    descP.className = d ? 'desc' + (open ? '' : ' clamp') : 'desc muted';
    descP.textContent = d || 'No description yet.';
    more.hidden = !d || !(open || d.length > 40 || d.includes('\n'));
    more.textContent = open ? 'less' : 'more...';
    put(descBox, h('div', { class: 'grow' }, descP, more), penBtn('Edit description', editDesc));
  }
  function editDesc() {
    const ta = h('textarea', { rows: 4, 'aria-label': 'Description', placeholder: 'Short description (optional)', maxlength: 1000 });
    ta.value = item.description || '';
    const save = h('button', { class: 'btn small primary', type: 'button' }, 'Save');
    save.onclick = async () => {
      save.disabled = true;
      try {
        await db.items.update(id, { description: ta.value.trim(), updatedAt: now(), dirty: 1 });
        item = await db.items.get(id);
        syncSoon();
        paintDesc();
        paintStatus();
        toast('Saved.');
      } catch (e) { toast(e.message || String(e)); save.disabled = false; }
    };
    descBox.classList.add('editing');
    put(descBox, h('div', { class: 'edit-form' }, ta, h('div', { class: 'row' }, save, h('button', { class: 'btn small', type: 'button', onclick: paintDesc }, 'Cancel'))));
    ta.focus();
  }

  /* numbers (read only) and share */
  const numbers = statsEl(counterCache.get(id), item.isReel);
  const statRow = h('div', { class: 'statrow' }, numbers, h('span', { class: 'grow' }),
    h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Copy link', onclick: () => copyLink(id) }, shareIcon(22)));
  const commentsBox = h('div', { class: 'panel', hidden: true });

  /* publishing progress (it carries on if you leave the page) */
  const progressSlot = h('div', {});
  const uploads = uploadsPanel({ match: (table, r) => table === 'items' && r.id === id });
  let job = jobFor(id);
  let busy = isBusy(id);
  const pLabel = h('span', { class: 'grow' }, job?.label || '');
  const pPct = h('strong', {}, (job?.pct || 0) + '%');
  const pBar = h('progress', { max: 100, value: job?.pct || 0 });
  function paintProgress() {
    job = jobFor(id);
    busy = isBusy(id);
    pLabel.textContent = job?.label || '';
    pPct.textContent = (job?.pct || 0) + '%';
    pBar.value = job?.pct || 0;
    put(progressSlot,
      busy ? h('div', { class: 'panel' }, h('h3', {}, 'Publishing'), h('div', { class: 'row' }, pLabel, pPct), pBar,
        h('p', { class: 'muted small' }, 'This keeps going in the background. You can leave this page.')) : null,
      !busy && !item.op && (job?.state === 'error' || item.publishError) ? h('p', { class: 'error' }, 'Publishing failed: ' + (item.publishError || job.error)) : null);
  }

  /* the two screens: audio on the left, video on the right, the same size. A version not made yet is greyed out. */
  const isAudioItem = () => item.kind === 'audio';
  const screensBox = h('div', { class: 'screens' });
  const sceneBox = h('div', {});   // Screen settings card (audio items only)
  const wide = window.matchMedia('(min-width: 900px)').matches;
  // Tags: on a laptop every group is open, side by side; on a phone the groups fold and the list scrolls in its own box.
  // onChange runs when the saved tags are known and after each Save, so the Publishing checklist stays right.
  let actionsReady = false;   // the Publishing panel is built further down; tag changes repaint it once it exists
  const tagsBox = itemTagsPanel({ id, getItem: () => item, wide, onChange: () => { if (actionsReady) paintActions(); } });
  // Leaving the page with ticked tags that are not saved asks first (app.js reads _leaveGuard).
  root._leaveGuard = {
    ask: () => (tagsBox.hasPending?.() ? 'Some ticked tags are not saved yet. Leave without saving them?' : ''),
    discard: () => tagsBox.discard?.(),
  };
  const beforeUnload = (e) => { if (tagsBox.hasPending?.()) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);
  disposers.push(() => window.removeEventListener('beforeunload', beforeUnload));
  const sig = () => JSON.stringify([item.altKey, item.altDuration, item.altPending, !!item.scene, item.duration, item.youtubeId || null]);
  let shown = '';
  async function altChanged() {
    item = await db.items.get(id);
    if (sig() !== shown) paintScreens();   // the screens are only redrawn when a version changed, so playing is not interrupted
    paintScene();
    paintActions();
  }
  function paintScene() {
    if (item.kind !== 'audio') { sceneBox.replaceChildren(); return; }
    put(sceneBox, scenePanel({ id, item, db, now, syncSoon, fetchMedia, putAlt, changed: altChanged }));
  }
  const runVersion = async (fn, btn) => {
    if (btn) btn.disabled = true;
    try { const problem = await fn(); if (problem) toast(problem); else await altChanged(); } catch (e) { toast(e.message || String(e)); }
    finally { if (btn) btn.disabled = false; }
  };
  const uploadVersion = async () => {
    const file = await pickFile(isAudioItem() ? 'video/mp4' : 'audio/*');
    if (!file) return '';
    const problem = await setAltFile(id, file);
    if (!problem && isAudioItem() && item.duration && Math.abs((await probeDuration(file)) - item.duration) > 3) toast('This video is not the same length as the audio. It was added anyway.');
    return problem;
  };
  const goToSettings = () => {
    sceneBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    sceneBox.classList.add('flash');
    setTimeout(() => sceneBox.classList.remove('flash'), 1400);
  };
  // The optional YouTube link: pick a video from your YouTube list. Listeners get a "Watch on YouTube" button; nothing plays from it here.
  const pickYoutube = async () => {
    const others = await db.items.filter((x) => x.youtubeId && x.id !== id).toArray();
    pickYouTubeVideo({
      exclude: others.map((x) => x.youtubeId),
      onPick: (v) => runVersion(async () => {
        const problem = await linkYoutube(id, v.id);
        if (!problem) toast(published() ? 'Link saved. Press Update to put it on the public page.' : 'Link saved. Listeners get a Watch on YouTube button.');
        return problem;
      }),
    });
  };
  function paintScreens() {
    players.splice(0).forEach((p) => p.dispose());
    shown = sig();
    // The video screen when a YouTube video is linked: its picture (a tap opens it on YouTube), a menu and Open in YouTube Studio.
    const youtubeScreen = () => {
      const vid = item.youtubeId;
      const dots = h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Video options' }, dotsIcon(20));
      if (!fromYt()) dots.onclick = () => popMenu(dots, [
        { label: 'Pick another YouTube video', onclick: pickYoutube },
        { label: 'Replace with an MP4 file', onclick: () => runVersion(uploadVersion) },
        { label: 'Remove video', danger: true, onclick: () => runVersion(async () => { if (!confirm('Remove the linked YouTube video from this item? The video stays on YouTube.')) return ''; await unlinkYoutube(id); return ''; }) },
      ]);
      const th = h('button', { class: 'btn small', type: 'button', onclick: editThumb }, 'Edit thumbnail');
      const studio = h('button', { class: 'btn small', type: 'button', onclick: () => window.open(youtubeStudioUrl(vid), '_blank', 'noopener') }, 'Open in YouTube Studio');
      return h('div', { class: 'screen' },
        h('div', { class: 'screen-head' }, h('strong', {}, 'Video'), h('span', { class: 'sub grow' }, 'YouTube · youtu.be/' + vid), fromYt() ? null : h('div', { class: 'menuwrap' }, dots)),
        h('a', { class: 'yt-screen', href: `https://youtu.be/${encodeURIComponent(vid)}`, target: '_blank', rel: 'noopener', 'aria-label': 'Open this video on YouTube' },
          h('img', { src: youtubeThumbUrl(vid), alt: '' }), h('span', { class: 'yt-play', 'aria-hidden': 'true' }, '▶')),
        h('div', { class: 'row screen-btns' }, studio, fromYt() ? null : th));
    };
    const screen = (which) => {
      if (fromYt()) {
        if (which === 'video') return youtubeScreen();
        const up = h('button', { class: 'btn small primary', type: 'button' }, 'Upload an audio file');
        up.onclick = async () => {
          const file = await pickFile('audio/*');
          if (!file) return;
          up.disabled = true;
          try {
            const problem = await addAudioToYoutubePost(id, file);
            if (problem) { toast(problem); up.disabled = false; return; }
            toast('Audio added. Press Update to put it on the public page.');
            nav.refresh();
          } catch (e) { toast(e.message || String(e)); up.disabled = false; }
        };
        return h('div', { class: 'screen off' },
          h('div', { class: 'screen-head' }, h('strong', {}, 'Audio'), h('span', { class: 'sub grow' }, 'Not made yet')),
          h('div', { class: 'cover-wrap off' }, h('div', { class: 'cover ph' }),
            h('div', { class: 'cover-off' }, up, h('p', { class: 'small' }, 'The video stays on YouTube. The audio is saved here, so it can be downloaded when you allow it.'))),
          h('div', { class: 'row screen-btns' }, h('button', { class: 'btn small', type: 'button', disabled: true }, 'Download')));
      }
      const mine = item.kind === which;
      const exists = mine || !!item.altKey;
      const label = which === 'audio' ? 'Audio' : 'Video';
      const dur = mine ? item.duration : item.altDuration;
      const size = mine ? item.blob?.size : item.altBlob?.size;
      const meta = exists ? [dur ? fmtDur(dur) : '', size ? fmtSize(size) : ''].filter(Boolean).join(' · ') : 'Not made yet';

      // what shows on the greyed-out screen
      let overlay = [];
      if (!exists && which === 'video') {
        overlay = [
          h('button', { class: 'btn small primary', type: 'button', onclick: () => runVersion(uploadVersion) }, 'Upload an MP4 file'),
          h('p', { class: 'small' }, 'Make the video elsewhere, with or without lyrics, then upload it here. Up to 12 minutes and 600 MB.')];
      } else if (!exists) {
        const take = h('button', { class: 'btn small primary', type: 'button' }, 'Take the audio from the video');
        take.onclick = () => runVersion(() => makeAudioVersion(id), take);
        overlay = [take, h('button', { class: 'linkbtn', type: 'button', onclick: () => runVersion(uploadVersion) }, 'or upload an audio file')];
      }
      const p = screenPlayer({
        kind: which, getBlob: mine ? getPrimaryBlob : getAltBlob, duration: dur, playable: exists, overlay,
        onPlay: () => players.forEach((x) => { if (x !== p) x.pause(); }),
      });
      players.push(p);

      // the corner: the pen opens Screen settings; the dots hold Replace and Remove
      const corner = [];
      if (which === 'audio' && isAudioItem()) corner.push(h('button', { class: 'iconbtn accent', type: 'button', 'aria-label': 'Screen settings', onclick: goToSettings }, pencilIcon(18)));
      if (mine && exists) {
        // the item's own file can be replaced too (a wrong upload); the file chosen goes live only after Update, and Undo changes brings the old one back
        const dots = h('button', { class: 'iconbtn', type: 'button', 'aria-label': `${label} options` }, dotsIcon(20));
        dots.onclick = () => popMenu(dots, [{ label: `Replace ${label.toLowerCase()} file`, onclick: async () => {
          const file = await pickFile(item.kind === 'video' ? 'video/mp4' : 'audio/*');
          if (!file) return;
          try {
            const problem = await replaceMainFile(id, file);
            if (problem) return toast(problem);
            toast(published() ? 'File replaced. Press Update to put it on the public page, or Undo changes.' : 'File replaced.');
            nav.refresh();
          } catch (e) { toast(e.message || String(e)); }
        } }]);
        corner.push(h('div', { class: 'menuwrap' }, dots));
      }
      if (!mine && exists) {
        const dots = h('button', { class: 'iconbtn', type: 'button', 'aria-label': `${label} version options` }, dotsIcon(20));
        const items = [];
        items.push({ label: which === 'video' ? 'Replace with an MP4 file' : 'Replace with an audio file', onclick: () => runVersion(uploadVersion) });
        items.push({ label: `Remove ${label.toLowerCase()} version`, danger: true, onclick: () => runVersion(async () => { if (!confirm(`Remove the ${label.toLowerCase()} version?`)) return ''; await removeAlt(id); return ''; }) });
        dots.onclick = () => popMenu(dots, items);
        corner.push(h('div', { class: 'menuwrap' }, dots));
      }

      const dl = h('button', { class: 'btn small', type: 'button', disabled: !exists, onclick: async () => { try { await downloadItem(id, !mine); } catch (e) { toast(e.message || String(e)); } } }, 'Download');
      const th = h('button', { class: 'btn small', type: 'button', disabled: !exists, onclick: editThumb }, 'Edit thumbnail');
      return h('div', { class: 'screen' + (exists ? '' : ' off') },
        h('div', { class: 'screen-head' }, h('strong', {}, label), h('span', { class: 'sub grow' }, meta), corner),
        p.el,
        h('div', { class: 'row screen-btns' }, dl, th));
    };
    screensBox.classList.toggle('reel', !!item.isReel);      // a reel has one tall video screen and no audio
    put(screensBox, item.isReel ? null : screen('audio'), screen('video'));
    if (thumbUrl) players.forEach((x) => x.setThumb(thumbUrl));
  }

  /* actions */
  const actions = h('div', { class: 'panel' });
  const danger = h('div', { class: 'danger-zone' });
  const guarded = (fn) => async () => {
    [actions, danger].forEach((el) => el.querySelectorAll('button').forEach((b) => { b.disabled = true; }));
    try { await fn(); } catch (e) { toast(e.message || String(e)); }
    finally { nav.refresh(); }
  };
  const flag = (label, key) => {
    const cb = h('input', { type: 'checkbox', checked: item[key] !== false });
    cb.onchange = async () => {
      await db.items.update(id, { [key]: cb.checked, updatedAt: now(), dirty: 1 });
      item = await db.items.get(id);
      syncSoon();
      toast('Saved.');
    };
    return h('label', { class: 'row check' }, cb, h('span', {}, label));
  };
  // Lyrics are only in the video version, so the switch needs one. It adds the locked Lyrics tag by itself.
  const hasVideo = () => item.kind === 'video' || !!item.altKey;
  function lyricsFlag() {
    const cb = h('input', { type: 'checkbox', checked: hasVideo() && !!item.lyricsAvailable, disabled: !hasVideo() });
    cb.onchange = async () => {
      await db.items.update(id, { lyricsAvailable: cb.checked, updatedAt: now(), dirty: 1 });
      item = await db.items.get(id);
      syncSoon();
      tagsBox.repaint?.();
      toast('Saved.');
    };
    return [h('label', { class: 'row check' }, cb, h('span', {}, 'Lyrics available (in the video)')),
      hasVideo() ? null : h('p', { class: 'muted small' }, 'Upload a video version first. Lyrics only exist in the video, and listeners who watch see them.')];
  }
  function youtubeRow() {
    if (fromYt()) return null;
    const vid = item.youtubeId;
    return h('div', { class: 'stack' },
      h('p', { class: 'muted small' }, vid ? `Watch on YouTube link: youtu.be/${vid}` : 'Optional: add a YouTube link. Listeners get a Watch on YouTube button; the video does not play in the app.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', type: 'button', onclick: pickYoutube }, vid ? 'Change link' : 'Add YouTube link'),
        vid ? h('button', { class: 'btn small', type: 'button', onclick: () => runVersion(async () => { await unlinkYoutube(id); return ''; }) }, 'Remove link') : null));
  }
  // What Publish and Update still need, as a short checklist. Hidden when everything is there.
  function readiness() {
    if (fromYt()) return null;
    const miss = missingForPublish(item);
    const tagN = tagsBox.savedCount?.();          // null while the tags are not known yet
    const rows = [...(item.isReel ? [] : [['audio', 'Audio version']]), ['video', 'Video version'], ['thumbnail', 'Thumbnail']].map(([k, l]) => [l, !miss.includes(k)]);
    rows.push(['At least one tag', tagN == null ? null : tagN > 0]);
    if (rows.every(([, ok]) => ok !== false)) return null;
    return h('div', { class: 'ready' },
      h('p', { class: 'small' }, published() ? 'Needed before Update:' : 'Needed before Publish:'),
      h('ul', { class: 'ready-list' }, rows.map(([l, ok]) => h('li', { class: ok ? 'ok' : ok === false ? 'no' : '' }, h('span', { 'aria-hidden': 'true' }, ok ? '✓' : ok === false ? '✗' : '…'), ' ', l))));
  }
  function paintActions() {
    if (item.op) {
      put(actions, h('h3', {}, 'Publishing'), h('p', { class: item.opError ? 'error' : 'muted' }, opText(item)), h('div', { class: 'row' }, opButtons(item)));
      put(danger);
      return;
    }
    const go = async () => {
      item = await db.items.get(id);
      const missing = publishProblem(item);
      if (missing) { toast(missing); screensBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); return; }
      if (tagsBox.hasPending?.() && !(await tagsBox.flush())) { tagsBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); return; }
      const tags = await itemTagIds(id);
      if (tags && !tags.length) { toast('Add at least one tag first. Tags are on this page.'); tagsBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); return; }
      requestPublish(id, item.title);
      toast(navigator.onLine ? 'Publishing in the background. You can leave this page.' : 'Saved. It will publish when you are back online.');
    };
    const buttons = [];
    if (!fromYt() && !published()) buttons.push(h('button', { class: 'btn primary', type: 'button', onclick: guarded(async () => go()) }, 'Publish'));
    if (!fromYt() && published() && item.needsRepublish) buttons.push(h('button', { class: 'btn primary', type: 'button', onclick: guarded(async () => go()) }, 'Update'));
    if (published() && item.needsRepublish && item.baseline) buttons.push(h('button', { class: 'btn', type: 'button', onclick: guarded(async () => {
      if (!confirm('Undo the changes that are not on the public page yet?\nFiles, thumbnail and screen settings go back to what is public now. Title, description and the switches below are not touched.')) return;
      const problem = await undoChanges(id);
      toast(problem || 'Changes undone.');
    }) }, 'Undo changes'));
    if (!fromYt() && published()) buttons.push(h('button', { class: 'btn', type: 'button', onclick: guarded(async () => { await unpublishFlow(id); }) }, 'Unpublish'));
    put(actions,
      h('h3', {}, 'Publishing'),
      flag('Allow comments', 'commentsEnabled'),
      flag('Allow reactions', 'reactionsEnabled'),
      flag('Allow download', 'allowDownload'),
      lyricsFlag(),
      youtubeRow(),
      readiness(),
      published() && item.needsRepublish ? h('p', { class: 'muted small' }, 'Something changed (thumbnail or a version). Update to show it on the public page.') : null,
      busy ? null : h('div', { class: 'stack' }, buttons));
    put(danger, h('button', { class: 'btn small danger', type: 'button', onclick: guarded(async () => { if (await deleteFlow(id)) nav.back(); }) }, 'Delete this item'));
  }

  /* put the page together */
  showTitle();
  paintStatus();
  paintDesc();
  paintProgress();
  paintScreens();
  paintScene();
  paintActions();
  actionsReady = true;
  setThumb();
  const toolbar = h('div', { class: 'toolbar' }, h('button', { class: 'btn small', type: 'button', onclick: () => nav.back() }, '← Posts'),
    h('button', { class: 'btn small primary', type: 'button', onclick: openEdit }, 'Edit'));
  if (wide) {
    // Laptop: two columns, 2 to 1. The audio and video screens, the description and the tags (groups side by side) on the
    // left; publishing, the comments (scrolling in their own box), screen settings and delete on the right.
    // Phones keep the single column below.
    root.classList.add('item-wide');
    put(root, toolbar,
      h('div', { class: 'ip-grid' },
        h('div', { class: 'ip-main' }, titleBox, status, screensBox, descBox, published() ? statRow : null, tagsBox),
        h('div', { class: 'ip-side' }, progressSlot, uploads, actions, commentsBox, sceneBox, danger)));
  } else {
    put(root,
      toolbar,
      titleBox, status, screensBox, descBox,
      published() ? statRow : null,
      progressSlot, uploads, tagsBox, sceneBox, actions, danger, commentsBox);
  }

  // an unpublish or delete that finished (or changed) while this page is open
  const onOps = async () => {
    if (!root.isConnected) return;
    if (await db.items.get(id)) nav.refresh(); else nav.back();
  };
  window.addEventListener('ops-changed', onOps);
  disposers.push(() => window.removeEventListener('ops-changed', onOps));

  disposers.push(onPublishJobs((j) => {
    if (j.id !== id || !root.isConnected) return;
    if (j.state === 'done' || j.state === 'error' || !busy) return nav.refresh();
    paintProgress();
  }));

  if (editNext === id) { editNext = null; setTimeout(openEdit, 0); }
  if (published()) loadNumbers();
  async function loadNumbers() {
    if (!navigator.onLine) return;
    try {
      const [, cm] = await Promise.all([
        loadCounters(),
        sb.from('comments').select('*').eq('item_id', id).order('created_at', { ascending: false }).limit(100),
      ]);
      numbers.paint(counterCache.get(id));
      if (cm.error) throw cm.error;
      showComments(cm.data || []);
    } catch { /* the numbers stay as they were */ }
  }
  // Moderation stays here, because comments are only made on the public page. The panel shows only when there are comments.
  function showComments(list) {
    commentsBox.hidden = !list.length;
    if (!list.length) return;
    const run = (label, fn, cls = '') => h('button', { class: 'btn small ' + cls, type: 'button', onclick: async () => { const { error } = await fn(); if (error) toast(error.message); else loadNumbers(); } }, label);
    put(commentsBox,
      h('h3', {}, `Comments (${list.length})`),
      // the list scrolls inside this box, so many comments never make the page longer
      h('div', { class: 'cm-scroll' }, h('ul', { class: 'list' }, list.map((x) => h('li', { class: 'item col' },
        h('div', {}, h('strong', {}, x.nickname), h('span', { class: 'sub' }, ` ${fmtDate(x.created_at)}${x.hidden ? ', hidden' : ''}`)),
        h('div', {}, x.body),
        h('div', { class: 'seg' },
          run(x.hidden ? 'Show' : 'Hide', () => sb.from('comments').update({ hidden: !x.hidden }).eq('id', x.id)),
          run('Delete', () => sb.from('comments').delete().eq('id', x.id), 'danger'),
          run('Block viewer', () => sb.from('viewer_profiles').upsert({ user_id: x.user_id, nickname: x.nickname, blocked: true }), 'danger')))))));
  }
  return root;
}