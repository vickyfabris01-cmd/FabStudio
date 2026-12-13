// FabStudio: private, offline-first poetry workspace.
// Tabs: Studio (bake, upload, publish), Poems (write, record, background tune), Settings.
import { db, uid, now } from './db.js';
import * as auth from './auth.js';
import { syncNow, syncSoon, startSyncLoop, getSyncState, getBlob } from './sync.js';
import { startCapture, recoverOrphans, isRecording } from './recorder.js';
import { h, fmtDur, fmtSize, fmtDate, extFor, toast, probeDuration, playButton, fileChip, popMenu, openModal, micIcon, dotsIcon, stopIcon, pencilIcon, tabIcon } from './ui.js';
import { publishListView, itemView } from './publish.js';
import { uploadsPanel, onTransfers, overall } from './transfers.js';
import { startOps } from './ops.js';
import { loadCatalog } from './tags.js';
import { checkFiles, removeLeftovers } from './api.js';
import { bakerView, openBakeModal } from './baker.js';
import { liveListView, liveConsoleView } from './live.js';
import { homeView } from './home.js';
import { pickThumbnail } from './thumb-picker.js';
import { putHero } from './api.js';
import { sb } from '../../shared/supabase.js';
import { CONFIG } from '../../shared/config.js';
import { performanceView } from './performance.js';
import { engine } from './live-engine.js';
import { folderSupported, listFolders, addFolder, removeFolder, folderAllowed } from './console/myaudio.js';
import { tagsSettingsPanel } from './tags-panel.js';
import { suggestPanel } from './suggest-panel.js';
import { mobileHomeView, moreView, row, group, subHeader, tagsListView, tagDetailView } from './mobile.js';

const app = document.getElementById('app');
// Redesign (2026-12): tablets and laptops (700px and wider) get a sidebar: Home, Poems, Bake, Live, then Posts,
// Performance, Site and Settings. On a phone the bottom nav has four items: Poems, Home, Posts and More
// (More holds Bake, Live, Performance and Settings).
const wide = window.matchMedia('(min-width: 700px)');
const isLaptop = () => wide.matches;
const state = { tab: 'home', poemId: null, itemId: null, prefill: {}, bake: null, liveId: null, sub: null };
const MORE_TABS = ['live', 'performance', 'settings'];   // pages that live inside More on a phone
let viewToken = 0;
let editorFlush = null;
let disposeView = null;
// The open screen can ask before it is left (the item page does, when ticked tags are not saved): { ask() -> text, discard() }
let leaveGuard = null;
function mayLeave() {
  const msg = leaveGuard?.ask?.();
  if (!msg) return true;
  if (!window.confirm(msg)) return false;
  try { leaveGuard.discard?.(); } catch { /* nothing to drop */ }
  return true;
}
let paintPill = null;
let lastSeenSync = null;
let homeBtn = null;
let moreBtn = null;

const prefs = () => {
  try { return { raw: false, ...JSON.parse(localStorage.getItem('fabstudio.prefs') || '{}') }; }
  catch { return { raw: false }; }
};
const setPrefs = (p) => localStorage.setItem('fabstudio.prefs', JSON.stringify({ ...prefs(), ...p }));
const newest = (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt);
const firstLine = (p) => (p.stanzas?.[0] || '').split('\n')[0];
const poemName = (p) => p.title || firstLine(p) || 'Untitled';
const recordingName = (iso) => `Recording ${fmtDate(iso)}`;

// Deleting keeps a small tombstone so the deletion syncs; content and audio are removed.
async function softDelete(table, id) {
  await db[table].where('id').equals(id).modify((r) => {
    r.deletedAt = now(); r.updatedAt = now(); r.dirty = 1; r.blobPending = 0; delete r.blob;
    if (table === 'poems') { r.title = ''; r.stanzas = []; }
    if (table === 'tunes') { r.title = ''; r.rightsNote = ''; }
  });
  syncSoon();
}

// A poem goes with its recordings and baked audio. Items already in Studio stay.
async function deletePoem(id) {
  for (const b of await db.bakes.where('poemId').equals(id).toArray()) if (!b.deletedAt) await softDelete('bakes', b.id);
  for (const c of await db.captures.where('poemId').equals(id).toArray()) if (!c.deletedAt) await softDelete('captures', c.id);
  await softDelete('poems', id);
}

// Recordings made during a live belong to that live (its recap reads them). They are not poems, so they are
// never turned into one. The live sessions say which captures they are; the answer is kept for offline starts.
// Returns null when it cannot be known yet (offline and never fetched).
async function liveCaptureIds() {
  const KEY = 'fabstudio.livecaps';
  const ids = new Set();
  let known = false;
  try { const raw = localStorage.getItem(KEY); if (raw !== null) { known = true; JSON.parse(raw).forEach((x) => ids.add(x)); } } catch { /* start fresh */ }
  if (navigator.onLine) {
    try {
      const { data, error } = await sb.from('live_sessions').select('capture_id').not('capture_id', 'is', null);
      if (!error) {
        known = true;
        for (const r of data || []) ids.add(r.capture_id);
        localStorage.setItem(KEY, JSON.stringify([...ids]));
      }
    } catch { /* keep what is known */ }
  }
  return known ? ids : null;
}

// Earlier versions made an empty poem (no stanzas, titled "Recording <date>") from each live recording.
// Those are removed, and the recording goes back to belonging only to its live.
async function removeLiveRecordingPoems(liveIds) {
  if (!liveIds.size) return;
  const poems = (await db.poems.toArray()).filter((p) => !p.deletedAt && !(p.stanzas || []).length && !p.tuneId && (!(p.title || '').trim() || /^Recording /.test(p.title)));
  let n = 0;
  for (const p of poems) {
    const caps = (await db.captures.where('poemId').equals(p.id).toArray()).filter((c) => !c.deletedAt);
    if (!caps.length || !caps.every((c) => liveIds.has(c.id))) continue;
    if ((await db.bakes.where('poemId').equals(p.id).toArray()).some((b) => !b.deletedAt)) continue;
    for (const c of caps) await db.captures.update(c.id, { poemId: null, updatedAt: now(), dirty: 1 });
    await softDelete('poems', p.id);
    n++;
  }
  if (n) syncSoon();
}

// Recordings made before this layout (the old Ideas tab) get a poem each, so they are still reachable.
async function migrateLooseRecordings() {
  const liveIds = await liveCaptureIds();
  if (!liveIds) return;   // cannot tell live recordings apart yet; try again at the next start
  await removeLiveRecordingPoems(liveIds);
  const loose = (await db.captures.toArray()).filter((c) => !c.deletedAt && c.status === 'done' && !c.poemId && !liveIds.has(c.id));
  for (const c of loose) {
    const pid = uid();
    const t = now();
    await db.poems.put({ id: pid, title: recordingName(c.createdAt), stanzas: [], tuneId: null, tuneVolume: 0.5, createdAt: c.createdAt, updatedAt: t, dirty: 1 });
    await db.captures.update(c.id, { poemId: pid, updatedAt: t, dirty: 1 });
  }
  if (loose.length) syncSoon();
}


