// The profile page (/profile/): your photo, your name, what you played, your likes and comments, and deleting your account.
//  - Photo: from Google at sign-in. "Upload photo" replaces it, "Use Google photo" brings it back.
//  - Name: edited in place. The Save button only appears once the name has changed.
//  - Save data by listening: the switch, with how it works.
//  - History: the same cards as the home page History row, with a small x to remove one from the list.
//  - Likes / Comments: a small switch over a box that shows the three newest rows and scrolls inside for older ones.
import { initAuth, isMember, getSession, displayName, onAvatar, updateDisplayName, deleteMyAccount, signInMethod,
  avatarNode, googleAvatar, hasCustomAvatar, setCustomAvatar, clearCustomAvatar, saveDataSwitch } from './auth-ui.js';
import { h, toast, fmtDur, fmtWhen } from '../shared/dom.js';
import * as data from './data.js';

const PAGE_HTML = `
    <h1 class="sr">Your profile</h1>
    <section class="pf-head">
      <button id="avbtn" class="pf-avbtn" type="button" aria-label="Change your photo" aria-haspopup="menu" aria-expanded="false">
        <span id="avslot"></span>
        <span class="pf-pen" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg></span>
      </button>
      <input id="avfile" type="file" accept="image/*" hidden>
      <form id="nameform" class="pf-nameform" novalidate>
        <input id="name" type="text" maxlength="30" autocomplete="nickname" placeholder="Your name" aria-label="Your name">
        <button id="save" class="pf-pill primary" type="submit" hidden>Save</button>
      </form>
      <p id="msg" class="error" role="alert"></p>
      <p class="muted small" id="who"></p>
    </section>

    <section class="pf-save">
      <div class="pf-savehead"><h2>Save data by listening</h2><span id="saveslot"></span></div>
      <p class="muted small">Every poem comes as a video and as audio. This chooses which one plays.</p>
      <ul class="muted small">
        <li><b>Off:</b> poems play as video.</li>
        <li><b>On:</b> poems play as audio only, with the picture or animated screen. This uses much less data.</li>
        <li>Switching while a poem is playing carries on from the same second.</li>
        <li>Your choice is saved to your account.</li>
        <li>Live shows and downloads are not changed.</li>
      </ul>
    </section>

    <section class="controw pf-sec" id="histcard" hidden>
      <div class="pf-sechead"><h2>History</h2></div>
      <div class="contlist" id="hist"></div>
    </section>

    <section class="pf-sec">
      <div class="pf-sechead">
        <div class="pf-seg" role="tablist" aria-label="Your likes and comments">
          <button id="tab-likes" type="button" role="tab" aria-selected="true" aria-controls="box">Likes</button>
          <button id="tab-comments" type="button" role="tab" aria-selected="false" aria-controls="box">Comments</button>
        </div>
        <span class="muted small" id="cnt"></span>
      </div>
      <div class="pf-box" id="box" role="tabpanel" aria-live="polite"></div>
    </section>

    <section class="pf-danger">
      <h2>Delete account</h2>
      <p class="muted small">This removes your account, your comments, reactions and views. It cannot be undone.</p>
      <button id="del" class="pf-pill danger-btn" type="button">Delete account</button>
    </section>
`;

let root = null;                                  // this page's <main>
const $ = (id) => root.querySelector('#' + id);
let savedName = '';

function say(text, ok) {
  const m = $('msg');
  m.textContent = text || '';
  m.className = ok ? 'muted small' : 'error';
}

function friendly(e) {
  const m = String(e?.message || e || '');
  if (/Failed to fetch|NetworkError/i.test(m)) return 'No connection. Please try again.';
  if (/bad name/i.test(m)) return 'Use 1 to 30 characters for your name.';
  if (/bad photo/i.test(m)) return 'That photo could not be used. Try another.';
  if (/not signed in/i.test(m)) return 'Please sign in again.';
  if (/owner account/i.test(m)) return 'This account cannot be deleted here.';
  if (/function .* does not exist|schema cache/i.test(m)) return 'This feature is not set up yet. The database update has not been run.';
  return m || 'Something went wrong.';
}

