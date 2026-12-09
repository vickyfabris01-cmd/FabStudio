// The "arrived by tapping a card" note that lets the item page start playing by itself.
const TAP = 'fp.tap';

// Called when a card is tapped. The item page reads it once and may start playing.
export function rememberTap(surface, id) {
  try { sessionStorage.setItem(TAP, JSON.stringify({ s: surface, i: id, t: Date.now() })); } catch { /* private mode: no autoplay, nothing else lost */ }
}
// On the item page: was this page opened by tapping a card inside the site just now? (A reload, the back button or a shared link: no.)
export function consumeTap(id) {
  try {
    const raw = sessionStorage.getItem(TAP);
    if (!raw) return { auto: false };
    sessionStorage.removeItem(TAP);
    const n = JSON.parse(raw);
    if (!n || n.i !== id || Date.now() - n.t > 20000) return { auto: false };
    return { auto: true, surface: n.s || null };
  } catch { return { auto: false }; }
}