/* ---------- boot ---------- */
async function boot() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/studio/sw.js', { scope: '/studio/' }).catch((e) => console.warn('Service worker failed', e));
  }
  await recoverOrphans();
  if (!(await auth.ownerInfo())) return renderLogin();
  await migrateLooseRecordings();
  armHistory();
  renderShell();
  startSyncLoop();
  startOps();
  loadCatalog().catch(() => {});   // the tag list is kept on the device for when there is no internet
  backfillColumns();
}

function renderLogin() {
  const email = h('input', { type: 'email', autocomplete: 'username', placeholder: 'Email', required: true });
  const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Password', required: true });
  const err = h('p', { class: 'error', role: 'alert' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Sign in');
  const form = h('form', {
    class: 'login',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (!navigator.onLine) { err.textContent = 'The first sign-in needs internet.'; return; }
      btn.disabled = true;
      try { await auth.signIn(email.value.trim(), pw.value); await boot(); }
      catch (x) { err.textContent = x.message || 'Sign-in failed.'; btn.disabled = false; }
    },
  }, h('img', { class: 'login-mark', src: '/studio/icons/logo-full.png', alt: '', width: 220, height: 150 }), h('h1', {}, 'FabStudio'), h('p', { class: 'muted' }, 'Owner sign-in. After the first time, the app opens without internet.'), email, pw, err, btn);
  app.replaceChildren(h('div', { class: 'login-wrap' }, form));
}

function syncText(s) {
  const waiting = s.pending ? `, ${s.pending} waiting` : '';
  const pct = overall();
  if (pct != null && s.state !== 'offline') return `Uploading ${pct}%`;
  return { idle: s.pending ? `${s.pending} waiting` : 'Synced', syncing: 'Syncing…', uploading: 'Uploading…', offline: 'Offline' + waiting, auth: 'Sign in to sync', error: 'Sync problem' + waiting }[s.state] || '';
}

function renderShell() {
  const pill = h('button', { class: 'pill', onclick: () => {
    if (!getSyncState().pending && overall() == null) return goTab('settings');
    const m = openModal(h('h3', {}, 'Waiting to sync'), uploadsPanel(),
      h('p', { class: 'muted small' }, 'Keep the app open while files upload. After closing, they continue when you open it again.'),
      h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => syncNow({ pull: false }) }, 'Try now'),
        h('button', { class: 'btn', type: 'button', onclick: () => { m.close(); goTab('settings'); } }, 'Settings'),
        h('span', { class: 'grow' }), h('button', { class: 'btn primary', type: 'button', onclick: () => m.close() }, 'Close')));
  } });
  homeBtn = h('button', { class: 'homebtn', type: 'button', hidden: true, onclick: () => goTab('home') }, '‹ Home');
  moreBtn = h('button', { class: 'morebtn', type: 'button', hidden: true, onclick: () => { if (!backTo(MORE_ROOT)) goTab('more'); } }, '‹ More');
  // Phone bottom nav (Poems, Home, Posts, More) and the sidebar for tablets and laptops (CSS shows one set).
  const phoneTabs = [['poems', 'Poems'], ['home', 'Home'], ['studio', 'Posts'], ['more', 'More']];
  const sideTabs = [['group', 'CREATE'], ['home', 'Home'], ['poems', 'Poems'], ['bake', 'Bake'], ['live', 'Live'],
    ['group', 'MANAGE'], ['studio', 'Posts'], ['performance', 'Performance'], ['site', 'Site'], ['settings', 'Settings']];
  const tabBtn = ([k, l], cls) => (k === 'group'
    ? h('div', { class: 'side-grp' }, l)
    : h('button', { class: cls, 'data-tab': k, 'aria-label': l, type: 'button', onclick: () => goTab(k) }, tabIcon(k === 'studio' ? 'posts' : k), h('span', {}, l)));
  const brand = (cls) => h('span', { class: cls, role: 'img', 'aria-label': 'FabStudio', onclick: () => { if (isLaptop()) goTab('home'); } },
    h('img', { class: 'brand-mark', src: '/studio/icons/fs-mark.png', alt: '', width: 48, height: 26 }),
    h('img', { class: 'brand-word', src: '/studio/icons/wordmark.png', alt: '', width: 132, height: 20 }));
  app.replaceChildren(
    h('header', { class: 'bar' }, brand('brand'), homeBtn, moreBtn, h('button', { class: 'onair-pill', id: 'onair', hidden: true, onclick: () => openLive(engine.s.itemId) }, '● On air'), pill),
    h('main', { id: 'view' }),
    h('nav', { class: 'tabs' }, brand('brand side-brand'), phoneTabs.map((t) => tabBtn(t, 'tab-phone')), sideTabs.map((t) => tabBtn(t, 'tab-side'))),
  );
  if (paintPill) window.removeEventListener('sync-state', paintPill);
  paintPill = () => {
    const s = getSyncState();
    pill.textContent = syncText(s);
    pill.dataset.state = s.state;
    // Refresh list screens after a finished sync, unless the person is in the middle of something.
    if (s.state === 'idle' && s.last && s.last !== lastSeenSync) {
      lastSeenSync = s.last;
      const busy = state.poemId || state.itemId || state.bake || isRecording() || document.querySelector('.modal-back') || document.activeElement?.matches?.('select,input,textarea');
      if (!busy) renderView();
    }
  };
  window.addEventListener('sync-state', paintPill);
  paintPill();
  onTransfers(() => { pill.textContent = syncText(getSyncState()); });
  engine.on(() => {
    const b = document.getElementById('onair');
    if (b) b.hidden = !(engine.active && !(state.tab === 'live' && state.liveId));
  });
  renderView();
}

function goTab(k) {
  if (isRecording()) return toast('Stop the recording first.');
  if (k === 'site') { window.open('/', '_blank', 'noopener'); return; }   // Site: the public pages, in a new tab
  if (!mayLeave()) return;
  if (k === 'bake') return nav.bake();  state.tab = k;
  state.sub = null;
  state.liveId = null;
  state.poemId = null;
  state.itemId = null;
  state.bake = null;
  return renderView();
}
const openLive = (id) => { if (!mayLeave()) return; state.tab = 'live'; state.liveId = id; state.poemId = null; state.itemId = null; state.bake = null; renderView(); };
const openPoem = (id) => { if (!mayLeave()) return; state.tab = 'poems'; state.liveId = null; state.poemId = id; state.itemId = null; state.bake = null; renderView(); };
const openItem = (id, prefill = {}) => { if (id !== state.itemId && !mayLeave()) return; state.tab = 'studio'; state.itemId = id; state.prefill = prefill; state.poemId = null; state.bake = null; renderView(); };
const nav = {
  openLive,
  liveList: () => { if (!mayLeave()) return; state.liveId = null; renderView(); },
  open: openItem,
  back: () => {
    if (!mayLeave()) return;
    if (backTo(STUDIO_LIST)) return;
    state.itemId = null; state.bake = null; renderView();
  },
  refresh: () => renderView(),
  bake: () => { if (!mayLeave()) return; state.tab = 'studio'; state.itemId = null; state.poemId = null; state.bake = { poemId: null }; renderView(); },
  pickBake: (id) => { state.bake = { poemId: id }; renderView(); },
};

