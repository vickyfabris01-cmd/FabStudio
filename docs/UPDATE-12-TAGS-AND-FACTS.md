# Update 12 (suggestions, Part 1): tags, playback facts and media

This is Part 1 of three. It collects clean data and adds resume. Rankings do not change yet.
It stands on its own: unzip it over the project folder, run the migration, deploy, and the site works.

## What changed

- **Tags.** Six types (Theme, Mood, Form, Language, Occasion, Delivery). Luo, English and Kiswahili are added under Language.
  Studio, Settings, Tags: add, rename, delete. On an item page you pick tags from dropdowns (one per type; an item can have
  any number of tags from any types). Deleting a tag that is in use lists the items; an x takes it off an item, and an item
  whose only tag it is asks for a replacement.
- **Every publish and every Update needs at least one tag.** The database blocks a first publish without one; Studio blocks
  every Update. Edits to an item that is already public (title, switches) are not blocked. The Studio list shows a note
  while published items still have no tags.
- **Playback facts** (`viewer_item`, one row per viewer and item, private): where they got to, real listening time, plays
  (counted after about 5 seconds), whether a play reached the end (last 10% of the item, at most 30 seconds, and at least
  60% really listened), plus copies of their view, like and comments.
- **Resume.** A signed-in viewer who left part-way carries on from there. A finished item starts from the beginning.
  Listen/Watch still carries the position both ways (it now works for every item, since every item has its own files).
- **Replay** button over the player when playback ends.
- **Profile page:** Watch history (an x only hides an entry) and Likes and comments.
- **Uploads:** up to 12 minutes and 600 MB (audio keeps its 100 MB cap).
- **YouTube:** an item no longer plays from YouTube. The optional link is a "Watch on YouTube" button that opens YouTube
  (taps are counted). Studio's "publish a channel video as a post" button and the in-app YouTube player on item pages are gone.
  Live video on YouTube is untouched.
- **Lyrics:** the lyrics editor and the animated-screen lyrics are gone from Studio. On an item with a video version, tick
  **Lyrics available**; a locked Lyrics tag (Delivery) follows the switch. Lyrics exist only inside the video.
  Old lyrics data stays in the database, unused.

## Do these, in this order

1. **Before anything else, in Studio:** remove the YouTube version from every item and press Update, so no item depends on
   YouTube playback. Posts that only came from YouTube (no file of their own) should be deleted or given a file.
2. **Supabase, SQL editor:** run `supabase/migrations/014_tags_and_facts.sql` once. It only adds things.
3. **Worker:** in `worker/wrangler.toml` change `MAX_UPLOAD_MB = "500"` to `"650"` (this file is not in the zip), then
   `npx wrangler deploy`. Without it uploads over 500 MB are refused by the Worker.
4. **Site:** unzip over the project folder and deploy to Pages.
5. Optional clean-up: `site/studio/js/lyrics-editor.js` is no longer used. It can stay (the service worker still lists it).

## Check it (about 10 minutes)

- Studio, Settings: a Tags panel with the six types. Add a Theme tag, rename it, delete it (unused, so it just goes).
- Open a published item: the Tags panel is there. With no tags, Update says to add one first. Add one, Update works.
- The Studio list shows "N published items have no tags yet" until each has one.
- Upload a video of about 11 minutes: accepted. 13 minutes: refused.
- On a video item (or audio with a video version) tick Lyrics available: a locked Lyrics chip appears. Remove the video
  version: the switch turns off.
- Add a YouTube link to an item: the public page shows Watch on YouTube under the player and it opens YouTube.
- Public page, signed in: play for 10 seconds, leave, come back: it offers to carry on from there. Play to the end: Replay shows.
- Switch Listen and Watch mid-way: the position carries over, both directions.
- Profile page: Watch history lists what you played; the x removes the entry from the list only.

## If something looks wrong

- The copies in `viewer_item` can be rebuilt at any time: `select public.rebuild_viewer_item();` in the SQL editor.
- Everything here is additive. To go back, restore the previous files from git. The new tables can stay unused.
