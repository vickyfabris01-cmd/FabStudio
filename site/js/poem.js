// One poem: sliding title, player, time and views, description, Like, comments.
// (Love was removed from posts. Old Love data stays in the database, hidden; Love on a live is a different thing.)
import { h, fmtDur, fmtAgo, fmtWhen, toast } from '../shared/dom.js';
import { initAuth, getSession, requireAuth, isMember, displayName, saveData } from './auth-ui.js';
import * as data from './data.js';
import { maybeInvite } from './invite.js';
import { downloadName, extOf } from '../shared/dl-name.js';
import { drawScene, SCENE_W, SCENE_H } from '../shared/scene.js';
import { isYouTubeId } from '../shared/youtube-id.js';
import { createTracker, resumePoint } from './tracker.js';
import { consumeTap, rememberTap } from './suggest.js';
import { card } from './cards.js';

const svg = (inner, cls = '') => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" class="${cls}">${inner}</svg>`;
const ICON = {
  love: svg('<path d="M19.5 12.572l-7.5 7.428l-7.5 -7.428a5 5 0 1 1 7.5 -6.566a5 5 0 1 1 7.5 6.572"/>'),
  like: svg('<path d="M7 11v8a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1v-7a1 1 0 0 1 1 -1h3a4 4 0 0 0 4 -4v-1a2 2 0 0 1 4 0v5h3a2 2 0 0 1 2 2l-1 5a2 2 0 0 1 -2 2h-7a3 3 0 0 1 -3 -3"/>'),
  comment: svg('<path d="M3 20l1.3 -3.9a9 8 0 1 1 3.4 2.9l-4.7 1"/>'),
  share: svg('<path d="M6 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M18 6m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M18 18m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M8.7 10.7l6.6 -3.4"/><path d="M8.7 13.3l6.6 3.4"/>'),
  send: svg('<path d="M10 14l11 -11"/><path d="M21 3l-6.5 18a.55 .55 0 0 1 -1 0l-3.5 -7l-7 -3.5a.55 .55 0 0 1 0 -1l18 -6.5"/>'),
  download: svg('<path d="M12 4v11"/><path d="M7.5 11l4.5 4.5l4.5 -4.5"/><path d="M5 19h14"/>'),
  yt: svg('<rect x="1" y="4.5" width="22" height="15" rx="4.5" fill="#ff0033" stroke="none"/><path d="M10 9l5 3l-5 3z" fill="#fff" stroke="none"/>', 'yt'),
  more: svg('<circle cx="12" cy="5" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="19" r="1.6" fill="currentColor"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  play: svg('<path d="M8 5v14l11 -7z"/>', 'solid'),
  replay: svg('<path d="M19.95 11a8 8 0 1 0 -.5 4"/><path d="M20 5v6h-6"/>', 'stroke'),
  pause: svg('<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>', 'solid'),
};
const icon = (name) => { const s = h('span', { class: 'ico' }); s.innerHTML = ICON[name]; return s; };
let P = null;   // the page context (see js/app.js) of the poem on screen; helpers outside mount() attach their listeners through it
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const debounce = (fn, ms) => { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; };

/* ---------- the title: one line, slides slowly when it is too long ---------- */
function slideTitle(box, text) {
  let anim = null;
  const run = () => {
    if (anim) { anim.cancel(); anim = null; }
    if (reducedMotion() || !text.animate) return;
    const shift = text.offsetWidth - box.clientWidth;
    if (shift > 4) {
      anim = text.animate(
        [{ transform: 'translateX(0)' }, { transform: `translateX(-${shift}px)` }],
        { duration: shift * 45, direction: 'alternate', iterations: Infinity, easing: 'linear', delay: 1500, endDelay: 1500 },
      );
    }
  };
  run();
  P.on(window, 'resize', debounce(run, 200));
}

/* ---------- the description: one line with "more...", opens to the whole text ---------- */
function descBlock(body) {
  const t = h('span', { class: 't' }, body);
  const m = h('span', { class: 'm', role: 'button', tabindex: '0' }, 'more...');
  const d = h('p', { class: 'desc' }, t, m);
  const flip = () => { const open = d.classList.toggle('open'); m.textContent = open ? 'less' : 'more...'; };
  m.addEventListener('click', flip);
  m.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
  // Only offer "more..." when the text really is longer than one line.
  const fit = () => {
    if (d.classList.contains('open')) return;
    m.hidden = true;
    m.hidden = !(t.scrollWidth > t.clientWidth || /\n/.test(body));
  };
  return { el: d, fit };
}

/* ---------- audio: thumbnail with the play button inside and wave bars while it plays ---------- */
function audioStage({ src, thumb, duration, title = '', scene = null, bgUrl = '', lyrics = null }) {
  const BARS = 24;
  // crossorigin lets the page read the sound for the wave bars. If the file cannot be fetched that way, play it plainly.
  const audio = h('audio', { crossorigin: 'anonymous', preload: 'metadata', src });
  audio.hidden = true;
  let analyse = true;
  audio.addEventListener('error', () => {
    if (analyse && audio.getAttribute('crossorigin')) {
      analyse = false;
      audio.removeAttribute('crossorigin');
      audio.src = src;
    }
  });

  const bars = Array.from({ length: BARS }, () => h('b'));
  const barsEl = h('div', { class: 'bars', 'aria-hidden': 'true' }, bars);
  const btn = h('button', { class: 'pbtn', type: 'button', 'aria-label': 'Play' });
  const setIcon = (playing) => { btn.innerHTML = playing ? ICON.pause : ICON.play; btn.setAttribute('aria-label', playing ? 'Pause' : 'Play'); };
  setIcon(false);

  const seek = h('input', { type: 'range', min: '0', max: String(Math.max(1, Math.round(duration || 0))), step: '0.1', value: '0', 'aria-label': 'Seek' });
  const time = h('span', {}, `0:00 / ${fmtDur(duration)}`);
  const dur = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration || 0);
  const paintTime = () => {
    seek.max = String(dur());
    seek.value = String(audio.currentTime);
    time.textContent = `${fmtDur(audio.currentTime)} / ${fmtDur(dur())}`;
  };
  ['timeupdate', 'loadedmetadata', 'durationchange'].forEach((ev) => audio.addEventListener(ev, paintTime));
  seek.addEventListener('input', () => { audio.currentTime = Number(seek.value); paintTime(); });

  /* wave bars: real sound when the browser allows it, a smooth moving pattern when not */
  let ctx = null;
  let analyser = null;
  let freq = null;
  let fake = false;
  // Hooks the page up to the real sound. Browsers only allow that after a tap, so a play that starts by itself (arriving from a card,
  // or carrying on from where the viewer left) cannot do it yet: the bars move in a gentle pattern until the first tap anywhere on the
  // page, or on play, and from then on they follow the audio. A context the browser keeps asleep is never connected, because the sound
  // would go silent through it.
  let setting = false;
  const setupAnalyser = async () => {
    if (ctx || fake || setting) return;
    // The player was swapped for the video (or the page moved on): nothing left to hook up.
    if (!audio.isConnected) { window.removeEventListener('pointerup', setupAnalyser); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !analyse || !audio.getAttribute('crossorigin')) { fake = true; window.removeEventListener('pointerup', setupAnalyser); return; }
    setting = true;
    try {
      const c = new AC();
      if (c.state !== 'running') {
        try { await Promise.race([c.resume(), new Promise((r) => setTimeout(r, 400))]); } catch { /* still asleep */ }
      }
      if (c.state !== 'running') { try { c.close(); } catch { /* ignore */ } return; }
      const node = c.createMediaElementSource(audio);
      const an = c.createAnalyser();
      an.fftSize = 128;
      an.smoothingTimeConstant = 0.8;
      node.connect(an);
      an.connect(c.destination);
      freq = new Uint8Array(an.frequencyBinCount);
      analyser = an;
      ctx = c;
      window.removeEventListener('pointerup', setupAnalyser);
    } catch { fake = true; ctx = null; analyser = null; window.removeEventListener('pointerup', setupAnalyser); }
    finally { setting = false; }
  };
  P.on(window, 'pointerup', setupAnalyser, { passive: true });
  const rest = () => bars.forEach((b) => { b.style.transform = 'scaleY(.08)'; });
  rest();

  /* the animated screen (when the item has one): a canvas replaces the picture and the bars. It is drawn by the same
     function that makes the video file, from a few KB of settings, so it costs listeners no extra data. */
  const useScene = !!scene;
  const levels = new Array(32).fill(0.03);
  const SW = 960;
  const SH = 540;
  let sceneCv = null;
  let sceneCtx = null;
  let bgImg = null;
  let markImg = null;
  const drawNow = () => {
    if (!sceneCtx) return;
    sceneCtx.save();
    sceneCtx.scale(SW / SCENE_W, SH / SCENE_H);
    drawScene(sceneCtx, SCENE_W, SCENE_H, { t: audio.currentTime || 0, bars: levels, title, bg: bgImg, mark: markImg, lyrics, anim: scene && scene.lyricAnim });
    sceneCtx.restore();
  };
  if (useScene) {
    sceneCv = h('canvas', { class: 'scene', width: SW, height: SH, 'aria-hidden': 'true' });
    sceneCtx = sceneCv.getContext('2d');
    const load = (url) => new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = url; });
    Promise.all([bgUrl ? load(bgUrl) : null, load('/img/fabris-poet-mark.png')]).then(([b, m]) => { bgImg = b; markImg = m; drawNow(); });
    audio.addEventListener('seeked', drawNow);
    audio.addEventListener('loadedmetadata', drawNow);
  }

  let raf = 0;
  const frame = (now) => {
    raf = 0;
    if (audio.paused) return;
    if (analyser) analyser.getByteFrequencyData(freq);
    const level = (i, n) => (analyser
      ? Math.pow(freq[1 + Math.floor((i * 40) / n)] / 255, 1.15)
      : 0.3 + 0.7 * Math.abs(Math.sin(now / 260 + i * 0.7) * Math.cos(now / 510 + i * 0.35)));
    if (useScene) {
      for (let i = 0; i < levels.length; i++) levels[i] = Math.max(0.03, level(i, levels.length));
      drawNow();
    } else {
      for (let i = 0; i < BARS; i++) bars[i].style.transform = `scaleY(${Math.max(0.08, level(i, BARS)).toFixed(3)})`;
    }
    raf = requestAnimationFrame(frame);
  };
  audio.addEventListener('play', () => { setIcon(true); setupAnalyser(); if (!raf) raf = requestAnimationFrame(frame); });
  const stopped = () => { setIcon(false); rest(); if (useScene) { levels.fill(0.03); drawNow(); } };
  audio.addEventListener('pause', stopped);
  audio.addEventListener('ended', stopped);

  btn.addEventListener('click', () => {
    if (!audio.paused) { audio.pause(); return; }
    // Not signed in: ask first, then carry on playing once they are.
    if (!isMember()) { requireAuth('listen').then((s) => { if (s) btn.click(); }); return; }
    setupAnalyser();
    if (ctx && ctx.state === 'suspended') ctx.resume();
    const p = audio.play();
    if (p && p.catch) p.catch(() => toast('Could not play this audio.'));
  });

  const el = h('div', { class: 'stage' + (useScene ? ' scened' : '') },
    useScene ? sceneCv : (thumb ? h('img', { src: thumb, alt: '' }) : null),
    useScene ? null : barsEl, btn, h('div', { class: 'tl' }, seek, time), audio);
  return { el, audio };
}

