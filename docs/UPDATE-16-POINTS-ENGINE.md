# Update 16: the points engine (replaces the suggestions engine)

## Do these, in this order
1. **Supabase, SQL editor:** run `supabase/migrations/019_points_engine.sql` once, after 018. Safe to run again. **It drops the old engine's tables.**
2. **Site:** unzip over the project folder and deploy to Pages straight away. In the gap, old pages fail quietly. Nothing changes in the Worker.
3. In Studio close and reopen twice (the app cache moved to v25).

## The rules
**Item points.** Each viewer earns points on each item, each action on its own. The most is 3.0 per item.

| Action | Points |
|---|---|
| View (5 seconds of real playback) | 0.5 |
| Like | 1.0 |
| Comment (once per item) | 1.5 |

Love earns nothing (it is live-only). Only published items count.

- **Tag points:** the viewer's points added up over every published item that carries the tag. Every tag counts, the automatic Lyrics tag too.
- **Played:** the furthest point reached is at least 80% of the length.
- **Viewed:** played for 5 seconds or more at least once.

**Home feed.** An item scores the sum of its tags' points, halved if it is played. Then newest first. Visitors have no points, so they see newest first.

**More from Fabris.** Six cards, never the current item.

| Slots | Picks | Order |
|---|---|---|
| 1-2 | unplayed, sharing tags | most shared, then newest |
| 3-4 | unplayed favourites | feed score, then newest |
| 5-6 | played, sharing tags | most shared, then newest |

A group that cannot fill its places passes them to the next list. Slots 5-6 fall back to unplayed favourites, and anything still empty is filled newest first. Visitors get most shared, then newest. Nothing is random.

**Up next** is the first unplayed item of the six, or slot 1 when all six are played.

The numbers are plain values at the top of `item_points` and `suggest_feed` in the migration. There is no settings table.

## What changed
- **Home:** the history strip is gone. A card you have viewed has a thin bar showing where you stopped.
- **Profile:** history is read-only. Entries removed earlier are back.
- **Live, after it ends:** "Suggested for you" is your top 4; "More from Fabris" follows the new rules.
- **Studio > Settings > Favourites** (was Suggestions): most favourite items, top tags, points by kind, then the search reports as before. Totals only.
- **Privacy page:** no longer says history entries can be removed.
- Nothing records any more which cards were shown or tapped.

## Check list
- **Points:** signed in, play an item for 5 seconds or more. Its tags rise in the feed by 0.5 each. Liking adds 1.0, the first comment adds 1.5, a second comment adds nothing.
- **Feed:** a viewed item shows the bar at the last-stopped point; an unviewed one shows none. No history strip.
- **Played:** finishing 80% or more halves the item's score; it does not disappear.
- **More from Fabris:** 6 cards (fewer only if fewer than 6 other items have media), in the slot order above.
- **Up next:** while unplayed items exist, the 10-second autoplay never opens a played one.
- **Visitor:** feed newest first; More from Fabris is tag matches, then newest.
- **Profile:** no remove buttons; previously removed items are back.
- **Search:** results still rank; Studio's search sections still show.
- **Studio:** Favourites shows items, tags and kinds, and nothing per viewer.
- **Delete account:** still works.

## Good to know
- Posts that are only a YouTube link have no file, so they are never ranked or suggested. They follow in date order on the home page.
- "Played" goes by the furthest point reached, so skipping near the end and playing a moment there counts.
- A visitor's search results are no longer weighted by popularity (every score is 0).

## Going back
Migration 019 drops tables, so what the old engine had learned and counted is lost. Re-running 015 on its own **fails**, because two functions changed shape. Do this:

1. Run in the SQL editor:
   ```sql
   drop function if exists public.suggest_feed(int);
   drop function if exists public.suggest_related(uuid);
   drop function if exists public.favourites_overview();
   drop function if exists public.tag_points(uuid);
   drop function if exists public.item_points(uuid);
   ```
2. Re-run `015_suggestions.sql`, then `016_search.sql` (restores account deletion), then `018_accounts_and_suggestion_variety.sql`.
3. For the history remove button, also run the `hide_history` function from `014_tags_and_facts.sql` with its `revoke` and `grant`:
   ```sql
   create or replace function public.hide_history(p_item uuid) returns void
   language sql security definer set search_path = public
   as $$
     update public.viewer_item set hidden = true, updated_at = now()
     where user_id = auth.uid() and item_id = p_item and public.is_member();
   $$;
   revoke all on function public.hide_history(uuid) from public, anon;
   grant execute on function public.hide_history(uuid) to authenticated;
   ```
4. Restore the old site files from git and deploy.
