// Makes an MP3 away from the page, so the screen stays responsive. Sound arrives in pieces and goes into one encoder.
importScripts('./vendor/lame.iife.js');

const KBPS = 192;
const BLOCK = 1152 * 20;
let encoder = null;
let channels = 2;
const out = [];

const toInt16 = (f) => {
  const n = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) { const v = Math.max(-1, Math.min(1, f[i])); n[i] = v < 0 ? v * 0x8000 : v * 0x7fff; }
  return n;
};

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.end) {
      const tail = encoder ? encoder.flush() : [];
      if (tail.length) out.push(new Uint8Array(tail));
      return self.postMessage({ done: new Blob(out, { type: 'audio/mpeg' }) });
    }
    if (!encoder) { channels = m.pcm.length; encoder = new lamejs.Mp3Encoder(channels, m.sampleRate, KBPS); }
    const left = toInt16(m.pcm[0]);
    const right = channels > 1 ? toInt16(m.pcm[1] || m.pcm[0]) : null;
    for (let i = 0; i < left.length; i += BLOCK) {
      const frame = right ? encoder.encodeBuffer(left.subarray(i, i + BLOCK), right.subarray(i, i + BLOCK)) : encoder.encodeBuffer(left.subarray(i, i + BLOCK));
      if (frame.length) out.push(new Uint8Array(frame));
      if ((i / BLOCK) % 20 === 0) self.postMessage({ part: i / left.length });
    }
    self.postMessage({ ready: true });
  } catch (err) {
    self.postMessage({ error: String(err?.message || err) });
  }
};
