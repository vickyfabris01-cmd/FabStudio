# Update 17: fair points and YouTube-style search history

## Do these, in this order
1. **Supabase, SQL editor:** run `supabase/migrations/020_fair_points_and_search_history.sql` once, after 019. Safe to run again.
   Run it **before** deploying the site: the new pages send `p_search` to `save_progress`, which only 020 understands.
2. **Site:** unzip over the project folder and deploy to Pages. Nothing changes in the Worker.
3. In Studio close and reopen twice (the Studio picks up new files on the second open).

## The rules
**Item points.** Each viewer earns points on each item. Every source is worth the same, and each counts at most once per viewer and item.
The most is 0.5 per item.

| Source | Points | When |
|---|---|---|
| View | 0.1 | 5 seconds of real playback |
| Like | 0.1 | liked |
| Comment | 0.1 | commented (once per item, however many comments) |
| Finished more than once | 0.1 | finished twice or more. Finished = 60% really listened and the end reached (seeking there does not count) |
| Opened from search | 0.1 | opened by tapping a search result, then viewed for 5 seconds |

Points are worked out when the feed is asked for, so the new values apply to everything at once, past views, likes, comments and
finishes included. "Opened from search" was not recorded before, so it only counts from now on.

Tags, the home feed (halved once played), More from Fabris and Up next work exactly as in update 16.

**Search history.** An entry is a search and the item opened from its results, shown like YouTube's:

| Part of the row | Tap does |
|---|---|
| clock and the words | searches them again |
| the item's picture | opens that item |
| arrow | puts the words in the box to change them |
| x | removes the entry |

- Only a search that led to an opened item is kept. Opening an item from "You might like" (shown when nothing matches) does not count.
- One row per search: opening another item from the same search later replaces the picture.
- The last 30 are kept; 8 are shown. Visitors without an account have no history, as before.
- **Old history entries are deleted** by the migration: they were words only, with no item to show.

## Also in this zip
- **Studio > Settings > Favourites:** new "Points by source" section (how many times each source was earned, and its points). The
  intro line states the new values. Point totals are rounded to tenths.
- **Studio `app.js`:** the Settings entry reads **Favourites, What viewers like most** again (the publish-rules zip had put back the old
  Suggestions label).

## Check list
- **Points:** signed in, play an item for 5 seconds: its tags rise by 0.1 each. Like: +0.1. First comment: +0.1, a second adds nothing.
- **Finished twice:** play an item to the end twice: +0.1 once, never more.
- **From search:** search, tap a result, let it play 5 seconds: +0.1 once. Opening the same item from the home feed adds nothing.
- **History:** search, tap a result, come back to Search: the row shows the words and that item's picture. Each of the four taps does
  what the table says. A search where nothing was opened does not appear.
- **Studio Favourites:** shows Points by source; numbers look like 1.3, not 1.2999999.
- **Studio Settings:** the entry says Favourites.

## Files
- `supabase/migrations/020_fair_points_and_search_history.sql` (new)
- `site/js/tracker.js`, `site/js/poem.js` (the from-search mark), `site/js/data.js` (`saveSearch(q, item)`)
- `site/js/search-ui.js`, `site/css/redesign.css` (history rows)
- `site/studio/js/suggest-panel.js`, `site/studio/js/app.js`

## Going back
1. Run in the SQL editor:
   ```sql
   drop function if exists public.save_search(text, uuid);
   drop function if exists public.my_searches(int);
   drop function if exists public.save_progress(uuid, real, real, real, boolean, boolean, text, boolean, boolean);
   ```
2. Re-run `016_search.sql` (restores the old search history functions), the `save_progress` part of `014_tags_and_facts.sql` with its
   `revoke` and `grant`, then `019_points_engine.sql` (restores 0.5 / 1.0 / 1.5).
3. The `from_search` and `search_history.item_id` columns can stay; nothing old reads them.
4. Restore the old site files from git and deploy.
