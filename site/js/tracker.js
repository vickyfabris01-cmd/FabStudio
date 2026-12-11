// Playback tracker for the poem page. It watches the audio or video element that is playing and keeps four facts for the
// signed-in viewer (saved to viewer_item through data.saveProgress):
//   - where they are (so the page can resume), how long they really listened (seeks do not count),
//   - a play (counted once the item has played about 5 seconds), and whether the play reached the end.
//   - whether this visit came from a search result (fromSearch): sent once, with the first counted play (0.1 point, migration 020).
//     Needs migration 020 (save_progress with p_search); run it before deploying this file.
// "Reached the end" = at least 60% was really listened to AND the position is in the last 10% of the item (at most the
// last 30 seconds). Skipping to the end does not count. Saving happens about every 15 seconds while playing, and on
// pause, end, switching Listen/Watch, and when the page is hidden or closed. Nothing here ever blocks playback.
import * as data from './data.js';

const PLAY_AFTER = 5;      // seconds of real playback before a play is counted
const SAVE_EVERY = 15000;  // ms
const SHARE = 0.6;         // share of the item that must really be listened to for "finished"

export function createTracker({ item, isMember, getSession, signal, fromSearch = false }) {
  let searchPending = !!fromSearch;   // goes with the first counted play of this visit, then never again
  let media = null;
  let mode = 'listen';
  let lastT = 0;
  let pending = 0;          // seconds listened since the last save
  let session = 0;          // seconds listened in this play (from pressing play to the end, or leaving)
  let started = false;
  let playCounted = false;
  let playPending = false;
  let finished = false;
  let finishPending = false;
  let autoNext = false;     // the next play is started by the page, not by a tap on play
  let auto = false;
  let timer = 0;
  const off = [];

  const dur = () => (media && Number.isFinite(media.duration) && media.duration > 0 ? media.duration : item.duration || 0);

  const payload = () => ({
    p_item: item.id, p_position: media ? media.currentTime || 0 : 0, p_duration: dur(), p_listened: Math.round(pending * 10) / 10,
    p_play: playPending, p_finished: finishPending, p_mode: mode, p_auto: auto,
    ...(playPending && searchPending ? { p_search: true } : {}),
  });
  const dirty = () => pending > 0 || playPending || finishPending;

  function save({ leaving = false } = {}) {
    if (!media || !isMember() || !dirty()) return;
    const body = payload();
    if (body.p_search) searchPending = false;
    pending = 0; playPending = false; finishPending = false;
    const token = getSession()?.access_token;
    data.saveProgress(body, { keepalive: leaving, token });
  }

  function checkFinish(atEnd) {
    if (finished || !started) return;
    const d = dur();
    if (!d || session < SHARE * d) return;
    const pos = atEnd ? d : media.currentTime || 0;
    if (d - pos <= Math.min(0.1 * d, 30)) { finished = true; finishPending = true; }
  }

  const onPlay = () => {
    lastT = media.currentTime || 0;
    if (!started) { started = true; session = 0; playCounted = false; finished = false; auto = autoNext; autoNext = false; }
    if (!timer) timer = setInterval(() => save(), SAVE_EVERY);
  };
  const onTime = () => {
    if (!started) return;
    const t = media.currentTime || 0;
    const d = t - lastT;
    if (!media.paused && d > 0 && d < 2) { pending += d; session += d; }   // real playing only: a seek is a jump, not listening
    lastT = t;
    if (!playCounted && session >= PLAY_AFTER) { playCounted = true; playPending = true; save(); return; }
    const wasFinished = finished;
    checkFinish(false);
    if (finished && !wasFinished) save();
  };
  const onSeek = () => { lastT = media.currentTime || 0; };
  const onPause = () => { if (timer) { clearInterval(timer); timer = 0; } save(); };
  const onEnded = () => {
    if (timer) { clearInterval(timer); timer = 0; }
    checkFinish(true);
    save();
    started = false;          // pressing play again is a new play
  };

  function detach() {
    if (!media) return;
    save();
    if (timer) { clearInterval(timer); timer = 0; }
    off.splice(0).forEach((f) => f());
    media = null;
  }

  // Call with the element that is shown (again whenever Listen/Watch switches it).
  function attach(el, newMode) {
    detach();
    media = el;
    mode = newMode === 'watch' ? 'watch' : 'listen';
    started = false; playCounted = false; finished = false; session = 0; lastT = el.currentTime || 0;
    const on = (ev, fn) => { el.addEventListener(ev, fn); off.push(() => el.removeEventListener(ev, fn)); };
    on('play', onPlay); on('timeupdate', onTime); on('seeked', onSeek); on('seeking', onSeek);
    on('pause', onPause); on('ended', onEnded);
  }

  const leave = () => save({ leaving: true });
  // signal (from the page) removes these two when the poem page is left for good
  document.addEventListener('visibilitychange', () => { if (document.hidden) leave(); }, signal ? { signal } : undefined);
  window.addEventListener('pagehide', leave, signal ? { signal } : undefined);

  return { attach, detach, flush: () => save(), markAuto: () => { autoNext = true; } };
}

// Where to carry on from, in seconds, or 0 to start at the beginning. A finished item starts from the beginning; so does
// one that was left in its first seconds or in its last stretch.
export function resumePoint(row, duration) {
  if (!row || row.last_finished) return 0;
  const d = duration || row.duration || 0;
  const pos = Number(row.last_position) || 0;
  if (pos < 5) return 0;
  if (d && d - pos <= Math.min(0.1 * d, 30)) return 0;
  return pos;
}