// Capture an idea (new in the redesign): the typed text becomes a new poem, saved the same way the editor saves one.
async function captureIdea(text) {
  const stanzas = String(text || '').split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  if (!stanzas.length) return false;
  const t = now();
  await db.poems.put({ id: uid(), title: '', stanzas, tuneId: null, tuneVolume: 0.5, createdAt: t, updatedAt: t, dirty: 1 });
  syncSoon();
  toast('Saved as a new poem.');
  return true;
}
const newPoem = () => { if (isRecording()) return toast('Stop the recording first.'); openPoem(uid()); };
// What the phone Home needs from this file.
const phoneApi = {
  go: goTab, nav, db, poemName, openPoem, newPoem, captureIdea,
  makeRecFab: () => recFab(() => uid(), onPoemRecorded),
  upload: async () => { await goTab('studio'); document.querySelector('.fab[aria-label="Upload audio or video"]')?.click(); },
};

async function renderView() {
  const token = ++viewToken;
  const builders = { poems: poemsView, studio: () => publishListView(nav), live: () => liveListView(nav), settings: settingsView, home: () => (isLaptop() ? homeView(phoneApi) : mobileHomeView(phoneApi)), more: () => moreView({ go: goTab }), performance: () => performanceView(nav) };
  let view;
  try {
    view = state.tab === 'live' && state.liveId ? await liveConsoleView(state.liveId, nav)
      : state.poemId ? await editorView(state.poemId)
      : state.bake ? await bakerView({ poemId: state.bake.poemId, nav })
      : state.itemId ? await itemView(state.itemId, nav, state.prefill)
      : await (builders[state.tab] || poemsView)();
  } catch (e) {
    // A screen that fails to build used to leave the old screen showing, with no sign of why. Now it says what went wrong.
    console.error('[screen]', e);
    view = h('section', { class: 'view' }, h('h2', {}, 'This screen could not open'),
      h('p', { class: 'error' }, String(e?.message || e)),
      h('p', { class: 'muted small' }, 'Your poems and recordings are safe. Tap another tab and come back, or send this message.'));
  }
  if (token !== viewToken) { view._dispose?.(); return; }
  try { disposeView?.(); } catch { /* ignore */ }
  disposeView = view._dispose || null;
  editorFlush = view._flush || null;
  leaveGuard = view._leaveGuard || null;
  document.body.classList.toggle('baking', !!state.bake?.poemId);
  const here = state.bake ? 'bake' : state.tab;
  const lit = (MORE_TABS.includes(here) || here === 'bake') ? 'more' : here;   // More stays lit on the pages inside it (phone)
  document.querySelectorAll('.tabs .tab-phone').forEach((b) => b.classList.toggle('on', b.dataset.tab === lit));
  document.querySelectorAll('.tabs .tab-side').forEach((b) => b.classList.toggle('on', b.dataset.tab === here));
  if (homeBtn) homeBtn.hidden = state.tab === 'home';   // shown on laptops only (CSS)
  // "‹ More" on the first screen of a page opened from More (phones only, CSS)
  if (moreBtn) moreBtn.hidden = !(MORE_TABS.includes(state.tab) && !state.poemId && !state.itemId && !state.bake && !state.liveId && !state.sub);
  document.getElementById('view').replaceChildren(view);
  window.scrollTo(0, 0);
  recordNav();
}

/* ---------- phone back button ---------- */
// Each screen the person reaches is a browser history entry, so the phone's back button walks back
// through the screens instead of closing the app. On the first screen it does nothing.
const STUDIO_LIST = { tab: 'studio', poemId: null, itemId: null, bake: null };
const POEMS_LIST = { tab: 'poems', poemId: null, itemId: null, bake: null };
const MORE_ROOT = { tab: 'more', poemId: null, itemId: null, bake: null };
const snapNow = () => ({ sub: state.sub, liveId: state.liveId, tab: state.tab, poemId: state.poemId, itemId: state.itemId, bake: state.bake ? { poemId: state.bake.poemId } : null });
const keyOf = (s) => [s.liveId ? 'live:' + s.liveId : '', s.sub ? 'sub:' + s.sub : '', s.tab, s.poemId || '', s.itemId || '', s.bake ? 'bake:' + (s.bake.poemId || '') : ''].join('|');
let historyReady = false;
let trail = [];       // trail[i] is the screen shown by history entry i. Entry 0 is a guard behind the first screen.
let at = 0;           // the history entry on show
let ignorePop = false; // set while the app moves the history by itself
let unwinding = false; // set while an on-screen back button is moving the history

// Browsers skip history entries a page adds before the person has touched it, so the guard and the
// first screen are added on the first tap instead of at start-up.
function armHistory() {
  const start = () => {
    window.removeEventListener('pointerup', start, true);
    window.removeEventListener('keydown', start, true);
    if (historyReady) return;
    historyReady = true;
    history.replaceState({ guard: true }, '');
    at = 1;
    trail = ['', keyOf(snapNow())];
    history.pushState({ at, snap: snapNow() }, '');
  };
  window.addEventListener('pointerup', start, true);
  window.addEventListener('keydown', start, true);
}

// Called after every draw. A different screen becomes a new history entry; the same screen redrawn
// (after a sync or a save) does not.
function recordNav() {
  if (!historyReady || unwinding) return;
  const snap = snapNow();
  const key = keyOf(snap);
  if (key === trail[at]) return;
  at += 1;
  trail.length = at;
  trail[at] = key;
  history.pushState({ at, snap }, '');
}

// For the on-screen back buttons: step back to an earlier screen if the person came that way, so
// the phone's back button afterwards does not lead into the screen they just closed.
function backTo(target) {
  if (!historyReady) return false;
  const key = keyOf(target);
  for (let j = at - 1; j >= 1; j--) {
    if (trail[j] !== key) continue;
    unwinding = true;
    setTimeout(() => { unwinding = false; }, 1500);
    history.go(j - at);
    return true;
  }
  return false;
}

window.addEventListener('popstate', async (e) => {
  if (ignorePop) { ignorePop = false; return; }
  if (!historyReady) return;
  unwinding = false;
  const st = e.state;
  const target = st && Number.isInteger(st.at) ? st.at : 0;
  // Undo the back press: return to the entry we were on.
  const stay = () => {
    const delta = at - target;
    if (!delta) return;
    ignorePop = true;
    setTimeout(() => { ignorePop = false; }, 800);
    history.go(delta);
  };
  if (!st || st.guard || !st.snap) return stay();            // behind the first screen: nothing to go back to
  if (!document.getElementById('view')) return stay();       // the sign-in screen is showing
  const modal = [...document.querySelectorAll('.modal')].pop();
  if (modal) {                                                // back closes an open window first
    stay();
    if (modal.dataset.locked) toast(modal.dataset.locked); else modal.parentElement.click();
    return;
  }
  if (isRecording()) { toast('Stop the recording first.'); return stay(); }
  if (!mayLeave()) return stay();
  try { await editorFlush?.(); } catch { /* the poem is saved again on its next change */ }
  const snap = st.snap;
  at = target;
  trail[at] = keyOf(snap);
  Object.assign(state, { sub: snap.sub || null, liveId: snap.liveId || null, tab: snap.tab, poemId: snap.poemId, itemId: snap.itemId, bake: snap.bake, prefill: {} });
  renderView();
});

