# Update 10: sync, uploads, publish, unpublish and delete that survive network trouble

## Deploy, in this order
1. Supabase > SQL Editor: run `supabase/migrations/021_deleted_items.sql` once.
2. In `worker/`: `npx wrangler deploy`.
3. Deploy the site as usual (commit and push).
4. Open Studio, close it, open it again, so the new app files are used.

## What changed
- Poem text and item details save first; files upload on their own, with progress, retry and an Uploads list
  (tap the pill at the top, or see Posts, an item page, a poem, Settings).
- A stuck upload is stopped after 60 seconds without movement and continues from the last finished part.
- Publish and Update copy into a new folder, check every file, then switch the public page in one step. The version
  before is kept until the next Update.
- Waits for Update: audio, video, thumbnail, screen settings, YouTube link. Live at once: title, description, tags,
  comment, reaction and download switches.
- Unpublish and Delete are queued: offline they wait, and they retry until the server confirms.
- Bake screen: "Publish" is now "Finish in Studio".
- Settings > Sync > "Check online files": posts with a missing file, and leftover files that can be removed.

## Limit
Uploads pause while the app is closed and continue when it is opened again.
