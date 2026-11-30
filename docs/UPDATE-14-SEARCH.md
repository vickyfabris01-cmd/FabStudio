# Update 14 (suggestions, Part 3): smart search

Part 3 of three. It needs Part 2 to be in place (the home page, the data file and the Settings panel it extends are the
Part 2 versions) and Part 1 for tags. Unzip over the project folder, run the migration, deploy.

## What changed

- **Search replaces the format chips** at the top of the home page. It filters as the viewer types and runs in the browser on the
  published items, their tags and the words (aliases) you add, so it answers instantly.
- **It understands phrases.** "evening cool Luo spoken word" becomes four parts: evening (your alias for Night), cool (alias
  for Calm), Luo, spoken word. The word still being typed counts as a start ("spo" finds spoken word). Plurals work.
  Also understood: audio, video, short (3 minutes or less), long (8 minutes or more), new (the first 7 days).
- **Title and tags have equal rights.** Items whose title matches come first (best title match first). Then items matched by
  tags: those that match every part before those that match some, with Language and Form weighing most, then Theme, then
  Mood and Occasion, then Delivery. Description is the last fallback for words nobody has named. The viewer's own score
  adjusts the order inside each group and settles ties. Each result can show why it matched ("Calm · Luo").
- **Search history** (signed-in viewers, by id only): recent searches show when the box is empty and focused. Each has an x,
  and there is one Clear history. Clearing never changes what the engine thinks they like.
- **Not-found log** (yours, no identities): in Studio, Settings, Suggestions you now see what people searched that found
  nothing, and what found only part. Words that nobody has named, followed by the opening of an item, become **suggested
  words**: one tap adds the word as an alias of a tag that item has.
- **Studio, Settings, Tags:** every tag has a **Words** button to add or remove its aliases (evening for Night, cool for Calm).
- Also fixed: account deletion now also removes a viewer's impressions (they were missed in Part 2).

## How the history and the log work without pressing Search

Almost nobody presses Search with search-as-you-type, so neither log depends on it. A query is settled once it has been
idle about 1.5 seconds (3 or more letters). The latest settled query is committed once when the viewer leaves it: clears
the box, taps a result, taps away or closes the page. A query that found nothing and was cleared goes into your log
(not into the viewer's history). A query with results goes into the viewer's history. Terms that look like contact details
(an @, a link, a long number) are never logged.

## Do these, in this order

1. **Supabase, SQL editor:** run `supabase/migrations/016_search.sql` once. It only adds things (and replaces
   `delete_my_account` with the same function plus the cleanup).
2. **Site:** unzip over the project folder and deploy to Pages.
3. Close and reopen Studio once so the updated Settings panels load.
4. **Add your words** in Studio, Settings, Tags, Words: for example evening, tonight under Night; cool, chill under Calm.

## Check it

- Home page: a search box where the format chips were. Type "luo": items with Luo in the title first, then Luo-tagged ones.
- Type "evening cool luo spoken word" (after adding those words): the item that has all four tags is first.
- Type "spo": it already finds Spoken word items.
- Type a word nobody named ("chilly"): nothing found, with a few items to try instead. Clear the box: Studio, Settings,
  Suggestions, "Searched, nothing found" shows it.
- Signed in: focus the empty box and your recent searches appear, each with an x, plus Clear history.
- Search "video" or "short": the traits work.

## If something looks wrong

Everything here is additive. To go back, restore the previous files from git. The new tables can stay unused.