// Save the open poem when the app is hidden or closed.
document.addEventListener('visibilitychange', () => { if (document.hidden) editorFlush?.(); });
window.addEventListener('pagehide', () => editorFlush?.());

/* ---------- shared pieces ---------- */
// The round record button. It records into the poem that getPoemId() names, then calls onDone(captureId, poemId).
function recFab(getPoemId, onDone) {
  const btn = h('button', { class: 'fab rec', type: 'button', 'aria-label': 'Record' });
  const idle = () => { btn.classList.remove('live'); btn.replaceChildren(micIcon()); };
  idle();
  let session = null;
  let tick = null;
  let pid = null;
  btn.onclick = async () => {
    if (session) {
      clearInterval(tick);
      btn.disabled = true;
      const s = session;
      session = null;
      try {
        const capId = await s.stop();
        syncSoon();
        await onDone(capId, pid);
      } catch (e) { toast('Could not save the recording: ' + (e.message || e)); }
      btn.disabled = false;
      idle();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) return toast('Recording is not available in this browser.');
    pid = getPoemId();
    try {
      session = await startCapture({ poemId: pid, raw: prefs().raw });
    } catch (e) {
      return toast('Microphone unavailable: ' + (e.message || e.name));
    }
    const t0 = Date.now();
    const label = h('span', { class: 'fab-t' }, '0:00');
    btn.classList.add('live');
    btn.replaceChildren(stopIcon(), label);
    tick = setInterval(() => { label.textContent = fmtDur((Date.now() - t0) / 1000); }, 250);
  };
  return btn;
}

async function addTune(file) {
  if (file.size > 60 * 1048576) { toast(`${file.name} is over 60 MB.`); return null; }
  const id = uid();
  const t = now();
  const mime = file.type || 'audio/mpeg';
  const duration = await probeDuration(file);
  await db.tunes.put({
    id, title: file.name.replace(/\.[^.]+$/, ''), mime, duration, rightsNote: '', blob: file,
    r2Key: `tunes/${id}.${extFor(mime, file.name)}`, createdAt: t, updatedAt: t, dirty: 1, blobPending: 1,
  });
  syncSoon();
  return id;
}

/* ---------- Poems ---------- */
// A finished recording becomes a new poem (the same on the Poems page and on the phone Home).
async function onPoemRecorded(capId, pid) {
  const cap = await db.captures.get(capId);
  if (!cap) return toast('Nothing was recorded.');
  const t = now();
  await db.poems.put({ id: pid, title: recordingName(cap.createdAt), stanzas: [], tuneId: null, tuneVolume: 0.5, createdAt: t, updatedAt: t, dirty: 1 });
  syncSoon();
  toast('Saved in a new poem.');
  renderView();
}

async function poemsView() {
  const rows = (await db.poems.toArray()).filter((p) => !p.deletedAt).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const fab = recFab(() => uid(), onPoemRecorded);
  // The pen sits above the red mic and starts a new poem.
  const pen = h('button', {
    class: 'fab pen', type: 'button', 'aria-label': 'New poem',
    onclick: () => newPoem(),
  }, pencilIcon(24));
  // Status is worked out from what already exists (nothing new is stored): Published = an item made from the poem is
  // published, Baked = the poem has a bake, otherwise Draft.
  const bakedIds = new Set((await db.bakes.toArray()).filter((b) => !b.deletedAt && b.poemId).map((b) => b.poemId));
  const pubIds = new Set((await db.items.toArray()).filter((i) => !i.deletedAt && i.status === 'published' && i.poemId).map((i) => i.poemId));
  const statusOf = (p) => (pubIds.has(p.id) ? 'published' : bakedIds.has(p.id) ? 'baked' : 'draft');
  const LABEL = { draft: 'Draft', baked: 'Baked', published: 'Published' };
  let filter = 'all';
  const listEl = h('ul', { class: 'list poems-list' });
  const chips = h('div', { class: 'seg chips' });
  const paintList = () => {
    chips.replaceChildren(...[['all', 'All'], ['draft', 'Drafts'], ['baked', 'Baked'], ['published', 'Published']].map(([k, l]) =>
      h('button', { class: 'chip' + (filter === k ? ' on' : ''), type: 'button', onclick: () => { filter = k; paintList(); } }, l)));
    const shown = rows.filter((p) => filter === 'all' || statusOf(p) === filter);
    listEl.replaceChildren(...shown.map((p) => {
      const more = h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Poem actions' }, dotsIcon());
      more.onclick = (e) => {
        e.stopPropagation();
        popMenu(more, [
          { label: 'Open', onclick: () => openPoem(p.id) },
          { label: 'Delete poem', danger: true, onclick: async () => {
            if (isRecording()) return toast('Stop the recording first.');
            if (!confirm('Delete this poem with its recordings and baked audio?')) return;
            await deletePoem(p.id);
            renderView();
          } },
        ]);
      };
      return h('li', { class: 'item', onclick: () => openPoem(p.id) },
        h('div', { class: 'grow' }, h('div', { class: 'title' }, poemName(p)), h('div', { class: 'sub' }, `${p.stanzas?.length || 0} stanzas, edited ${fmtDate(p.updatedAt)}`)),
        h('span', { class: 'badge st-' + statusOf(p) }, LABEL[statusOf(p)]),
        h('span', { class: 'dot', 'data-pending': p.dirty ? '1' : '0', title: p.dirty ? 'Waiting to sync' : 'Synced' }),
        h('span', { class: 'menuwrap' }, more));
    }));
    if (!shown.length && rows.length) listEl.append(h('li', { class: 'empty' }, 'No poems here yet.'));
  };
  paintList();
  return h('section', { class: 'view' },
    h('div', { class: 'toolbar' }, h('h2', {}, 'Poems'), h('button', { class: 'btn primary', type: 'button', onclick: () => newPoem() }, 'New poem')),
    rows.length
      ? h('div', {}, chips, listEl)
      : h('p', { class: 'empty' }, 'No poems yet. Tap the pen and start writing, or tap the red button and speak. It saves whenever you pause.'),
    pen, fab);
}

