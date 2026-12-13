// Saving an audio file from the Studio: always as MP3, with the progress shown. If this browser cannot convert it,
// the file is saved as it is and the message says so.
import { downloadName, extOf } from '../../shared/dl-name.js';
import { toMp3, isMp3 } from '../../shared/mp3.js';
import { h, toast, openModal } from './ui.js';

export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// Returns the name of the saved file, or null when the person cancelled.
export async function saveAudio(blob, title, { key = '', mime = '' } = {}) {
  const ext = extOf({ key, mime: blob.type || mime });
  if (isMp3(blob, ext)) {
    const name = downloadName(title, 'mp3');
    saveBlob(blob, name);
    return name;
  }
  const ctl = new AbortController();
  const bar = h('progress', { max: 100, value: 0, style: 'width:100%' });
  const label = h('p', { class: 'muted small' }, 'Reading the audio…');
  const m = openModal(h('h3', {}, 'Making the MP3'), bar, label,
    h('div', { class: 'row' }, h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: () => m.close() }, 'Cancel')));
  m.box.addEventListener('modal-close', () => ctl.abort());
  try {
    const mp3 = await toMp3(blob, {
      signal: ctl.signal,
      onProgress: (p) => { bar.value = Math.round(p * 100); label.textContent = `${Math.round(p * 100)}%. Keep this screen open.`; },
    });
    if (ctl.signal.aborted) return null;
    const name = downloadName(title, 'mp3');
    saveBlob(mp3, name);
    return name;
  } catch (e) {
    if (e.cancelled || ctl.signal.aborted) return null;
    console.warn('MP3 conversion failed', e);
    const name = downloadName(title, ext);
    saveBlob(blob, name);
    toast(`Could not make an MP3, so the ${ext.toUpperCase()} file was saved.`);
    return name;
  } finally {
    m.close();
  }
}
