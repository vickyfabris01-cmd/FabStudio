// Small UI helpers: element builder, formatting, toast, audio player button.

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (['value', 'checked', 'selected', 'disabled'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(kid));
  }
  return el;
}

export const fmtDur = (s) => {
  s = Math.max(0, Math.round(s || 0));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};
export const fmtSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
export const fmtDate = (iso) =>
  new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// "just now", "5 mins ago", "2 hrs ago", "3 days ago", then the date once it is a month old.
export function fmtAgo(iso) {
  const t = Date.parse(iso);
  if (!t) return '';
  const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (sec < 60) return 'just now';
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min${m === 1 ? '' : 's'} ago`;
  const hr = Math.round(m / 60);
  if (hr < 24) return `${hr} hr${hr === 1 ? '' : 's'} ago`;
  const d = Math.round(hr / 24);
  if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function extFor(mime = '', name = '') {
  const m = mime.toLowerCase();
  if (m.includes('webm')) return 'webm';
  if (m.startsWith('video/') && m.includes('mp4')) return 'mp4'; // an MP4 video is not audio
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'm4a';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('wav')) return 'wav';
  const e = (name.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return e.length >= 2 && e.length <= 5 ? e : 'bin';
}

let toastTimer;
export function toast(msg) {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', role: 'status' });
    document.body.append(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
}

// Duration of an audio blob. MediaRecorder WebM files report Infinity, hence the seek trick.
export function probeDuration(blob) {
  return new Promise((resolve) => {
    const a = new Audio();
    const url = URL.createObjectURL(blob);
    let finished = false;
    const done = (v) => {
      if (finished) return;
      finished = true;
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(v) ? v : 0);
    };
    a.preload = 'metadata';
    a.onloadedmetadata = () => {
      if (a.duration === Infinity) {
        a.currentTime = 1e101;
        a.ontimeupdate = () => { a.ontimeupdate = null; done(a.duration); };
      } else done(a.duration);
    };
    a.onerror = () => done(0);
    a.src = url;
    setTimeout(() => done(0), 8000);
  });
}

// A play/stop button. `getBlob` is async and may return null (file not on this device yet).
let stopActive = null;
export function playButton(getBlob) {
  const b = h('button', { class: 'btn small', 'aria-label': 'Play' }, '▶');
  let audio = null;
  let url = null;
  const reset = () => {
    if (audio) { audio.pause(); audio = null; }
    if (url) { URL.revokeObjectURL(url); url = null; }
    b.textContent = '▶';
    if (stopActive === reset) stopActive = null;
  };
  b.onclick = async () => {
    if (audio) return reset();
    if (stopActive) stopActive();
    b.textContent = '…';
    const blob = await getBlob();
    if (!blob) { b.textContent = '▶'; return toast('Not on this device yet. Connect to the internet to download it.'); }
    url = URL.createObjectURL(blob);
    audio = new Audio(url);
    audio.onended = reset;
    audio.onerror = () => { reset(); toast('This audio could not be played.'); };
    stopActive = reset;
    b.textContent = '■';
    audio.play().catch(reset);
  };
  return b;
}

/* ---------- Studio reorganisation helpers ---------- */
const NS = 'http://www.w3.org/2000/svg';
const svg = (paths, size = 24) => {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size);
  s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2');
  s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
  for (const d of paths) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.append(p); }
  return s;
};
export const micIcon = (size) => svg(['M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z', 'M5 11a7 7 0 0 0 14 0', 'M12 18v3'], size);
export const uploadIcon = (size) => svg(['M12 16V4', 'M7 9l5-5 5 5', 'M5 20h14'], size);
export const dotsIcon = (size) => svg(['M12 5.5v.01', 'M12 12v.01', 'M12 18.5v.01'], size);
// Same icons as the public poem page, so the two sides look alike.
export const eyeIcon = (size = 16) => svg(['M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0', 'M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6'], size);
export const loveIcon = (size = 16) => svg(['M19.5 12.572l-7.5 7.428l-7.5 -7.428a5 5 0 1 1 7.5 -6.566a5 5 0 1 1 7.5 6.572'], size);
export const likeIcon = (size = 16) => svg(['M7 11v8a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1v-7a1 1 0 0 1 1 -1h3a4 4 0 0 0 4 -4v-1a2 2 0 0 1 4 0v5h3a2 2 0 0 1 2 2l-1 5a2 2 0 0 1 -2 2h-7a3 3 0 0 1 -3 -3'], size);
export const commentIcon = (size = 16) => svg(['M3 20l1.3 -3.9a9 8 0 1 1 3.4 2.9l-4.7 1'], size);
export const shareIcon = (size = 22) => svg(['M6 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0', 'M18 6m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0', 'M18 18m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0', 'M8.7 10.7l6.6 -3.4', 'M8.7 13.3l6.6 3.4'], size);
export const gearIcon = (size = 18) => svg(['M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065z', 'M9 12a3 3 0 1 0 6 0a3 3 0 0 0 -6 0'], size);
export const linkIcon = (size = 18) => svg(['M9 15l6 -6', 'M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464', 'M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463'], size);
export const sendIcon = (size = 18) => svg(['M10 14l11 -11', 'M21 3l-6.5 18a.55 .55 0 0 1 -1 0l-3.5 -7l-7 -3.5a.55 .55 0 0 1 0 -1l18 -6.5'], size);
export const pencilIcon = (size = 18) => svg(['M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4', 'M13.5 6.5l4 4'], size);
export const playIcon = (size = 22) => { const s = svg(['M8 5v14l11 -7z'], size); s.setAttribute('fill', 'currentColor'); return s; };
export const pauseIcon = (size = 22) => { const s = svg([], size); s.setAttribute('fill', 'currentColor'); for (const x of [6, 14]) { const r = document.createElementNS(NS, 'rect'); r.setAttribute('x', x); r.setAttribute('y', 5); r.setAttribute('width', 4); r.setAttribute('height', 14); r.setAttribute('rx', 1); s.append(r); } return s; };
export const stopIcon = (size = 18) => { const s = svg([], size); s.setAttribute('fill', 'currentColor'); const r = document.createElementNS(NS, 'rect'); r.setAttribute('x', 6); r.setAttribute('y', 6); r.setAttribute('width', 12); r.setAttribute('height', 12); r.setAttribute('rx', 2); s.append(r); return s; };

// A modal box over the page. Close it with the returned close(); listen for 'modal-close' on box.
export function openModal(...kids) {
  const back = h('div', { class: 'modal-back', onclick: (e) => { if (e.target === back) close(); } });
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' }, kids);
  back.append(box);
  document.body.append(back);
  const close = () => { if (!back.isConnected) return; back.remove(); box.dispatchEvent(new CustomEvent('modal-close')); };
  return { close, box };
}

// A small menu under a button. The button's parent must be position: relative (.menuwrap).
export function popMenu(btn, items) {
  const wrap = btn.parentElement;
  const old = wrap.querySelector('.menu');
  if (old) { old.remove(); return; }
  document.querySelectorAll('.menu').forEach((m) => m.remove());
  const away = (e) => { if (!menu.contains(e.target) && !btn.contains(e.target)) close(); };
  const close = () => { menu.remove(); document.removeEventListener('click', away, true); };
  const menu = h('div', { class: 'menu', role: 'menu' }, items.map((it) => h('button', {
    class: 'menu-item' + (it.danger ? ' danger' : ''), role: 'menuitem', type: 'button',
    onclick: (e) => { e.stopPropagation(); close(); it.onclick(); },
  }, it.label)));
  menu.addEventListener('click', (e) => e.stopPropagation());
  wrap.append(menu);
  setTimeout(() => document.addEventListener('click', away, true), 0);
}

// A file shown as a pill. Tap plays it (or runs onOpen). Press and hold shows a Delete button.
export function fileChip({ label, sub, getBlob, onOpen, onDelete }) {
  const icon = h('span', { class: 'chip-ic', 'aria-hidden': 'true' }, onOpen ? '◉' : '▶');
  const main = h('button', { class: 'chip-main', type: 'button' }, icon, h('span', {}, label), sub ? h('span', { class: 'chip-s' }, sub) : null);
  const del = h('button', { class: 'chip-del', type: 'button', hidden: true }, 'Delete');
  const wrap = h('div', { class: 'chip' }, main, del);
  let audio = null; let url = null; let press = null; let longed = false; let armTimer = null;
  const reset = () => {
    if (audio) { audio.pause(); audio = null; }
    if (url) { URL.revokeObjectURL(url); url = null; }
    icon.textContent = onOpen ? '◉' : '▶';
    if (stopActive === reset) stopActive = null;
  };
  const disarm = () => { del.hidden = true; clearTimeout(armTimer); };
  const arm = () => { del.hidden = false; clearTimeout(armTimer); armTimer = setTimeout(disarm, 5000); };
  main.addEventListener('pointerdown', () => { longed = false; press = setTimeout(() => { longed = true; arm(); }, 500); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) main.addEventListener(ev, () => clearTimeout(press));
  main.addEventListener('contextmenu', (e) => e.preventDefault());
  main.onclick = async () => {
    if (longed) { longed = false; return; }
    if (!del.hidden) return disarm();
    if (onOpen) return onOpen();
    if (audio) return reset();
    if (stopActive) stopActive();
    icon.textContent = '…';
    const blob = await getBlob();
    if (!blob) { icon.textContent = '▶'; return toast('Not on this device yet. Connect to the internet to download it.'); }
    url = URL.createObjectURL(blob);
    audio = new Audio(url);
    audio.onended = reset;
    audio.onerror = () => { reset(); toast('This audio could not be played.'); };
    stopActive = reset;
    icon.textContent = '■';
    audio.play().catch(reset);
  };
  del.onclick = () => { disarm(); reset(); onDelete(); };
  return wrap;
}

// Bottom tab icons.
const TAB_PATHS = {
  studio: ['M4 10v4', 'M8 6v12', 'M12 3v18', 'M16 8v8', 'M20 11v2'],
  poems: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'],
  live: ['M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0', 'M7.8 7.8a6 6 0 0 0 0 8.4', 'M16.2 7.8a6 6 0 0 1 0 8.4', 'M4.9 4.9a10 10 0 0 0 0 14.2', 'M19.1 4.9a10 10 0 0 1 0 14.2'],
  performance: ['M4 20h16', 'M6 16v-5', 'M10 16V7', 'M14 16v-8', 'M18 16v-3'],
  home: ['M5 12l7-7l7 7', 'M6 10v9h4v-5h4v5h4v-9'],
  more: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  bake: ['M12 3c3 3 5 5.5 5 9a5 5 0 0 1-10 0c0-1.5.6-2.8 1.6-3.8.2 1.2.9 2 1.9 2.3C10 8 10.6 5.4 12 3z'],
  site: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5H5V6h5'],
  posts: ['M4 10v4', 'M8 6v12', 'M12 3v18', 'M16 8v8', 'M20 11v2'],
  chevron: ['M9 6l6 6-6 6'],
  back: ['M15 6l-6 6 6 6'],
  sync: ['M20 11a8 8 0 0 0-14.9-3', 'M4 4v4h4', 'M4 13a8 8 0 0 0 14.9 3', 'M20 20v-4h-4'],
  mic: ['M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z', 'M5 11a7 7 0 0 0 14 0', 'M12 18v3'],
  tag: ['M3 12V4h8l9 9-8 8z', 'M7.5 8.5h.01'],
  sparkles: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z'],
  image: ['M4 5h16v14H4z', 'M4 15l4-4 5 5 3-3 4 4', 'M9 9h.01'],
  send: ['M4 12l16-8-6 16-3-7z'],
  settings: ['M4 6h2', 'M10 6h10', 'M8 4a2 2 0 1 0 0 4a2 2 0 1 0 0-4', 'M4 12h10', 'M18 12h2', 'M16 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4', 'M4 18h2', 'M10 18h10', 'M8 16a2 2 0 1 0 0 4a2 2 0 1 0 0-4'],
};
export const tabIcon = (name, size = 22) => svg(TAB_PATHS[name] || [], size);