async function editorView(id) {
  const existing = await db.poems.get(id);
  let created = !!existing;
  const base = existing || { id, title: '', stanzas: [], tuneId: null, tuneVolume: 0.5, createdAt: now() };
  let tuneId = base.tuneId || null;

  const title = h('input', { class: 'poem-title', placeholder: 'Title', value: base.title || '', 'aria-label': 'Title' });
  const body = h('textarea', { class: 'poem-body', placeholder: 'Write here. Leave a blank line between stanzas.', 'aria-label': 'Poem text' });
  body.value = (base.stanzas || []).join('\n\n');
  const status = h('span', { class: 'status' }, existing ? 'Saved' : '');
  const voiceBox = h('div', { class: 'files' });
  const tuneBox = h('div', { class: 'files' });
  const stanzaN = h('b', {}, '0');
  const stateEl = h('span', { class: 'badge st-draft' }, 'Draft');

  // The page grows with the text, and a blank area below it always keeps the page scrollable.
  // The height is measured on a hidden copy of the box, so the real box is never collapsed while typing
  // (collapsing it made the page jump on phones).
  const ghost = h('textarea', { class: 'poem-body', 'aria-hidden': 'true', tabindex: '-1', readonly: true, style: 'position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;' });
  const grow = () => {
    ghost.style.width = body.getBoundingClientRect().width + 'px';
    ghost.value = body.value;
    ghost.style.height = 'auto';
    const px = ghost.scrollHeight + 'px';
    if (body.style.height !== px) body.style.height = px;
  };
  // A phone keyboard opening or closing fires "resize" too; only a change of width needs a new measure.
  let lastW = 0;
  const onResize = () => { const w = body.clientWidth; if (w === lastW) return; lastW = w; grow(); };

  let timer = null;
  const save = async () => {
    clearTimeout(timer);
    timer = null;
    const stanzas = body.value.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
    const t = title.value.trim();
    if (!created && !t && !stanzas.length) return;
    const current = (await db.poems.get(id)) || base;
    created = true;
    await db.poems.put({ ...current, title: t, stanzas, tuneId, tuneVolume: current.tuneVolume ?? 0.5, updatedAt: now(), dirty: 1 });
    status.textContent = 'Saved on this device';
    syncSoon();
  };
  const queue = () => { status.textContent = 'Saving…'; clearTimeout(timer); timer = setTimeout(save, 800); };
  for (const el of [title, body]) { el.addEventListener('input', queue); el.addEventListener('blur', save); }
  const paintSynced = async () => {
    if (timer) return;                       // still typing
    const row = await db.poems.get(id);
    if (!row) return;
    const s = getSyncState();
    status.textContent = !row.dirty ? 'Synced ✓' : !navigator.onLine ? 'Saved on this device, waiting for internet'
      : s.state === 'syncing' ? 'Syncing…' : s.state === 'error' ? 'Saved on this device, will retry' : 'Saved on this device';
  };
  window.addEventListener('sync-state', paintSynced);
  if (existing) paintSynced();
  const uploads = uploadsPanel({
    heading: 'Uploading',
    match: (table, r) => (table === 'tunes' && r.id === tuneId) || ((table === 'captures' || table === 'bakes') && r.poemId === id),
  });
  const countStanzas = () => { stanzaN.textContent = String(body.value.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean).length); };
  countStanzas();
  body.addEventListener('input', countStanzas);
  body.addEventListener('input', grow);
  window.addEventListener('resize', onResize);
  setTimeout(() => { lastW = body.clientWidth; grow(); }, 60);

  /* tune and voice recordings of this poem, shown under the title.
     Baked audio and the voice recorded while baking are not shown here: they are under Manage files. */
  const fillFiles = async () => {
    const tune = tuneId ? await db.tunes.get(tuneId) : null;
    const bakedVoices = new Set((await db.bakes.where('poemId').equals(id).toArray()).map((b) => b.captureId).filter(Boolean));
    const caps = (await db.captures.where('poemId').equals(id).toArray()).filter((c) => !c.deletedAt && c.status === 'done' && !bakedVoices.has(c.id)).sort(newest);
    const tuneChips = [];
    const voiceChips = [];
    if (tune && !tune.deletedAt) tuneChips.push(fileChip({ label: tune.title || 'Tune', sub: fmtDur(tune.duration), getBlob: () => getBlob('tunes', tune), onDelete: removeTune }));
    for (const c of caps) voiceChips.push(fileChip({ label: 'Voice', sub: fmtDur(c.duration), getBlob: () => getBlob('captures', c), onDelete: () => removeFile('captures', c.id, 'this recording') }));
    voiceBox.replaceChildren(...voiceChips);
    tuneBox.replaceChildren(...tuneChips);
    // The poem's status is worked out from what exists (nothing new is stored).
    const isPub = (await db.items.toArray()).some((i) => !i.deletedAt && i.status === 'published' && i.poemId === id);
    const isBaked = (await db.bakes.where('poemId').equals(id).toArray()).some((b) => !b.deletedAt);
    const st = isPub ? 'published' : isBaked ? 'baked' : 'draft';
    stateEl.className = 'badge st-' + st;
    stateEl.textContent = { draft: 'Draft', baked: 'Baked', published: 'Published' }[st];
  };
  async function removeFile(table, fid, what) {
    if (!confirm(`Delete ${what}?`)) return;
    await softDelete(table, fid);
    await fillFiles();
  }
  async function setTune(tid) {
    created = true;
    tuneId = tid;
    await save();
    await fillFiles();
  }
  async function removeTune() {
    const others = (await db.poems.toArray()).filter((p) => !p.deletedAt && p.id !== id && p.tuneId === tuneId);
    if (others.length) { if (!confirm('Other poems use this tune too. Remove it from this poem only?')) return; }
    else if (!confirm('Delete this background tune?')) return;
    const old = tuneId;
    tuneId = null;
    await save();
    if (!others.length) await softDelete('tunes', old);
    await fillFiles();
  }

  /* upload background music: pick one already uploaded, or upload a new one */
  const chooseTune = () => {
    const box = h('div', { class: 'stack' });
    const m = openModal(h('h3', {}, 'Background music'), box);
    const home = () => box.replaceChildren(
      h('button', { class: 'btn', onclick: existingList }, 'Pick existing'),
      h('button', { class: 'btn primary', onclick: uploadNew }, 'Upload new'),
      h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'));
    const uploadNew = () => {
      const input = h('input', { type: 'file', accept: 'audio/*' });
      input.onchange = async () => {
        const f = input.files[0];
        if (!f) return;
        const tid = await addTune(f);
        if (tid) { await setTune(tid); toast('Background music added.'); }
      };
      input.click();
      m.close();
    };
    const existingList = async () => {
      const tunes = (await db.tunes.toArray()).filter((t) => !t.deletedAt).sort(newest);
      box.replaceChildren(
        tunes.length
          ? h('ul', { class: 'list compact' }, tunes.map((t) => h('li', { class: 'item' },
              h('div', { class: 'grow' }, h('div', { class: 'title' }, t.title || 'Untitled tune'), h('div', { class: 'sub' }, fmtDur(t.duration))),
              h('button', { class: 'btn small primary', onclick: async () => { m.close(); await setTune(t.id); toast('Background music set.'); } }, 'Use'))))
          : h('p', { class: 'muted' }, 'No music uploaded yet. Use Upload new.'),
        h('button', { class: 'btn', onclick: home }, 'Back'));
    };
    home();
  };

  /* manage files: list, play, delete; tune name and rights note */
  const manageFiles = async () => {
    const box = h('div', { class: 'stack' });
    const m = openModal(h('h3', {}, 'Files in this poem'), box, h('button', { class: 'btn', onclick: () => m.close() }, 'Close'));
    const paint = async () => {
      const tune = tuneId ? await db.tunes.get(tuneId) : null;
      const caps = (await db.captures.where('poemId').equals(id).toArray()).filter((c) => !c.deletedAt && c.status === 'done').sort(newest);
      const bakes = (await db.bakes.where('poemId').equals(id).toArray()).filter((b) => !b.deletedAt).sort(newest);
      const rows = [];
      const delBtn = (fn) => h('button', { class: 'btn small danger', onclick: async () => { await fn(); await paint(); await fillFiles(); } }, 'Delete');
      if (tune && !tune.deletedAt) {
        const edit = (patch) => db.tunes.update(tune.id, { ...patch, updatedAt: now(), dirty: 1 }).then(() => syncSoon());
        const name = h('input', { class: 'inline', value: tune.title || '', 'aria-label': 'Tune name', onchange: () => edit({ title: name.value.trim() }) });
        const rights = h('input', { class: 'inline', value: tune.rightsNote || '', placeholder: 'Rights note: who owns it, licence', 'aria-label': 'Rights note', onchange: () => edit({ rightsNote: rights.value.trim() }) });
        rows.push(h('li', { class: 'item col' },
          h('div', { class: 'row' }, playButton(() => getBlob('tunes', tune)), h('div', { class: 'grow' }, name, h('div', { class: 'sub' }, `Background tune, ${fmtDur(tune.duration)}`)), delBtn(removeTune)),
          rights));
      }
      for (const c of caps) rows.push(h('li', { class: 'item' }, playButton(() => getBlob('captures', c)),
        h('div', { class: 'grow' }, h('div', { class: 'title' }, 'Voice recording'), h('div', { class: 'sub' }, `${fmtDur(c.duration)}, ${fmtDate(c.createdAt)}`)),
        delBtn(() => removeFile('captures', c.id, 'this recording'))));
      // "Open" shows the preview window, where the background volume can be changed.
      for (const b of bakes) rows.push(h('li', { class: 'item' }, playButton(() => getBlob('bakes', b)),
        h('div', { class: 'grow' }, h('div', { class: 'title' }, 'Baked audio'), h('div', { class: 'sub' }, `${fmtDur(b.duration)}, ${fmtDate(b.createdAt)}`)),
        h('button', { class: 'btn small', type: 'button', onclick: () => openBakeModal(b.id, { onChange: paint }) }, 'Open'),
        delBtn(() => removeFile('bakes', b.id, 'this baked file'))));
      box.replaceChildren(rows.length ? h('ul', { class: 'list compact' }, rows) : h('p', { class: 'muted' }, 'No files in this poem yet.'));
    };
    await paint();
  };

  const fab = recFab(() => id, async () => {
    if (!title.value.trim()) title.value = recordingName(now());
    created = true;
    await save();
    await fillFiles();
  });

  // Leave the editor the way the phone's back button does: step back to the poem list if the person came that way.
  const leave = () => {
    if (backTo(POEMS_LIST)) return;
    state.poemId = null;
    renderView();
  };

  const back = async () => {
    if (isRecording()) return toast('Stop the recording first.');
    await save();
    leave();
  };

  const del = async () => {
    if (isRecording()) return toast('Stop the recording first.');
    if (!created) { editorFlush = null; return leave(); }
    if (!confirm('Delete this poem with its recordings and baked audio?')) return;
    await deletePoem(id);
    editorFlush = null; // never save the text back into a deleted poem
    leave();
  };

  const more = h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Poem actions' }, dotsIcon());
  more.onclick = () => popMenu(more, [
    { label: 'Record', onclick: () => fab.click() },
    { label: 'Upload background music', onclick: chooseTune },
    { label: 'Manage files', onclick: manageFiles },
    { label: 'Copy text', onclick: async () => {
      try { await navigator.clipboard.writeText([title.value.trim(), body.value.trim()].filter(Boolean).join('\n\n')); toast('Copied.'); }
      catch { toast('Could not copy.'); }
    } },
    { label: 'Delete poem', danger: true, onclick: del },
  ]);

  // Bake this poem (new button in the redesign; it opens the baking console with this poem chosen, after saving).
  const bakeThis = async () => {
    if (isRecording()) return toast('Stop the recording first.');
    await save();
    state.tab = 'studio'; state.liveId = null; state.poemId = null; state.itemId = null; state.bake = { poemId: id };
    renderView();
  };
  const side = h('aside', { class: 'ed-side' },
    h('section', { class: 'card ed-card' }, h('h3', {}, 'Voice'), voiceBox,
      h('button', { class: 'btn soft', type: 'button', onclick: () => fab.click() }, 'Record')),
    h('section', { class: 'card ed-card' }, h('h3', {}, 'Background music'), tuneBox,
      h('button', { class: 'btn soft', type: 'button', onclick: chooseTune }, 'Upload background music')),
    h('section', { class: 'card ed-card' }, h('h3', {}, 'Poem'),
      h('div', { class: 'ed-kv' }, h('span', { class: 'muted' }, 'Stanzas'), stanzaN),
      h('div', { class: 'ed-kv' }, h('span', { class: 'muted' }, 'Status'), stateEl),
      h('button', { class: 'btn primary', type: 'button', onclick: bakeThis }, 'Bake this poem'),
      h('button', { class: 'btn', type: 'button', onclick: manageFiles }, 'Manage files'),
      h('button', { class: 'btn danger', type: 'button', onclick: del }, 'Delete poem')));
  const el = h('section', { class: 'view editor' },
    h('div', { class: 'toolbar' }, h('button', { class: 'btn small', onclick: back }, '← Poems'), h('span', { class: 'grow status', style: 'text-align:right' }, status), h('span', { class: 'menuwrap' }, more), h('button', { class: 'btn primary small', type: 'button', onclick: back }, 'Done')),
    h('div', { class: 'ed-grid' },
      h('div', { class: 'ed-main' }, uploads, title, body, ghost),
      side),
    h('div', { class: 'spacer', 'aria-hidden': 'true' }),
    fab);
  el._flush = save;
  el._dispose = () => { window.removeEventListener('resize', onResize); window.removeEventListener('sync-state', paintSynced); };
  await fillFiles();
  return el;
}

