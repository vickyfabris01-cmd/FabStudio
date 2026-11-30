// The "Screen settings" card (the animated screen) on the page of an audio item:
//   - switch the animated screen on, choose its background picture, preview any moment, use a frame as the thumbnail
//   (Lyrics are no longer made here: they are part of the video, made elsewhere. The item page has a "Lyrics available" switch.)
// The page passes in what it already has (the item, the database helpers), so this file does not import the page.
import { h, toast, fmtDur } from './ui.js';
import { drawScene, defaultScene, SCENE_W, SCENE_H } from '../../shared/scene.js';
import { pickThumbnail } from './thumb-picker.js';

const wide = window.matchMedia('(min-width: 900px)');

// Helpers for the settings panel.
function helpers(ctx) {
  const { id, db, now, syncSoon, fetchMedia, changed } = ctx;
  const update = async (patch, republish = false) => {
    await db.items.update(id, { ...patch, updatedAt: now(), dirty: 1, ...(republish && ctx.item.status === 'published' ? { needsRepublish: 1 } : {}) });
    syncSoon();
    await changed();
  };
  const audioBlob = async () => {
    const cur = await db.items.get(id);
    if (cur.blob) return cur.blob;
    if (!navigator.onLine) throw new Error('This needs internet.');
    return fetchMedia(cur.mediaKey);
  };
  return { update, audioBlob };
}

// ctx: { id, item, db, now, syncSoon, fetchMedia, putAlt, changed() }
export function scenePanel(ctx) {
  const { id, db } = ctx;
  const item = ctx.item;
  const scene = item.scene || null;
  const box = h('div', { class: 'panel' });
  const { update, audioBlob } = helpers(ctx);

  // ---------- off: one button
  if (!scene) {
    const on = h('button', { class: 'btn', type: 'button' }, 'Use the animated screen');
    on.onclick = () => update({ scene: defaultScene() }, true);
    box.append(h('h3', {}, 'Screen settings'),
      h('p', { class: 'muted small' }, 'Instead of a still picture, listeners see a moving screen: your background picture, the title and sound bars that follow the music. It adds no download for listeners.'), on);
    return box;
  }

  // ---------- on: preview
  const cv = h('canvas', { class: 'sc-preview', width: SCENE_W / 2, height: SCENE_H / 2, 'aria-label': 'Preview of the animated screen' });
  const dur = item.duration || 1;
  const at = h('input', { type: 'range', min: '0', max: String(dur), step: '0.1', value: '0', 'aria-label': 'Moment to preview' });
  const atLabel = h('span', { class: 'muted small' }, '0:00');
  let bgImg = null;
  let markImg = null;
  const paint = () => {
    const c = cv.getContext('2d');
    c.save();
    c.scale(cv.width / SCENE_W, cv.height / SCENE_H);
    const t = Number(at.value);
    drawScene(c, SCENE_W, SCENE_H, { t, bars: Array.from({ length: 32 }, (_, i) => 0.15 + 0.5 * Math.abs(Math.sin(t * 2 + i * 0.5))), title: item.title, bg: bgImg, mark: markImg });
    c.restore();
    atLabel.textContent = fmtDur(t);
  };
  at.oninput = paint;
  (async () => {
    try { markImg = await createImageBitmap(await (await fetch('/studio/icons/mark.png')).blob()); } catch { /* no logo */ }
    if (item.bgBlob) bgImg = await createImageBitmap(item.bgBlob).catch(() => null);
    paint();
  })();

  // ---------- background picture
  const pickBg = h('button', { class: 'btn small', type: 'button' }, item.bgKey ? 'Change background picture' : 'Choose background picture');
  pickBg.onclick = async () => {
    const r = await pickThumbnail({ imageOnly: true, heading: 'Background picture' });
    if (!r) return;
    await update({ bgBlob: r.blob, bgKey: `thumbs/${id}.bg.jpg`, bgPending: 1, publicBgKey: null, scene: { ...scene } }, true);
  };
  const dropBg = item.bgKey ? h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
    await update({ bgBlob: undefined, bgKey: null, bgPending: 0, publicBgKey: null, scene: { ...scene } }, true);
  } }, 'Remove background picture') : null;

  // ---------- use the thumbnail as the background picture
  const useThumb = h('button', { class: 'btn small', type: 'button' }, 'Use thumbnail as background');
  useThumb.onclick = async () => {
    // A title thumbnail or a frame of this screen already has writing on it, and the screen draws the title itself.
    if ((item.thumbKind === 'title' || item.thumbKind === 'scene') && !confirm('This thumbnail already has the title on it, and the screen draws the title too. Use it anyway?')) return;
    useThumb.disabled = true;
    try {
      const cur = await db.items.get(id);
      let blob = cur.thumbBlob;
      if (!blob || !blob.size) {
        if (!cur.thumbKey) throw new Error('This item has no thumbnail yet.');
        if (!navigator.onLine) throw new Error('This needs internet.');
        blob = await ctx.fetchMedia(cur.thumbKey);
      }
      await update({ bgBlob: blob, bgKey: `thumbs/${id}.bg.jpg`, bgPending: 1, publicBgKey: null, scene: { ...scene } }, true);
      toast('The thumbnail is now the background.');
    } catch (e) { toast(e.message || String(e)); useThumb.disabled = false; }
  };

  // ---------- use a frame as the thumbnail
  const useFrame = h('button', { class: 'btn small', type: 'button' }, 'Use this moment as the thumbnail');
  useFrame.onclick = async () => {
    const out = document.createElement('canvas');
    out.width = 1280; out.height = 720;
    drawScene(out.getContext('2d'), 1280, 720, { t: Number(at.value), bars: new Array(32).fill(0.1), title: item.title, bg: bgImg, mark: markImg });
    const blob = await new Promise((r) => out.toBlob(r, 'image/jpeg', 0.88));
    await update({ thumbBlob: blob, thumbPending: 1, thumbKind: 'scene' }, true);
    toast('Thumbnail updated.');
  };

  const off = h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
    if (!confirm('Go back to the still thumbnail with simple bars?')) return;
    await update({ scene: null }, true);
  } }, 'Turn off animated screen');

  box.append(h('h3', {}, 'Screen settings'), cv,
    h('div', { class: 'row' }, at, atLabel),
    h('div', { class: 'stack' }, pickBg, useThumb, dropBg, useFrame),
    h('div', { class: 'stack' }, off));
  return box;
}