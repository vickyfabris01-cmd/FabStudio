// Any audio file -> MP3, on the device, at the moment of download. Used by the public site and the Studio.
// A long WebM recording is converted five minutes at a time, so it does not fill the memory.
import { indexWebm, cutWebm } from '../studio/js/console/webm-cut.js';

const RATE = 44100;
const PIECE_MS = 5 * 60 * 1000;

const stopped = () => Object.assign(new Error('Cancelled.'), { cancelled: true });

export const isMp3 = (blob, ext = '') => ext === 'mp3' || /audio\/(mpeg|mp3)/i.test(blob?.type || '');

async function pieces(blob) {
  // MediaRecorder WebM starts with these four bytes, whatever the blob says its type is
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    try {
      const index = await indexWebm(blob);
      if (index.durationMs > PIECE_MS * 1.2) {
        const list = [];
        for (let at = 0; at < index.durationMs; at += PIECE_MS) {
          list.push(() => cutWebm(index, at, Math.min(index.durationMs, at + PIECE_MS)).blob);
        }
        return list;
      }
    } catch { /* not one the cutter reads: converted whole */ }
  }
  return [() => blob];
}

// onProgress(0..1); signal cancels. Throws when the browser cannot read the file.
export async function toMp3(blob, { onProgress = () => {}, signal = null } = {}) {
  if (isMp3(blob)) return blob;
  const list = await pieces(blob);
  const worker = new Worker(new URL('./mp3-worker.js', import.meta.url));
  let onAbort = null;
  try {
    let settle = null;
    let share = 0;
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.part != null) return onProgress((share + m.part) / list.length);
      if (m.error) settle?.reject(new Error(m.error));
      else settle?.resolve(m.done || true);
    };
    worker.onerror = (e) => settle?.reject(new Error(e.message || 'The MP3 maker could not start.'));
    onAbort = () => settle?.reject(stopped());
    signal?.addEventListener('abort', onAbort);
    const ask = (message, transfer = []) => new Promise((resolve, reject) => { settle = { resolve, reject }; worker.postMessage(message, transfer); });

    const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    for (let n = 0; n < list.length; n++) {
      if (signal?.aborted) throw stopped();
      const buf = await new Ctx(2, 1, RATE).decodeAudioData(await list[n]().arrayBuffer());
      const pcm = [];
      for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) pcm.push(buf.getChannelData(c).slice());
      if (signal?.aborted) throw stopped();
      share = n;
      await ask({ pcm, sampleRate: buf.sampleRate }, pcm.map((x) => x.buffer));
    }
    const mp3 = await ask({ end: true });
    onProgress(1);
    return mp3;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    worker.terminate();
  }
}