/* ---------- Settings ---------- */
async function freeSpace() {
  const used = new Set((await db.poems.toArray()).filter((p) => !p.deletedAt && p.tuneId).map((p) => p.tuneId));
  let n = 0;
  for (const name of ['captures', 'bakes', 'tunes']) {
    await db[name].toCollection().modify((r) => {
      if (r.blob && r.r2Key && !r.dirty && !r.blobPending && !r.deletedAt && !(name === 'tunes' && used.has(r.id))) { delete r.blob; n++; }
    });
  }
  toast(`Freed ${n} file${n === 1 ? '' : 's'}. They are still in the cloud.`);
}

// Looks for published posts with a missing file, and files that belong to no item any more.
async function checkFlow() {
  if (!navigator.onLine) return toast('This needs internet.');
  const box = h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'Checking…'));
  const m = openModal(h('h3', {}, 'Online files'), box, h('button', { class: 'btn', type: 'button', onclick: () => m.close() }, 'Close'));
  try {
    const r = await checkFiles();
    const size = r.leftovers.reduce((n, x) => n + x.bytes, 0);
    const clean = h('button', { class: 'btn danger', type: 'button' }, 'Remove leftover files');
    clean.onclick = async () => {
      if (!confirm('Remove the files that belong to no item? This cannot be undone.')) return;
      clean.disabled = true;
      try { const out = await removeLeftovers(r.leftovers.map((x) => x.id)); toast(`Removed ${out.removed} file${out.removed === 1 ? '' : 's'}.`); m.close(); }
      catch (e) { toast(e.message || String(e)); clean.disabled = false; }
    };
    box.replaceChildren(
      r.broken.length
        ? h('div', {}, h('p', { class: 'error' }, 'Published posts with a missing file (open each, replace the file and press Update):'),
          h('ul', {}, r.broken.map((b) => h('li', {}, `${b.title || 'Untitled'}: ${b.missing.join(', ')}`))))
        : h('p', {}, 'Every published post has its files ✓'),
      r.leftovers.length
        ? h('div', {}, h('p', {}, `${r.leftovers.length} deleted or unknown item${r.leftovers.length === 1 ? ' still has' : 's still have'} files (${fmtSize(size)}).`), clean)
        : h('p', {}, 'No leftover files ✓'));
  } catch (e) {
    box.replaceChildren(h('p', { class: 'error' }, e.status === 404 ? 'Deploy the new Worker first, then try again.' : (e.message || String(e))));
  }
}

