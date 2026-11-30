# Update 15: accounts graph, thumbnail as audio background, better end-of-item suggestions

## Do these, in this order
1. **Supabase, SQL editor:** run `supabase/migrations/018_accounts_and_suggestion_variety.sql` once. It only adds or replaces functions.
2. **Site:** unzip over the project folder and deploy to Pages. Nothing changes in the Worker.
3. In Studio close and reopen twice (the app cache moved to v21 and now holds Chart.js).

## What changed
- **Accounts:** Home has an Accounts tile. Performance > Overall has an Accounts card: total, new in the range, and a line graph (7 days, 30 days, All). The graph uses Chart.js 4.5.1, self-hosted in `site/shared/vendor/chart.umd.js` and loaded only when Performance opens. Guests are not counted.
- **Thumbnail as background:** item page > Screen settings has "Use thumbnail as background". It copies the thumbnail into the background slot (publishing and baking already use that slot). A title thumbnail or a frame of the screen asks first, because the screen draws the title itself.
- **End card and More from Fabris:** a viewer is never offered an item they have already played, unless nothing unplayed is left. The order rotates a little per viewer, item and day; items suggested least get a bonus; an item shown here and not tapped moves down from the first showing. Studio > Settings > Suggestions lists the items suggested least in the last 30 days.

## Good to know
- The home feed is unchanged (finished items still sink there).
- Visitors with no account have no play history, so they see the rotation but not the played filter.
- Account dates come from when each account was first created; a guest who later signed in keeps the guest's first date.
- To go back: restore the old files from git. Re-running 015 restores the old `suggest_related`.
