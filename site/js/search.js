// Smart search for the home page. It runs in the browser on the published items, their tags and the aliases Fabris set, so it
// answers as the viewer types. No AI is involved: it understands words because Fabris named them.
//
//   "evening cool Luo spoken word"  ->  parts: evening (alias of Night), cool (alias of Calm), Luo, spoken word
//
// Title and tags have equal rights. Both are read from the same words at the same time; neither is a fallback. The
// description is the last resort. Order: items whose title matches come first; then items matched by tags, those that match
// every part before those that match some; then description-only matches. The viewer's own score only adjusts the order
// inside each group (and settles ties).
const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'for', 'to', 'in', 'on', 'with', 'me', 'my', 'i', 'some', 'something', 'please', 'show', 'find', 'want', 'that', 'is', 'are', 'it']);
// How much a matched part counts, by the type of the tag it came from.
const TYPE_WEIGHT = { language: 3, form: 3, theme: 2, mood: 1.5, occasion: 1.5, delivery: 1 };
const TRAITS = { audio: 'Audio', video: 'Video', short: 'Short', long: 'Long', new: 'New' };

export const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const words = (s) => (norm(s) ? norm(s).split(' ') : []);
const singular = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

// tags: [{ id, name, type }]  aliases: [{ tag_id, alias }]  itemTags: [{ item_id, tag_id }]  items: published items
export function buildIndex({ items, tags, aliases = [], itemTags = [] }) {
  const tagById = new Map(tags.map((t) => [t.id, t]));
  const vocab = new Map();                                   // normalized phrase -> Set(tag id)
  const add = (phrase, tagId) => { const k = norm(phrase); if (!k) return; if (!vocab.has(k)) vocab.set(k, new Set()); vocab.get(k).add(tagId); };
  for (const t of tags) add(t.name, t.id);
  for (const a of aliases) if (tagById.has(a.tag_id)) add(a.alias, a.tag_id);
  const tagsOf = new Map();
  for (const r of itemTags) { if (!tagsOf.has(r.item_id)) tagsOf.set(r.item_id, new Set()); tagsOf.get(r.item_id).add(r.tag_id); }
  const rows = items.map((it) => ({
    it, tags: tagsOf.get(it.id) || new Set(), title: norm(it.title), tw: words(it.title), dw: words(it.description),
  }));
  return { tagById, vocab, keys: [...vocab.keys()], rows };
}

const lookup = (index, phrase, last) => {
  const hit = index.vocab.get(phrase) || index.vocab.get(phrase.split(' ').map(singular).join(' '));
  if (hit) return hit;
  if (last && phrase.length >= 3) {                                // the word still being typed: "spo" -> "spoken word"
    const out = new Set();
    for (const k of index.keys) if (k.startsWith(phrase)) for (const id of index.vocab.get(k)) out.add(id);
    if (out.size) return out;
  }
  return null;
};

// Splits the query into parts a tag or trait can answer, and the words nobody has named.
export function parse(index, query) {
  const toks = words(query);
  const parts = [];
  const unmatched = [];
  let i = 0;
  while (i < toks.length) {
    let done = false;
    for (let len = Math.min(3, toks.length - i); len >= 1 && !done; len--) {
      const phrase = toks.slice(i, i + len).join(' ');
      const hit = lookup(index, phrase, i + len === toks.length);
      if (hit) { parts.push({ text: phrase, tagIds: [...hit] }); i += len; done = true; }
    }
    if (done) continue;
    const w = toks[i];
    if (TRAITS[w] || TRAITS[singular(w)]) parts.push({ text: w, trait: TRAITS[w] ? w : singular(w) });
    else if (!STOP.has(w)) unmatched.push(w);
    i += 1;
  }
  return { toks: toks.filter((w) => !STOP.has(w)), parts, unmatched };
}

const partWeight = (index, part) => {
  if (part.trait) return 1;
  let w = 0;
  for (const id of part.tagIds) w = Math.max(w, TYPE_WEIGHT[norm(index.tagById.get(id)?.type)] ?? 1.5);
  return w;
};

const isVideo = (it) => it.kind === 'video' || /^video\//.test(it.mime || '');
const hasTrait = (it, trait) => {
  if (trait === 'audio') return !isVideo(it);
  if (trait === 'video') return isVideo(it);
  if (trait === 'short') return Number(it.duration) > 0 && Number(it.duration) <= 180;
  if (trait === 'long') return Number(it.duration) >= 480;
  if (trait === 'new') return it.published_at && Date.now() - new Date(it.published_at).getTime() < 7 * 86400000;
  return false;
};
const prefixIn = (w, list) => list.some((x) => x.startsWith(w));

// scoreOf(id) -> 0..1, the viewer's own score for the item (optional).
export function search(index, query, { scoreOf = () => 0 } = {}) {
  const q = norm(query);
  const parsed = parse(index, query);
  if (!parsed.toks.length) return { q, ...parsed, results: [], fullMatch: false };
  const allWeight = parsed.parts.reduce((n, p) => n + partWeight(index, p), 0);
  const results = [];
  for (const row of index.rows) {
    const { it } = row;
    // 1. the title (equal rights with the tags): the whole phrase, or every word of the query starting a word of the title
    let title = 0;
    if (q && (row.title === q || row.title.includes(q))) title = 1;
    else if (parsed.toks.every((w) => prefixIn(w, row.tw) || prefixIn(singular(w), row.tw))) title = 0.8;
    // 2. the tags and traits, part by part
    let got = 0;
    const why = [];
    for (const p of parsed.parts) {
      const ok = p.trait ? hasTrait(it, p.trait) : p.tagIds.some((id) => row.tags.has(id));
      if (!ok) continue;
      got += partWeight(index, p);
      if (p.trait) why.push(TRAITS[p.trait]);
      else { const id = p.tagIds.find((x) => row.tags.has(x)); why.push(index.tagById.get(id).name); }
    }
    const tag = allWeight ? got / allWeight : 0;
    // 3. the description, only for words nobody has named (the last resort)
    const stray = parsed.unmatched.filter((w) => prefixIn(w, row.dw) || prefixIn(singular(w), row.dw));
    const desc = parsed.unmatched.length ? stray.length / parsed.unmatched.length : 0;
    if (!title && !tag && !desc) continue;
    const band = title ? 1 : tag ? 2 : 3;
    const match = band === 1 ? title + 0.5 * tag : band === 2 ? tag + 0.2 * desc : desc;
    const full = allWeight > 0 && got >= allWeight - 1e-9;
    results.push({ item: it, band, match, full, why: [...new Set(title ? ['Title', ...why] : why)], key: band * -10 + match + 0.15 * (scoreOf(it.id) || 0) });
  }
  results.sort((a, b) => a.band - b.band || b.key - a.key);
  // Everything the words asked for was found in at least one item?
  // (A title that matches every word counts as found, whatever the words are.)
  const fullMatch = results.some((r) => r.band === 1 || (r.band === 2 && r.full && parsed.unmatched.length === 0));
  return { q, ...parsed, results, fullMatch };
}

// For the not-found log: nothing found, found only part of what was asked, or fine.
export function bucketOf(res) {
  if (!res.results.length) return 'none';
  if (res.parts.length + res.unmatched.length >= 2 && !res.fullMatch) return 'partial';
  if (res.unmatched.length && !res.results.some((r) => r.band <= 2)) return 'partial';
  return 'ok';
}