// Once, after migration 008 is run: tell the server which posts have a drawn title card (the home page then
// does not repeat their title).
async function backfillColumns() {
  try {
    if (!navigator.onLine || localStorage.getItem('fabstudio.backfill.v2')) return;
    const probe = await sb.from('published_items').select('thumb_kind').limit(1);
    if (probe.error) return;   // the migrations are not run yet: try again next time
    await db.items.toCollection().modify((r) => {
      let touch = false;
      if (r.remote && r.thumbKind) touch = true;
      if (touch) { r.dirty = 1; r.updatedAt = now(); }
    });
    localStorage.setItem('fabstudio.backfill.v2', '1');
    syncSoon();
  } catch { /* try again next time */ }
}

async function heroPictures() {
  const panel = h('div', { class: 'panel' }, h('h3', {}, 'Home page pictures'));
  if (!navigator.onLine) return panel.append(h('p', { class: 'muted small' }, 'Needs internet.')), panel;
  const { data, error } = await sb.from('hero_images').select('slot,key,updated_at').order('slot');
  if (error) return panel.append(h('p', { class: 'muted small' }, 'Run migration 008_home_hero_thumbs.sql in Supabase first.')), panel;
  const by = new Map((data || []).map((r) => [r.slot, r]));
  const full = by.size >= 7;
  const grid = h('div', { class: 'hero-slots' });
  const url = (k) => `${CONFIG.API_BASE}/public/${k}`;
  for (let slot = 1; slot <= 7; slot++) {
    const cur = by.get(slot);
    const set = async () => {
      const r = await pickThumbnail({ imageOnly: true, guides: true, heading: `Home picture ${slot}` });
      if (!r) return;
      try {
        toast('Uploading…');
        const key = await putHero(slot, r.blob);
        const { error: e2 } = await sb.from('hero_images').upsert({ slot, key, updated_at: new Date().toISOString() }, { onConflict: 'slot' });
        if (e2) throw e2;
        toast('Saved.'); renderView();
      } catch (e) { toast('Could not save: ' + (e.message || e)); }
    };
    const remove = async () => {
      if (!confirm(`Remove picture ${slot}?`)) return;
      const { error: e2 } = await sb.from('hero_images').delete().eq('slot', slot);
      if (e2) return toast(e2.message);
      renderView();
    };
    grid.append(h('div', { class: 'hero-slot' },
      cur ? h('img', { src: url(cur.key), alt: `Home picture ${slot}`, loading: 'lazy' }) : h('div', { class: 'hero-empty' }, String(slot)),
      h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: set }, cur ? 'Replace' : 'Add'),
        cur && !full ? h('button', { class: 'lnk', type: 'button', onclick: remove }, 'Remove') : null)));
  }
  panel.append(h('p', { class: 'muted small' }, `${by.size} of 7 pictures. One is shown on the home page each day, in turn.${full ? ' All 7 are used, so they can only be replaced.' : ''}`), grid);
  return panel;
}

// Settings must open at once, also on a phone with a slow or stalled connection: nothing here is allowed to wait for
// long. A lookup that takes more than a moment gives its fallback, and the network panels fill in when they arrive.
const soon = (promise, ms, fallback) => Promise.race([Promise.resolve(promise).catch(() => fallback), new Promise((r) => setTimeout(() => r(fallback), ms))]);

