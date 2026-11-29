# Update 13 (suggestions, Part 2): the engine and where it shows

Part 2 of three. It needs Part 1 (tags and playback facts) and works best after some real plays have been collected.
Unzip over the project folder, run the migration, deploy. Nothing is removed; a page whose database call fails falls back
to how it behaved before (the home page by date, More from Fabris by latest).

## What changed

- **Taste profile** (computed, never stored): how strongly a viewer leans to each tag, from their latest plays (default 10),
  the newest counting most, finishing and liking counting more than a quick exit.
- **Taste groups:** the viewers' profiles clustered into about 4 patterns. A group is a list of tag weights and what its
  members finished. No viewer ids are stored in it, small groups are kept, and which groups a viewer is near is worked
  out fresh from their latest activity every time.
- **Engine picks:** what viewers near you finished that you have not (your own plays are never counted as evidence).
- **Ranking:** New + tag match, then engine picks, then New, then tag match, then most liked. Items shown many times
  without a tap move down. Finished items sink. One item outside the viewer's profile is the exploration pick (fifth place).
  Visitors and guests get New, then most liked.
- **Home feed:** ranked for each viewer; the top slots never run more than 3 of the same kind in a row. A **Continue**
  row above it lists what a signed-in viewer left part-way.
- **More from Fabris:** ranked, leaning to items that share tags with the one being viewed, skipping what they finished.
- **End card:** when playback ends, Replay plus a small "Up next" card with the top Related pick.
- **Autoplay:** only when the page was opened by tapping a card inside the site (feed, Continue, Related, end card). It
  starts from the saved position. Shared links, reloads and the back button do not autoplay. If the browser blocks sound
  the play button is ready. Video does not autoplay on data saver.
- **Impressions:** a card counts as shown after about a second in view, and as tapped when tapped. Detail older than
  60 days is rolled into daily totals.
- **Studio, Settings, Suggestions:** the four tuning numbers (plays counted, fade, number of groups, rebuild interval), a
  Rebuild button, and aggregates only: groups (size and favourite tags), taps per place, and plays and average completion
  per item. No screen shows one viewer's data.

## Do these, in this order

1. **Supabase, SQL editor:** run `supabase/migrations/015_suggestions.sql` once. It only adds things.
2. **Site:** unzip over the project folder and deploy to Pages. (Nothing changes in the Worker.)
3. In Studio close and reopen once so the new Settings panel is picked up.

## Check it

- Studio, Settings: a Suggestions panel with the four numbers. Save them; press Rebuild groups now.
- With a few viewers who have played items: Rebuild, and groups appear with their favourite tags.
- Signed in as a viewer who played some items: the home page puts new items that match what they played first.
  Signed out, it shows New first, then the most liked.
- Leave an item half-way: the home page shows it in Continue. Tap it: it opens and carries on from where you stopped.
- Tap a card in the feed: the item page starts playing by itself. Open the same link in a new tab: it does not.
- Play an item to the end: Replay and an "Up next" card appear over the player.
- The Suggestions panel starts showing "shown" and "tapped" per place after viewers have browsed.

## Good to know

- With few viewers the groups are small, so for now tags carry most of the ranking. Group influence grows with the data.
- Tuning needs no code: the numbers are in Settings.
- Everything is additive. To go back, restore the previous files from git. The new tables can stay unused.
