// Thumbnails: from a frame of the video version, from an uploaded image, or from the linked YouTube video's picture.
// Nothing is drawn by itself: no title cards.
// All are JPEG, at most 1280 px wide, so pages and link previews load fast.
const W = 1280;
const H = 720;

const toJpeg = (canvas, quality = 0.85) =>
  new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the image.'))), 'image/jpeg', quality));

function fit(srcW, srcH) {
  const scale = Math.min(1, W / srcW);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(srcW * scale));
  c.height = Math.max(1, Math.round(srcH * scale));
  return c;
}

// Draws a picture to fill a w x h box (cover). zoom 1 to 3 enlarges it; ox and oy (-1 to 1) slide it inside the box.
export function drawCover(ctx, src, sw, sh, w, h, zoom = 1, ox = 0, oy = 0) {
  const base = Math.max(w / sw, h / sh) * Math.max(1, zoom);
  const dw = sw * base; const dh = sh * base;
  const x = (w - dw) / 2 + ox * ((dw - w) / 2);
  const y = (h - dh) / 2 + oy * ((dh - h) / 2);
  ctx.drawImage(src, x, y, dw, dh);
}

// Every thumbnail is a 16:9 card, so the home page grid and link previews all line up. A reel's is the other way up (9:16).
const sizeOf = (portrait) => (portrait ? [H, W] : [W, H]);
export async function thumbFromBitmap(bmp, { zoom = 1, ox = 0, oy = 0, portrait = false } = {}) {
  const [tw, th] = sizeOf(portrait);
  const c = document.createElement('canvas');
  c.width = tw; c.height = th;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#14121a'; ctx.fillRect(0, 0, tw, th);
  drawCover(ctx, bmp, bmp.width, bmp.height, tw, th, zoom, ox, oy);
  return toJpeg(c);
}

export async function thumbFromImage(file) {
  const bmp = await createImageBitmap(file);
  try { return await thumbFromBitmap(bmp); } finally { bmp.close?.(); }
}

// A frame of a video as a 16:9 card. With no time given it takes a frame near the start; with one it goes exactly there.
export function thumbFromVideo(blob, at, { portrait = false } = {}) {
  const [tw, th] = sizeOf(portrait);
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(blob);
    const fail = () => { URL.revokeObjectURL(url); reject(new Error('Could not read a frame from the video.')); };
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.onerror = fail;
    v.onloadedmetadata = () => { v.currentTime = at == null ? Math.min(1, (v.duration || 2) / 2) : Math.max(0, Math.min(at, (v.duration || 1) - 0.1)); };
    v.onseeked = async () => {
      try {
        const c = document.createElement('canvas');
        c.width = tw; c.height = th;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#14121a'; ctx.fillRect(0, 0, tw, th);
        drawCover(ctx, v, v.videoWidth || tw, v.videoHeight || th, tw, th);
        URL.revokeObjectURL(url);
        resolve(await toJpeg(c));
      } catch { fail(); }
    };
    v.src = url;
  });
}

// The picture of a linked YouTube video, as a 16:9 card. The largest one YouTube has is used (the 4:3 ones are cropped,
// which takes away their black bars). Throws when none can be read.
const YT_SIZES = ['maxresdefault', 'sddefault', 'hqdefault'];
async function ytBitmap(url) {
  try {
    const r = await fetch(url, { mode: 'cors', cache: 'no-store' });
    if (!r.ok) return null;
    return await createImageBitmap(await r.blob());
  } catch {
    // some browsers only allow it as an image with crossorigin set
    const img = await new Promise((resolve) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => resolve(i); i.onerror = () => resolve(null); i.src = url; });
    if (!img) return null;
    try { return await createImageBitmap(img); } catch { return null; }
  }
}
export async function thumbFromYouTube(videoId, { portrait = false } = {}) {
  for (const size of YT_SIZES) {
    const bmp = await ytBitmap(`https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/${size}.jpg`);
    if (!bmp) continue;
    if (bmp.width <= 120) { bmp.close?.(); continue; }    // YouTube's grey "no picture" stand-in
    try { return await thumbFromBitmap(bmp, { portrait }); }
    catch { throw new Error('YouTube did not let the picture be copied. Save it from YouTube and upload it as an image.'); }
    finally { bmp.close?.(); }
  }
  throw new Error('Could not get the picture of the YouTube video.');
}