async function settingsView() {
  const owner = await soon(auth.ownerInfo(), 1500, null);
  const p = prefs();
  const s = getSyncState();
  const est = navigator.storage?.estimate ? await soon(navigator.storage.estimate(), 1500, null) : null;
  const persisted = navigator.storage?.persisted ? await soon(navigator.storage.persisted(), 1500, false) : false;
  const raw = h('input', { type: 'checkbox', checked: p.raw, onchange: () => setPrefs({ raw: raw.checked }) });
  const allowDl = h('input', { type: 'checkbox', checked: p.allowDownload !== false, onchange: () => { setPrefs({ allowDownload: allowDl.checked }); toast('Saved.'); } });

  const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Password' });
  const reauth = s.state === 'auth'
    ? h('div', { class: 'panel' }, h('p', {}, 'Sign in again to sync. Your writing is safe on this device.'), pw,
        h('button', { class: 'btn primary', onclick: async () => {
          try { await auth.signIn(owner.email, pw.value); syncNow(); renderView(); } catch (e) { toast(e.message || 'Sign-in failed.'); }
        } }, 'Sign in'))
    : null;

  // The laptop folders for live audio files (the same list as the Music dropdown in the live console).
  // Files are read in place; only the browser's handle to each folder is kept.
  const folders = isLaptop() ? await soon(listFolders(), 1500, []) : [];
  const allowed = new Map();
  for (const f of folders) allowed.set(f.id, await soon(folderAllowed(f.handle), 1500, false));
  const folderRows = folders.map((f) => h('div', { class: 'row folder-row' },
    h('span', { class: 'grow' }, f.name, allowed.get(f.id) ? '' : h('span', { class: 'muted small' }, ' (needs Allow)')),
    allowed.get(f.id) ? null : h('button', { class: 'btn small', type: 'button', onclick: async () => { await folderAllowed(f.handle, true); renderView(); } }, 'Allow'),
    h('button', { class: 'btn small danger', type: 'button', onclick: async () => { if (window.confirm(`Remove "${f.name}" from this list? The files are not touched.`)) { await removeFolder(f.id); renderView(); } } }, 'Remove')));
  // The home page hero: up to 7 pictures, one shown per day. Once all 7 are used they can only be replaced.
  // (It needs the network, so it fills in when it arrives instead of holding the page back.)
  const makeHero = () => {
    const heroPanel = h('div', { class: 'panel' }, h('h3', {}, 'Home page pictures'), h('p', { class: 'muted small' }, 'Loading…'));
    heroPictures().then((panel) => heroPanel.replaceWith(panel))
      .catch((e) => heroPanel.replaceChildren(h('h3', {}, 'Home page pictures'), h('p', { class: 'error small' }, 'Could not load: ' + (e?.message || e))));
    return heroPanel;
  };

  const folderPanel = h('div', { class: 'panel' }, h('h3', {}, 'Audio folders'),
    !folderSupported() ? h('p', { class: 'muted small' }, 'Choosing a folder needs Chrome or Edge on a laptop.')
      : [folders.length ? h('div', {}, ...folderRows) : h('p', {}, 'No folder chosen yet.'),
        h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: async () => { try { await addFolder(); renderView(); } catch { /* cancelled */ } } }, folders.length ? 'Add folder' : 'Browse folder')),
        h('p', { class: 'muted small' }, 'Files are read in place and never copied or moved. After the browser restarts, tap Allow once for each folder (here, or in the live console Music list).')]);

  const pct = est?.quota ? Math.min(100, Math.round((est.usage / est.quota) * 100)) : 0;
  const syncPanel = h('div', { class: 'panel' }, h('h3', {}, 'Sync'),
      h('p', {}, syncText(s)),
      s.last ? h('p', { class: 'muted small' }, 'Last synced ' + fmtDate(s.last)) : null,
      s.error ? h('p', { class: 'error' }, 'Last error: ' + s.error) : null,
      h('button', { class: 'btn', onclick: () => { toast('Syncing…'); syncNow(); } }, 'Sync now'),
      uploadsPanel(),
      h('button', { class: 'btn', type: 'button', onclick: () => checkFlow() }, 'Check online files'));
  const storagePanel = h('div', { class: 'panel' }, h('h3', {}, 'Storage'),
      est ? h('p', {}, `This device: ${fmtSize(est.usage || 0)} used of ${fmtSize(est.quota || 0)}`) : h('p', { class: 'muted' }, 'This device: not available in this browser.'),
      h('progress', { max: 100, value: pct }),
      h('p', { class: 'muted small' }, persisted ? 'Protected: the browser will not clear your data to save space.' : 'Not protected yet. Installing the app to your home screen helps.'),
      persisted ? null : h('button', { class: 'btn', onclick: async () => { const ok = await navigator.storage?.persist?.(); toast(ok ? 'Storage is now protected.' : 'The browser declined. Try installing the app first.'); renderView(); } }, 'Protect my data'),
      h('button', { class: 'btn', onclick: async () => { if (confirm('Remove local copies of audio that is safely in the cloud? Tunes used by poems stay.')) { await freeSpace(); renderView(); } } }, 'Free up space'),
      h('p', {}, 'Cloud (R2): not set up yet'),
      h('progress', { max: 100, value: 0 }),
      h('p', { class: 'muted small' }, 'Cloud usage will show here once it is configured.'));
  const publishPanel = h('div', { class: 'panel' }, h('h3', {}, 'Publishing defaults'),
      h('label', { class: 'row check' }, allowDl, h('span', {}, 'Allow download on new items')),
      h('p', { class: 'muted small' }, 'This is only the starting choice for new items on this device. Each item has its own Allow download switch, in the New item form and on its page.'));
  const recordingPanel = h('div', { class: 'panel' }, h('h3', {}, 'Recording'),
      h('label', { class: 'row check' }, raw, h('span', {}, 'Raw audio (turn off voice processing). Use with your soundcard or music.')),
      h('p', { class: 'muted small' }, 'The microphone is chosen by your phone: an external one when it is connected, otherwise the built-in one.'));
  const accountPanel = h('div', { class: 'panel' }, h('h3', {}, 'Account'), h('p', {}, owner?.email || ''),
      h('button', { class: 'btn danger', onclick: async () => {
        if (!confirm('Sign out? Anything not yet synced stays on this device until you sign in again.')) return;
        await auth.signOut();
        renderLogin();
      } }, 'Sign out'));

  if (!isLaptop()) {
    // Phone: a short list of rows. Long sections open as their own screens ("‹ Settings" goes back).
    const open = (sub) => { state.sub = sub; renderView(); };
    const toList = () => { if (backTo({ tab: 'settings', poemId: null, itemId: null, bake: null })) return; state.sub = null; renderView(); };
    const toTags = () => { if (backTo({ tab: 'settings', sub: 'tags', poemId: null, itemId: null, bake: null })) return; open('tags'); };
    const sub = state.sub;
    const page = (title, ...kids) => h('section', { class: 'view m-settings' }, subHeader(title, 'Settings', toList), ...kids);
    if (sub === 'sync') return page('Sync and storage', reauth, syncPanel, storagePanel);
    if (sub === 'recording') return page('Recording', recordingPanel);
    if (sub === 'publishing') return page('Publishing defaults', publishPanel);
    if (sub === 'hero') return page('Home page pictures', makeHero());
    if (sub === 'tags') return page('Tags', tagsListView({ openTag: (id) => open('tag:' + id) }));
    if (sub === 'favourites') return page('Favourites', suggestPanel({ compact: true }));
    if (sub && sub.startsWith('tag:')) return h('section', { class: 'view m-settings' }, subHeader('Tag', 'Tags', toTags), tagDetailView({ tagId: sub.slice(4), back: toTags }));
    return h('section', { class: 'view m-settings' },
      h('div', { class: 'toolbar' }, h('h2', {}, 'Settings')),
      reauth,
      h('div', { class: 'm-sum' }, h('b', {}, syncText(s)), h('span', { class: 'muted small' }, est ? `${fmtSize(est.usage || 0)} used on this phone` : 'Storage: not available here'), h('progress', { max: 100, value: pct })),
      group('App',
        row({ icon: 'sync', title: 'Sync and storage', sub: s.last ? 'Last synced ' + fmtDate(s.last) : syncText(s), onclick: () => open('sync') }),
        row({ icon: 'mic', title: 'Recording', sub: p.raw ? 'Raw audio on' : 'Raw audio off', onclick: () => open('recording') })),
      group('Content',
        row({ icon: 'tag', title: 'Tags', sub: 'Names, types and other words', onclick: () => open('tags') }),
        row({ icon: 'sparkles', title: 'Favourites', sub: 'What viewers like most', onclick: () => open('favourites') }),
        row({ icon: 'image', title: 'Home page pictures', sub: 'The pictures on the home page', onclick: () => open('hero') }),
        row({ icon: 'send', title: 'Publishing defaults', sub: p.allowDownload !== false ? 'Downloads allowed on new items' : 'Downloads off on new items', onclick: () => open('publishing') })),
      h('p', { class: 'muted small m-email' }, owner?.email || ''),
      h('button', { class: 'btn danger m-signout', type: 'button', onclick: async () => {
        if (!confirm('Sign out? Anything not yet synced stays on this device until you sign in again.')) return;
        await auth.signOut();
        renderLogin();
      } }, 'Sign out'),
      h('p', { class: 'muted small foot' }, 'FabStudio'));
  }
  return h('section', { class: 'view' },
    h('div', { class: 'toolbar' }, h('h2', {}, 'Settings')),
    reauth, syncPanel, storagePanel, makeHero(), tagsSettingsPanel(), suggestPanel(), publishPanel, folderPanel, recordingPanel, accountPanel,
    h('p', { class: 'muted small foot' }, 'FabStudio'));
}

boot();