/* ---------- delete account ---------- */
function confirmDelete() {
  const box = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', placeholder: 'Type DELETE', 'aria-label': 'Type DELETE to confirm' });
  const msg = h('p', { class: 'error', role: 'alert' });
  const go = h('button', { class: 'btn danger-btn', type: 'button', disabled: true }, 'Delete forever');
  const dlg = h('dialog', { class: 'sheet' }, h('div', { class: 'sheet-body' },
    h('h2', {}, 'Delete your account?'),
    h('p', { class: 'muted' }, 'Your account, comments, reactions and views will be removed for good. This cannot be undone.'),
    box, msg, go,
    h('button', { class: 'btn link', type: 'button', onclick: () => dlg.close() }, 'Cancel')));
  box.addEventListener('input', () => { go.disabled = box.value.trim().toUpperCase() !== 'DELETE'; });
  go.addEventListener('click', async () => {
    go.disabled = true; box.disabled = true;
    msg.textContent = '';
    try {
      await deleteMyAccount();
      location.replace('/');
    } catch (e) {
      msg.textContent = friendly(e);
      box.disabled = false; go.disabled = false;
    }
  });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

/* ---------- photo ---------- */
// Crops the middle square of the picked picture and shrinks it to 192 px, so what is stored stays a few kilobytes.
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const c = document.createElement('canvas');
      c.width = c.height = 192;
      c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 192, 192);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad photo')); };
    img.src = url;
  });
}

function paintAvatar() { $('avslot').replaceChildren(avatarNode('xl')); }