// page: what js/app.js gives every page (page.view is this poem's <main>, already showing the wireframe).
export async function mount(page) {
  P = page;
  const root = page.view;
  await initAuth();
  if (!page.alive()) return;
  const id = page.params.id;
  let item = null;
  try { item = id ? await data.getItem(id) : null; } catch (e) { if (page.alive()) root.replaceChildren(h('p', { class: 'empty' }, 'Could not load this poem. ' + data.friendly(e))); return; }
  if (!page.alive()) return;
  if (!item) { root.replaceChildren(h('p', { class: 'empty' }, 'This poem is not available.'), h('p', {}, h('a', { href: '/' }, 'Back to all poems'))); return; }
  if (item.is_reel) { page.nav(`/r/${id}`, 'replace'); return; }   // a reel opened from history or likes plays in the reels player
  if (item.kind === 'live' && !item.public_media_key) { location.replace(`/live/?id=${id}`); return; }
  page.title(`${item.title} | Fabris Poet`);

  // A view belongs to a signed-in account. Visitors who are not signed in are not counted; the view is
  // counted as soon as they sign in (on this page or after coming back from the sign-in page).
  let counted = false;
  const countView = () => { const s = getSession(); if (counted || !s || s.user.is_anonymous) return; counted = true; data.recordView(id, s.user.id); };
  countView();
  page.onAuth(countView);

  // After a poem has been played to its end, people without an account are invited to create one (once every 3 days).
  page.on(document, 'ended', (e) => { if (e.target instanceof HTMLMediaElement) setTimeout(maybeInvite, 900); }, true);

  /* media: an item has an audio file and a video file. Which one plays follows the account's "Save data by listening"
     setting (js/auth-ui.js): off plays the video, on plays the audio. An older item with only one file plays that one. */
  const src = data.mediaUrl(item.public_media_key);
  const thumb = data.mediaUrl(item.public_thumb_key);
  const audioKey = item.kind === 'video' ? item.public_alt_key : item.public_media_key;
  const videoKey = item.kind === 'video' ? item.public_media_key : item.public_alt_key;
  const audioUrl = data.mediaUrl(audioKey);
  const videoUrl = data.mediaUrl(videoKey);
  const sceneOn = item.kind === 'audio' && item.scene;
  const lyricLines = null;   // lyrics are only inside the video version now; the animated screen draws none

  // Every item has its own audio or video file, so every play can be followed. A YouTube link is only a button that opens
  // YouTube (below). A leftover post that has no file of its own shows a card with that button instead of a player.
  const ytId = isYouTubeId(item.youtube_id) ? item.youtube_id : '';
  const ytLinkOnly = !!ytId && !item.public_media_key;
  // Arrived by tapping a card inside the site? Then the page may start playing by itself (below).
  const arrival = consumeTap(id);
  let relatedFirst = null;   // up next on the end card: the first unplayed "More from Fabris" pick
  // Lock-screen and notification controls (play, pause, skip back and forward, seek) while this plays.
  function setSession() {
    const ms = navigator.mediaSession;
    if (!ms) return;
    try {
      ms.metadata = new MediaMetadata({ title: item.title || 'Fabris Poet', artist: 'Fabris Poet', artwork: thumb ? [{ src: new URL(thumb, location.href).href, sizes: '512x512' }] : [] });
      const cur = () => (player.media ? player.media() : null);
      ms.setActionHandler('play', () => { cur()?.play(); });
      ms.setActionHandler('pause', () => { cur()?.pause(); });
      ms.setActionHandler('seekbackward', (d) => { const x = cur(); if (x) x.currentTime = Math.max(0, x.currentTime - (d.seekOffset || 10)); });
      ms.setActionHandler('seekforward', (d) => { const x = cur(); if (x) x.currentTime = Math.min(x.duration || Infinity, x.currentTime + (d.seekOffset || 10)); });
      ms.setActionHandler('seekto', (d) => { const x = cur(); if (x && d.seekTime != null) x.currentTime = d.seekTime; });
      try { ms.setActionHandler('enterpictureinpicture', () => { const x = cur(); if (x && x.requestPictureInPicture) x.requestPictureInPicture().catch(() => {}); }); } catch { /* not supported */ }
    } catch { /* a browser without these controls */ }
  }
  // opened by tapping a search result: the first counted play also earns the "from search" point (migration 020)
  const tracker = createTracker({ item: { id, duration: item.duration }, isMember, getSession, signal: page.signal, fromSearch: arrival.surface === 'search' });
  page.cleanup(() => { try { tracker.detach(); } catch { /* nothing to save */ } });
  const player = ytLinkOnly ? linkOnlyCard() : buildPlayer();
  // What js/app.js needs to keep this item playing while the viewer browses other pages (the mini player), and to end it cleanly.
  window.fpNow = { id, title: item.title, thumb, media: () => (player.media ? player.media() : null), leave: () => { try { tracker.flush(); } catch { /* nothing to save */ } } };
  function linkOnlyCard() {
    return { el: h('div', { class: 'player-wrap' }, thumb ? h('img', { class: 'cover', src: thumb, alt: '' }) : null), media: () => null, play: () => Promise.resolve() };
  }
  function buildPlayer() {
    const wanted = () => (!videoUrl ? 'listen' : !audioUrl || !saveData() ? 'watch' : 'listen');
    let mode = wanted();
    const slot = h('div', { class: 'player-slot' });
    let cur = null;
    let clearEnd = () => {};   // removes the end screen and stops its countdown

    const wire = (m) => {
      tracker.attach(m, cur?.mode);
      // At the end, an overlay sits over the player: a replay icon on the left with the up-next card beside it, and a
      // "Next in 10s" line under them. If nobody taps either, the up-next item opens by itself when the countdown ends.
      // The overlay goes away as soon as playback starts again or the viewer seeks.
      const AUTO_SECS = 10;
      let end = null;
      let countdown = null;
      const clearAgain = () => { clearInterval(countdown); countdown = null; end?.remove(); end = null; };
      clearEnd = clearAgain;
      m.addEventListener('ended', () => {
        clearAgain();
        const again = h('button', { class: 'replay', type: 'button', 'aria-label': 'Replay' });
        again.innerHTML = ICON.replay;
        again.onclick = () => { clearAgain(); try { m.currentTime = 0; } catch { /* starts from the top anyway */ } m.play().catch(() => {}); };
        const row = h('div', { class: 'endrow' }, again);
        end = h('div', { class: 'endscreen' }, row);
        // The up-next item, on the same screen: replay, or play this one.
        if (relatedFirst) {
          const next = relatedFirst;
          const nt = data.mediaUrl(next.public_thumb_key);
          row.append(h('a', { class: 'endcard', href: `/p/${next.id}`, onclick: () => rememberTap('end', next.id) },
            nt ? h('img', { src: nt, alt: '' }) : h('div', { class: 'ph' }),
            h('span', { class: 'txt' }, h('span', { class: 'lbl' }, 'Up next'), h('span', { class: 'nm' }, next.title || 'Untitled'))));
          const note = h('p', { class: 'endnote', 'aria-live': 'polite' });
          end.append(note);
          let left = AUTO_SECS;
          note.textContent = `Next in ${left}s`;
          countdown = setInterval(() => {
            left -= 1;
            if (left > 0) { note.textContent = `Next in ${left}s`; return; }
            clearInterval(countdown); countdown = null;
            // Only when this page is the one being looked at (a page kept playing in the mini player does not pull the viewer away).
            if (!root.isConnected || root.closest('#fp-stash')) return;
            rememberTap('end', next.id);
            if (window.fpNav) window.fpNav(`/p/${next.id}`); else location.href = `/p/${next.id}`;
          }, 1000);
        }
        slot.append(end);
      });
      m.addEventListener('play', clearAgain);
      m.addEventListener('play', () => setSession());
      m.addEventListener('seeking', clearAgain);
      // Playing needs an account. Someone who is not signed in is stopped here and asked to sign in; once they
      // have, playback carries on (if the browser blocks that, one tap on play does).
      m.addEventListener('play', () => {
        if (isMember()) return;
        m.pause();
        requireAuth(cur?.mode === 'watch' ? 'watch' : 'listen').then((s) => {
          // signing in can change which version is on screen, so play the one that is there now
          if (s) cur.media.play().catch(() => toast('You are signed in. Tap play to start.'));
        });
      });
      m.addEventListener('play', () => {
        if (!('mediaSession' in navigator)) return;
        try {
          navigator.mediaSession.metadata = new MediaMetadata({ title: item.title, artist: 'Fabris Poet', artwork: thumb ? [{ src: thumb, sizes: '1280x720', type: 'image/jpeg' }] : [] });
          navigator.mediaSession.setActionHandler('play', () => m.play());
          navigator.mediaSession.setActionHandler('pause', () => m.pause());
          navigator.mediaSession.setActionHandler('seekto', (d) => { m.currentTime = d.seekTime; });
        } catch { /* lock screen controls are optional */ }
      });
    };
    const mount = (m, at = 0, resume = false) => {
      let media;
      if (m === 'watch') {
        media = h('video', { class: 'player', controls: !slot.closest('#fp-pip'), playsinline: true, preload: 'metadata', poster: thumb, src: videoUrl });
        media.autoPictureInPicture = true;   // leaving the app while it plays opens the phone's picture-in-picture window
        slot.replaceChildren(media);
      } else {
        const st = audioStage({ src: audioUrl, thumb, duration: item.duration, title: item.title, scene: sceneOn ? item.scene : null, bgUrl: data.mediaUrl(item.public_bg_key), lyrics: lyricLines });
        media = st.audio;
        slot.replaceChildren(st.el);
      }
      cur = { media, mode: m };
      wire(media);
      if (at > 0) media.addEventListener('loadedmetadata', () => { try { media.currentTime = at; } catch { /* the start stays */ } }, { once: true });
      if (resume) { const p = media.play(); if (p && p.catch) p.catch(() => {}); }
    };
    mount(mode);

    // The setting changed (here, on the profile page while this plays in the small window, or by signing in): change
    // over at once, from the same second.
    const follow = () => {
      const m = wanted();
      if (m === mode) return;
      const old = cur.media;
      const at = old.ended ? 0 : old.currentTime || 0;
      const was = !old.paused && !old.ended;
      clearEnd();
      old.pause();
      mode = m;
      mount(m, at, was);
      old.removeAttribute('src'); old.load();   // stop the other version downloading
    };
    P.on(window, 'fp:savedata', follow);
    P.onAuth(follow);

    const el = h('div', { class: 'player-wrap' }, slot);
    return { el, media: () => cur.media, play: () => (cur.media ? cur.media.play() : Promise.resolve()), current: () => cur };
  }
  const media = player.el;
  // Resume: a signed-in viewer who left part-way carries on from there. A finished item starts from the top. Nothing starts by
  // itself, except when the viewer tapped a card inside the site to get here (not a shared link, reload or back button).
  let resumed = false;
  let autoPending = !!arrival.auto && !ytLinkOnly;
  async function loadResume() {
    const s = getSession();
    if (resumed || ytLinkOnly || !s || s.user.is_anonymous || !player.current) return;
    resumed = true;
    const row = await data.getProgress(id);
    const c = player.current();
    const m = c && c.media;
    if (!m || !m.paused || (m.currentTime || 0) > 1) return;
    const begin = () => {
      if (!autoPending) return;
      autoPending = false;
      if (c.mode === 'watch' && navigator.connection && navigator.connection.saveData) return;   // no video by itself on data saver
      tracker.markAuto();
      m.play().catch(() => { /* the browser wants a tap: the play button is ready */ });
    };
    const at = resumePoint(row, Number.isFinite(m.duration) && m.duration > 0 ? m.duration : item.duration);
    if (!at) { begin(); return; }
    const go = () => { try { m.currentTime = at; toast(`Carrying on from ${fmtDur(at)}.`); } catch { /* the start stays */ } begin(); };
    if (m.readyState >= 1) go(); else m.addEventListener('loadedmetadata', go, { once: true });
  }
  loadResume();
  page.onAuth(loadResume);

  // The optional YouTube link: a menu item (in the three-dot menu) that opens YouTube. It does not play inside the app.
  const ytLink = ytId ? h('a', { class: 'mi', role: 'menuitem', href: `https://youtu.be/${ytId}`, target: '_blank', rel: 'noopener', onclick: () => data.recordOutbound(id) }, icon('yt'), 'Watch on YouTube') : null;
  /* Like and the comment button */
  let mine = new Set();
  const nLike = h('span', { class: 'n' }, '0');
  const nCom = h('span', { class: 'n' }, '0');
  const reactBtn = (type, label, n) => h('button', {
    class: 'react', 'data-type': type, 'aria-label': label, 'aria-pressed': 'false', disabled: !item.reactions_enabled, onclick: () => react(type),
  }, icon(type), n);
  const likeBtn = reactBtn('like', 'Like', nLike);
  const comBtn = h('button', { class: 'react', 'data-type': 'comment', 'aria-label': 'Comments', 'aria-expanded': 'false', onclick: () => toggleComments() }, icon('comment'), nCom);
  const views = h('span', {});

  const paintPressed = () => {
    likeBtn.setAttribute('aria-pressed', String(mine.has('like')));
  };
  const paintCounts = (row) => {
    nLike.textContent = String(row.n_like ?? 0);
    nCom.textContent = String(row.n_comments ?? 0);
    views.textContent = plural(row.n_views ?? 0, 'view');
    paintPressed();
  };
  async function refresh() {
    try { const row = await data.getItem(id); if (row) paintCounts(row); } catch { /* keep what is shown */ }
  }
  let mineSeq = 0; // a newer action always wins over a slower, older lookup
  async function loadMine() {
    const seq = ++mineSeq;
    const s = getSession();
    const found = s && !s.user.is_anonymous ? await data.myReactions(id, s.user.id).catch(() => null) : null;
    if (seq !== mineSeq) return;
    mine = new Set(found || []);
    paintPressed();
    refresh();
  }
  async function react(type) {
    const s = await requireAuth('react');
    if (!s) return;
    mineSeq++;
    try {
      if (mine.has(type)) { await data.clearReaction(id, s.user.id, type); mine.delete(type); }
      else { await data.setReaction(id, s.user.id, type); mine.add(type); }
      paintPressed();
      await refresh();
    } catch (e) { toast(data.friendly(e)); }
  }

  /* comments: one random comment rotates in a row under the actions; the row and the comment button open a sheet with all of them and the box to write */
  let rows = [];
  let open = false;
  let shown = -1;
  const list = h('div', { class: 'comments' });
  const text = h('textarea', { class: 'chat-input', placeholder: 'Write a comment', rows: 1, maxlength: 500, 'aria-label': 'Comment' });
  const grow = () => { text.style.height = 'auto'; text.style.height = Math.min(text.scrollHeight, 120) + 'px'; };
  text.addEventListener('input', grow);
  // Writing a comment needs an account: ask before they start typing, not after.
  text.addEventListener('focus', () => {
    if (isMember()) return;
    text.blur();
    requireAuth('comment').then((s) => { if (s) text.focus(); });
  });
  const send = h('button', { class: 'send', type: 'button', 'aria-label': 'Send comment', onclick: async () => {
    const body = text.value.trim();
    if (!body) return toast('Write something first.');
    const s = await requireAuth('comment');
    if (!s) return;
    send.disabled = true;
    try {
      // The name is the account name.
      await data.postComment(id, s.user.id, displayName().slice(0, 30), body);
      text.value = '';
      grow();
      await loadComments();
      refresh();
    } catch (e) { toast(data.friendly(e)); }
    send.disabled = false;
  } });
  send.innerHTML = ICON.send;
  send.addEventListener('pointerdown', (e) => e.preventDefault()); // keeps the keyboard open while sending
  const panel = h('div', { class: 'comment-panel' }, list,
    item.comments_enabled ? h('div', { class: 'chat' }, text, send) : h('p', { class: 'muted' }, 'Comments are closed for this poem.'));

  const commentEl = (c, withDelete) => h('div', { class: 'comment' },
    h('div', { class: 'who' }, h('strong', {}, c.nickname), h('span', { class: 'muted small' }, ' ' + fmtWhen(c.created_at)),
      withDelete && c.user_id === getSession()?.user?.id
        ? h('button', { class: 'btn link small', onclick: async () => { try { await data.deleteComment(c.id); await loadComments(); refresh(); } catch (e) { toast(data.friendly(e)); } } }, 'Delete')
        : null),
    h('p', {}, c.body));

  // the rotating row (hidden while there is no comment)
  const crowText = h('span', { class: 'crow-text' });
  const crowDots = h('span', { class: 'crow-dots', 'aria-hidden': 'true' });
  const crow = h('button', { class: 'crow', type: 'button', 'aria-label': 'Open the comments', onclick: () => toggleComments(true) },
    h('span', { class: 'crow-in' }, crowText), crowDots);
  crow.hidden = true;
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const showOne = (i) => {
    const c = rows[i];
    if (!c) { crow.hidden = true; return; }
    shown = i;
    crowText.replaceChildren(h('strong', {}, c.nickname), ' ' + c.body);
    crowDots.replaceChildren(...rows.slice(0, 5).map((_, k) => h('i', { class: k === i % 5 ? 'on' : '' })));
    crow.hidden = false;
  };
  const pick = () => {
    if (!rows.length) return -1;
    if (rows.length === 1) return 0;
    let n; do { n = Math.floor(Math.random() * rows.length); } while (n === shown);
    return n;
  };
  let timer = null;
  page.cleanup(() => clearInterval(timer));
  const startRotation = () => {
    clearInterval(timer); timer = null;
    if (reduceMotion || rows.length < 2) return;
    timer = setInterval(() => { if (!document.hidden && !open) { crowText.classList.add('out'); setTimeout(() => { showOne(pick()); crowText.classList.remove('out'); }, 220); } }, 5000);
  };

  // the sheet
  const sheetTitle = h('h2', {}, 'Comments');
  const sheetClose = h('button', { class: 'sheet-x', type: 'button', 'aria-label': 'Close the comments', onclick: () => toggleComments(false) }, icon('close'));
  const backdrop = h('div', { class: 'sheet-back', onclick: () => toggleComments(false) });
  const sheet = h('section', { class: 'csheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Comments', tabindex: '-1' }, h('div', { class: 'csheet-head' }, sheetTitle, sheetClose), panel);
  backdrop.hidden = true; sheet.hidden = true;
  const onSheetKey = (e) => { if (e.key === 'Escape') toggleComments(false); };
  page.cleanup(() => document.removeEventListener('keydown', onSheetKey));

  function paintComments() {
    list.replaceChildren(...(rows.length ? rows.map((c) => commentEl(c, true)) : [h('p', { class: 'muted' }, 'No comments yet. Be the first.')]));
    sheetTitle.textContent = rows.length ? `Comments \u00b7 ${rows.length}` : 'Comments';
    comBtn.setAttribute('aria-expanded', String(open));
    if (rows.length) { if (shown < 0 || shown >= rows.length) showOne(pick()); else showOne(shown); } else { shown = -1; crow.hidden = true; }
    startRotation();
  }
  async function loadComments() {
    try { rows = await data.listComments(id); }
    catch { list.replaceChildren(h('p', { class: 'muted' }, 'Comments could not be loaded.')); return; }
    paintComments();
  }
  function toggleComments(force) {
    open = typeof force === 'boolean' ? force : !open;
    sheet.hidden = !open; backdrop.hidden = !open;
    document.body.classList.toggle('sheet-open', open);
    if (open) { document.addEventListener('keydown', onSheetKey); sheet.focus(); } else document.removeEventListener('keydown', onSheetKey);
    comBtn.setAttribute('aria-expanded', String(open));
  }

  /* more from Fabris: the suggested items as a feed of cards below the player (a column on the right on a laptop) */
  const moreGrid = h('div', { class: 'pgrid sidegrid' });
  const moreBox = h('section', { class: 'more sidefeed' }, h('h2', {}, 'More from Fabris'), moreGrid);
  moreGrid.innerHTML = page.sk.cards(3);   // wireframe cards until the picks arrive
  let moreForMember = null;   // who the six were picked for: signing in on this page picks them again
  async function loadMore() {
    moreForMember = isMember();
    try {
      // Six picks in slot order, made by the database (migration 019). Before that update, or if it cannot answer, the section stays hidden.
      const [rows, all] = await Promise.all([data.relatedRanked(id), data.listItems()]);
      const by = new Map(all.map((r) => [r.id, r]));
      // An older pick can fall outside the list's limit, so it is fetched by itself.
      const picks = (await Promise.all((rows || []).map(async (r) => ({ played: r.played, it: by.get(r.item_id) || await data.getItem(r.item_id).catch(() => null) }))))
        .filter((x) => x.it);
      if (!page.alive()) return;
      if (!picks.length) { moreBox.hidden = true; return; }
      relatedFirst = (picks.find((x) => !x.played) || picks[0]).it;
      moreGrid.replaceChildren(...picks.map((x, i) => card(x.it, i + 1, 'related')));
      moreBox.hidden = false;
      page.reveal.add(moreGrid.querySelectorAll('.pcard'));
    } catch { moreBox.hidden = true; /* the section simply stays hidden */ }
  }

  /* page */
  const shareBtn = h('button', { class: 'react share', 'aria-label': 'Share', title: 'Share', onclick: async () => {
    const url = `${location.origin}/p/${id}`;
    if (navigator.share) { try { await navigator.share({ title: item.title, url }); } catch { /* cancelled */ } return; }
    try { await navigator.clipboard.writeText(url); toast('Link copied.'); } catch { toast(url); }
  } }, icon('share'), h('span', { class: 'lbl' }, 'Share'));

  // Download: choose Audio or Video. The Worker sends the file with a Content-Disposition, so the browser saves it
  // under the name we give. A version that does not exist yet shows greyed out. The Studio can switch downloads off per item.
  function openDownload() {
    const close = () => { document.removeEventListener('keydown', onKey); wrap.remove(); ctl.abort(); if (made) setTimeout(() => URL.revokeObjectURL(made), 60000); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const ctl = new AbortController();   // closing the window stops a conversion
    let made = null;                     // the MP3, once it is ready
    const fileOf = (key) => {
      const name = downloadName(item.title, extOf({ key }));
      const url = data.mediaUrl(key);
      return { name, href: `${url}${url.includes('?') ? '&' : '?'}download=${encodeURIComponent(name)}` };
    };
    const opt = (label, key, missing = 'Not available yet') => {
      if (!key) return h('span', { class: 'btn-go dl-opt off', 'aria-disabled': 'true' }, label, h('small', {}, missing));
      const f = fileOf(key);
      return h('a', { class: 'btn-go dl-opt', href: f.href, download: f.name, onclick: () => setTimeout(close, 400) },
        label, h('small', {}, extOf({ key }).toUpperCase()));
    };
    const save = (href, name) => { const a = h('a', { href, download: name }); document.body.append(a); a.click(); a.remove(); };
    // Audio is always offered as MP3. A file that is not one is fetched and converted on this device first.
    let busy = null;
    const audioNote = h('small', {}, 'MP3');
    const status = h('p', { class: 'muted small', role: 'status' });
    const makeMp3 = () => (busy ||= (async () => {
      const original = fileOf(audioKey);
      const name = downloadName(item.title, 'mp3');
      try {
        audioNote.textContent = 'Getting the file…';
        const res = await fetch(data.mediaUrl(audioKey), { signal: ctl.signal });
        if (!res.ok) throw new Error('not found');
        const blob = await res.blob();
        const { toMp3 } = await import('../shared/mp3.js');
        const mp3 = await toMp3(blob, { signal: ctl.signal, onProgress: (p) => { audioNote.textContent = `Making MP3 ${Math.round(p * 100)}%`; } });
        made = URL.createObjectURL(mp3);
        save(made, name);
        audioNote.textContent = 'MP3 saved ✓';
        status.textContent = 'Nothing saved? Tap Audio again.';
        return true;
      } catch (e) {
        if (ctl.signal.aborted) return false;
        audioNote.textContent = 'MP3';
        const ext = extOf({ key: audioKey }).toUpperCase();
        status.replaceChildren('The MP3 could not be made here. ', h('a', { href: original.href, download: original.name }, `Download the ${ext} file instead`), '.');
        busy = null;
        return false;
      }
    })());
    const audioOpt = !audioKey || extOf({ key: audioKey }) === 'mp3' ? opt('Audio', audioKey)
      : h('button', { class: 'btn-go dl-opt', type: 'button', onclick: () => { if (made) save(made, downloadName(item.title, 'mp3')); else makeMp3(); } }, 'Audio', audioNote);
    // both files: the browser is asked for one, then the other (it may ask once to allow several downloads)
    const bothOpt = audioKey && videoKey ? h('button', { class: 'btn-go dl-opt', type: 'button', onclick: () => {
      const video = fileOf(videoKey);
      save(video.href, video.name);
      if (extOf({ key: audioKey }) === 'mp3') { const a = fileOf(audioKey); setTimeout(() => save(a.href, a.name), 700); setTimeout(close, 1500); }
      else if (made) setTimeout(() => save(made, downloadName(item.title, 'mp3')), 700);
      else makeMp3();   // the window stays open until the MP3 is ready
    } }, 'Both', h('small', {}, 'Audio and video')) : null;
    const wrap = h('div', { class: 'invite', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Download', onclick: (e) => { if (e.target === wrap) close(); } },
      h('div', { class: 'invite-box' },
        h('button', { class: 'invite-x', type: 'button', 'aria-label': 'Close', onclick: close }, '×'),
        h('h2', {}, 'Download'),
        h('div', { class: 'dl-opts' }, audioOpt, opt('Video', videoKey), bothOpt), status));
    document.addEventListener('keydown', onKey);
    document.body.append(wrap);
  }
  // shown whenever downloads are allowed and at least one file can be downloaded (a YouTube video cannot be)
  const dlItem = item.allow_download === false || !(audioKey || videoKey) ? null
    : h('button', { class: 'mi', role: 'menuitem', type: 'button', onclick: () => { closeMenu(); openDownload(); } }, icon('download'), 'Download');

  // the three-dot menu: Watch on YouTube and Download, each only when it is available
  const menuItems = [ytLink, dlItem].filter(Boolean);
  let menuEl = null;
  const menuBtn = menuItems.length ? h('button', { class: 'react more-btn', type: 'button', 'aria-label': 'More actions', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => { e.stopPropagation(); if (menuEl) closeMenu(); else openMenu(); } }, icon('more')) : null;
  const onMenuAway = (e) => { if (menuEl && !menuEl.contains(e.target) && !menuBtn.contains(e.target)) closeMenu(); };
  const onMenuKey = (e) => { if (e.key === 'Escape') { closeMenu(); menuBtn.focus(); } };
  function closeMenu() {
    if (!menuEl) return;
    menuEl.remove(); menuEl = null;
    menuBtn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onMenuAway, true);
    document.removeEventListener('keydown', onMenuKey);
  }
  function openMenu() {
    menuEl = h('div', { class: 'ymenu', role: 'menu' }, ...menuItems);
    menuBar.append(menuEl);
    menuBtn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onMenuAway, true);
    document.addEventListener('keydown', onMenuKey);
  }

  const titleText = h('h1', {}, item.title);
  const titleBox = h('div', { class: 'ttl' }, titleText);
  const description = (item.description || '').trim() ? descBlock(item.description.trim()) : null;

  // Native replaceChildren() would print a missing item as the word "null", so only real items go in.
  const menuBar = h('div', { class: 'itembar' }, [likeBtn, comBtn, h('span', { class: 'grow' }), shareBtn, menuBtn].filter(Boolean));
  const info = h('div', { class: 'iteminfo' }, [
    titleBox,
    h('p', { class: 'meta' }, views, ' \u00b7 ', fmtAgo(item.published_at)),
    description ? description.el : null,
  ].filter(Boolean));
  // A flat list, so the player can stay pinned on a phone while the rest scrolls: player, title and description, actions, one comment, then the suggested feed.
  root.replaceChildren(h('div', { class: 'ig' }, media, info, menuBar, crow, moreBox), backdrop, sheet);
  paintCounts(item);
  paintComments();
  requestAnimationFrame(() => {
    slideTitle(titleBox, titleText);
    if (description) { description.fit(); page.on(window, 'resize', debounce(description.fit, 200)); }
  });
  loadComments();
  loadMore();
  loadMine();
  page.onAuth(() => { loadMine(); loadComments(); if (isMember() !== moreForMember) loadMore(); });
}