function photoMenu() {
  const btn = $('avbtn');
  if (btn.nextElementSibling?.classList.contains('acct-menu')) { btn.nextElementSibling.remove(); btn.setAttribute('aria-expanded', 'false'); return; }
  const close = () => { menu.remove(); btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', onKey); };
  const away = (e) => { if (!menu.contains(e.target) && !btn.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') { close(); btn.focus(); } };
  const items = [h('button', { class: 'acct-item', type: 'button', role: 'menuitem', onclick: () => { close(); $('avfile').click(); } }, 'Upload photo')];
  if (hasCustomAvatar()) {
    items.push(h('button', { class: 'acct-item', type: 'button', role: 'menuitem', onclick: async () => {
      close();
      try { await clearCustomAvatar(); toast(googleAvatar() ? 'Using your Google photo.' : 'Photo removed.'); } catch (e) { toast(friendly(e)); }
    } }, googleAvatar() ? 'Use Google photo' : 'Remove photo'));
  }
  const menu = h('div', { class: 'acct-menu pf-photomenu', role: 'menu' }, items);
  btn.after(menu);
  btn.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', away, true);
  document.addEventListener('keydown', onKey);
}

/* ---------- history ---------- */
function thumbOf(key) {
  const u = data.mediaUrl(key);
  return u ? h('img', { src: u, alt: '', loading: 'lazy' }) : h('span', { class: 'ph' });
}

async function loadHistory() {
  try {
    const rows = await data.myHistory(12);
    if (!rows.length) return;
    const list = $('hist');
    list.replaceChildren(...rows.map((r) => {
      const pct = r.last_finished ? 100 : (r.item_duration ? Math.min(100, Math.round((r.last_position / r.item_duration) * 100)) : 0);
      const t = r.public_thumb_key ? data.mediaUrl(r.public_thumb_key) : '';
      const wrap = h('div', { class: 'pf-h' },
        h('a', { class: 'contcard', href: `/p/${r.item_id}`, 'aria-label': `${r.last_finished ? 'Play again' : 'Continue'} ${r.title || 'Untitled'}` },
          t ? h('img', { src: t, alt: '', loading: 'lazy' }) : h('div', { class: 'ph' }),
          h('span', { class: 'ct' }, r.title || 'Untitled'),
          h('span', { class: 'cbar' }, h('i', { style: `width:${pct}%` })),
          h('span', { class: 'cm' }, r.last_finished ? 'Finished' : `${fmtDur(r.last_position)} of ${fmtDur(r.item_duration)}`)));
      return wrap;
    }));
    $('histcard').hidden = false;
  } catch { /* the row stays hidden (for example before the database update is run) */ }
}

/* ---------- likes and comments ---------- */
const lists = { likes: null, comments: null };   // null = loading, array = loaded, string = error text
let tab = 'likes';

const heart = () => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.600-7 10-7 10z');
  s.append(p);
  return s;
};

function row(r, kind) {
  return h('a', { class: 'pf-row', href: `/p/${r.item_id}` },
    thumbOf(r.public_thumb_key),
    h('div', { class: 'txt' },
      h('b', {}, r.title || 'Untitled'),
      kind === 'comments' ? h('span', { class: 'cmt' }, r.body) : null,
      h('span', { class: 'muted small' }, r.at ? fmtWhen(r.at) : '')),
    kind === 'likes' ? h('span', { class: 'pf-chip' }, heart(), 'Liked') : null);
}

function paintList() {
  const box = $('box');
  const rows = lists[tab];
  if (rows === null) { box.replaceChildren(h('p', { class: 'pf-empty' }, 'Loading…')); $('cnt').textContent = ''; return; }
  if (typeof rows === 'string') { box.replaceChildren(h('p', { class: 'pf-empty' }, rows)); $('cnt').textContent = ''; return; }
  if (!rows.length) {
    box.replaceChildren(h('p', { class: 'pf-empty' }, tab === 'likes' ? 'No likes yet. Tap the heart on a poem you enjoy.' : 'No comments yet. Say something on a poem you enjoy.'));
    $('cnt').textContent = '';
    return;
  }
  box.replaceChildren(...rows.map((r) => row(r, tab)));
  $('cnt').textContent = `${rows.length}${rows.length >= 20 ? '+' : ''} total`;
}

function setTab(next) {
  tab = next;
  for (const t of ['likes', 'comments']) $('tab-' + t).setAttribute('aria-selected', String(t === next));
  $('box').scrollTop = 0;
  paintList();
}

async function loadLists() {
  data.myLikes(20).then((r) => { lists.likes = r; }, async () => {
    // before migration 017: fall back to the older list and keep the liked ones
    try { lists.likes = (await data.myReactionsList(50)).filter((r) => r.liked).slice(0, 20); } catch (e) { lists.likes = friendly(e); }
  }).then(paintList);
  data.myComments(20).then((r) => { lists.comments = r; }, (e) => { lists.comments = friendly(e); }).then(paintList);
}

/* ---------- start ---------- */
export async function mount(page) {
  root = page.view;
  lists.likes = null; lists.comments = null; tab = 'likes';
  await initAuth();
  if (!page.alive()) return;
  if (!isMember()) { location.replace('/auth/?next=' + encodeURIComponent('/profile/')); return; }
  root.innerHTML = PAGE_HTML;
  const u = getSession().user;
  savedName = displayName();
  $('who').textContent = `${u.email || 'Signed in'} · ${signInMethod()}`;
  $('name').value = savedName;
  paintAvatar();
  page.cleanup(onAvatar(paintAvatar));
  $('saveslot').replaceChildren(saveDataSwitch());
  // the Back button in the header goes back where the viewer came from
  page.on(document.getElementById('tb-back'), 'click', (e) => { if (history.length > 1) { e.preventDefault(); history.back(); } });

  // Name: Save shows only when there is something to save.
  const dirty = () => { const v = $('name').value.trim(); $('save').hidden = !(v && v !== savedName); };
  $('name').addEventListener('input', () => { say(''); dirty(); });
  $('nameform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('name').value.trim();
    say('');
    if (!name) return say('Enter a name.');
    if (name.length > 30) return say('Use 30 characters or fewer.');
    if (name === savedName) return;
    const btn = $('save');
    btn.disabled = true;
    say('Saving…', true);
    try {
      savedName = await updateDisplayName(name);
      $('name').value = savedName;
      say('');
      toast('Name saved.');
    } catch (err) { say(friendly(err)); }
    btn.disabled = false;
    dirty();
  });

  // Photo
  $('avbtn').addEventListener('click', photoMenu);
  $('avfile').addEventListener('change', async () => {
    const file = $('avfile').files[0];
    $('avfile').value = '';
    if (!file) return;
    if (!/^image\//.test(file.type)) return toast('Pick a photo (an image file).');
    try { await setCustomAvatar(await shrinkPhoto(file)); toast('Photo changed.'); } catch (e) { toast(friendly(e)); }
  });

  $('tab-likes').addEventListener('click', () => setTab('likes'));
  $('tab-comments').addEventListener('click', () => setTab('comments'));
  $('del').addEventListener('click', confirmDelete);
  paintList();
  loadHistory();
  loadLists();
  page.onAuth((s) => { if (!s) page.nav('/', 'replace'); });
}
