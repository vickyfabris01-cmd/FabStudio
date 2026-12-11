-- 020: fair points (0.1 each, five sources) and search history that remembers the item opened
-- ACTION: run ONCE in Supabase > SQL Editor, after 019, BEFORE deploying the site. Safe to run again.
-- It drops nothing the site still needs; it removes search history rows that have no item (see 4).
--
-- The rules:
--   * each viewer earns points on each item, 0.1 for each of these, each at most once. Most per item: 0.5.
--       view              played 5 seconds or more at least once
--       like              liked
--       comment           commented (once per item, however many comments)
--       replay            finished more than once (finished = tracker.js: 60% really listened and reached the end)
--       search            opened from a search result and then viewed (5 seconds)
--   * tags, the home feed and More from Fabris work exactly as in 019; only the item points changed.
--   * search history: an entry is a search plus the item opened from its results. Searches where nothing was opened
--     are not kept. One row per search; opening another item from the same search replaces the item.

-- 1. viewer_item: opened from search ------------------------------------------------------------------------------------------
alter table public.viewer_item add column if not exists from_search boolean not null default false;

-- 2. save_progress takes p_search (true when this play came from a search result) --------------------------------------------
-- The old 8-argument version is dropped so calls are never ambiguous. Pages that do not send p_search still work (default false).
drop function if exists public.save_progress(uuid, real, real, real, boolean, boolean, text, boolean);
create or replace function public.save_progress(
  p_item uuid, p_position real, p_duration real, p_listened real,
  p_play boolean, p_finished boolean, p_mode text, p_auto boolean default false, p_search boolean default false
) returns void
language plpgsql security definer set search_path = public
as $$
declare
  uid uuid := auth.uid();
  d real := greatest(coalesce(p_duration, 0), 0);
  pos real := greatest(coalesce(p_position, 0), 0);
  gain real := least(greatest(coalesce(p_listened, 0), 0), 120);   -- one save never adds more than 2 minutes
  mode_ text := case when p_mode in ('listen', 'watch') then p_mode else null end;
  srch boolean := coalesce(p_play, false) and coalesce(p_search, false);   -- counts only together with a counted play
begin
  if uid is null or not public.is_member() or public.is_blocked() or not public.item_published(p_item) then return; end if;
  if d > 0 then pos := least(pos, d); end if;
  insert into public.viewer_item (user_id, item_id, last_position, max_position, duration, listened_seconds, play_count,
                                  completions, last_finished, auto_started, mode, first_played_at, last_played_at, from_search)
  values (uid, p_item, pos, pos, nullif(d, 0), gain, case when coalesce(p_play, false) then 1 else 0 end,
          case when coalesce(p_finished, false) then 1 else 0 end, coalesce(p_finished, false),
          coalesce(p_play, false) and coalesce(p_auto, false), mode_, now(), now(), srch)
  on conflict (user_id, item_id) do update set
    last_position    = excluded.last_position,
    max_position     = greatest(public.viewer_item.max_position, excluded.max_position),
    duration         = coalesce(excluded.duration, public.viewer_item.duration),
    listened_seconds = public.viewer_item.listened_seconds + excluded.listened_seconds,
    play_count       = public.viewer_item.play_count + excluded.play_count,
    completions      = public.viewer_item.completions + excluded.completions,
    last_finished    = case when coalesce(p_finished, false) then true when coalesce(p_play, false) then false else public.viewer_item.last_finished end,
    auto_started     = case when coalesce(p_play, false) then coalesce(p_auto, false) else public.viewer_item.auto_started end,
    mode             = coalesce(excluded.mode, public.viewer_item.mode),
    first_played_at  = coalesce(public.viewer_item.first_played_at, now()),
    last_played_at   = now(),
    hidden           = case when coalesce(p_play, false) then false else public.viewer_item.hidden end,
    from_search      = public.viewer_item.from_search or excluded.from_search,
    updated_at       = now();
end $$;
revoke all on function public.save_progress(uuid, real, real, real, boolean, boolean, text, boolean, boolean) from public, anon;
grant execute on function public.save_progress(uuid, real, real, real, boolean, boolean, text, boolean, boolean) to authenticated;

-- 3. Item points: 0.1 for each source ------------------------------------------------------------------------------------------
-- Same shape as 019 (suggest_feed, suggest_related and favourites_overview read it unchanged).
create or replace function public.item_points(p_user uuid)
returns table (item_id uuid, points real, viewed boolean, played boolean, last_position real, duration real)
language sql stable security definer set search_path = public
as $$
  with k as (
    select
      0.1::real   as view_points,      -- a view: 5 seconds of real playback (tracker.js PLAY_AFTER)
      0.1::real   as like_points,      -- a like
      0.1::real   as comment_points,   -- commenting, once per item however many comments
      0.1::real   as replay_points,    -- finished more than once
      0.1::real   as search_points,    -- opened from a search result, then viewed
      0.8::float8 as played_at         -- an item is "played" once this share of it has been reached
  )
  select v.item_id,
         ((case when v.play_count > 0 then k.view_points else 0 end)
        + (case when v.liked then k.like_points else 0 end)
        + (case when v.comment_count > 0 then k.comment_points else 0 end)
        + (case when v.completions >= 2 then k.replay_points else 0 end)
        + (case when v.from_search then k.search_points else 0 end))::real,
         v.play_count > 0,
         coalesce(coalesce(v.duration, i.duration) > 0 and v.max_position >= k.played_at * coalesce(v.duration, i.duration), false),
         v.last_position,
         coalesce(v.duration, i.duration)::real
  from public.viewer_item v
  join public.published_items i on i.id = v.item_id and i.status = 'published'
  cross join k
  where v.user_id = p_user;
$$;
revoke all on function public.item_points(uuid) from public, anon, authenticated;

-- 4. Search history: the search and the item opened from it -------------------------------------------------------------------
alter table public.search_history add column if not exists item_id uuid references public.published_items(id) on delete cascade;
delete from public.search_history where item_id is null;     -- text-only entries from before: there is no item to show

drop function if exists public.save_search(text);
create or replace function public.save_search(p_query text, p_item uuid default null) returns void
language plpgsql security definer set search_path = public
as $$
declare uid uuid := auth.uid(); q text := public.search_norm(p_query);
begin
  if uid is null or not public.is_member() or char_length(q) < 2 then return; end if;
  if p_item is null or not public.item_published(p_item) then return; end if;     -- only a search that led to an item is kept
  insert into public.search_history (user_id, query, item_id) values (uid, q, p_item)
  on conflict (user_id, query) do update set searches = public.search_history.searches + 1, item_id = excluded.item_id, last_at = now();
  delete from public.search_history h where h.user_id = uid and h.query not in (
    select s.query from public.search_history s where s.user_id = uid order by s.last_at desc limit 30);
end $$;

drop function if exists public.my_searches(int);
create or replace function public.my_searches(p_limit int default 8)
returns table (query text, item_id uuid, last_at timestamptz)
language sql stable security definer set search_path = public
as $$
  select h.query, h.item_id, h.last_at from public.search_history h
  join public.published_items i on i.id = h.item_id and i.status = 'published'
  where h.user_id = auth.uid() and public.is_member()
  order by h.last_at desc limit least(greatest(coalesce(p_limit, 8), 1), 30);
$$;

revoke all on function public.save_search(text, uuid), public.my_searches(int) from public, anon;
grant execute on function public.save_search(text, uuid), public.my_searches(int) to authenticated;

-- 5. Studio > Favourites: also the points by source (totals only, never one viewer's) ------------------------------------------
create or replace function public.favourites_overview() returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  return (
    with members as (
      select u.id from auth.users u where not coalesce(u.is_anonymous, false)
    ),
    pts as (
      select m.id as user_id, p.item_id, p.points
      from members m cross join lateral public.item_points(m.id) p
      where p.points > 0
    ),
    per_item as (
      select p.item_id, sum(p.points) as points, count(*)::int as viewers,
             (count(*) filter (where v.liked))::int as likes
      from pts p join public.viewer_item v on v.user_id = p.user_id and v.item_id = p.item_id
      group by p.item_id
    ),
    -- how many viewer-and-item pairs earned each source (each is worth 0.1)
    src as (
      select (count(*) filter (where v.play_count > 0))::int    as views,
             (count(*) filter (where v.liked))::int             as likes,
             (count(*) filter (where v.comment_count > 0))::int as comments,
             (count(*) filter (where v.completions >= 2))::int  as replays,
             (count(*) filter (where v.from_search))::int       as searches
      from public.viewer_item v
      join members m on m.id = v.user_id
      join public.published_items i on i.id = v.item_id and i.status = 'published'
    )
    select jsonb_build_object(
      'items', coalesce((
        select jsonb_agg(jsonb_build_object('title', x.title, 'points', x.points, 'viewers', x.viewers, 'likes', x.likes)
                         order by x.points desc, x.title)
        from (select i.title, a.points, a.viewers, a.likes
              from per_item a join public.published_items i on i.id = a.item_id
              order by a.points desc, i.title limit 10) x), '[]'::jsonb),
      'tags', coalesce((
        select jsonb_agg(jsonb_build_object('name', x.name, 'points', x.points) order by x.points desc, x.name)
        from (select t.name, sum(a.points) as points
              from per_item a
              join public.item_tags it on it.item_id = a.item_id
              join public.tags t on t.id = it.tag_id
              group by t.id, t.name
              order by sum(a.points) desc, t.name limit 10) x), '[]'::jsonb),
      'kinds', coalesce((
        select jsonb_agg(jsonb_build_object('kind', x.kind, 'points', x.points) order by x.points desc, x.kind)
        from (select i.kind, sum(a.points) as points
              from per_item a join public.published_items i on i.id = a.item_id
              group by i.kind) x), '[]'::jsonb),
      'sources', (select jsonb_build_array(
          jsonb_build_object('source', 'view', 'count', views, 'points', round(views * 0.1, 1)),
          jsonb_build_object('source', 'like', 'count', likes, 'points', round(likes * 0.1, 1)),
          jsonb_build_object('source', 'comment', 'count', comments, 'points', round(comments * 0.1, 1)),
          jsonb_build_object('source', 'replay', 'count', replays, 'points', round(replays * 0.1, 1)),
          jsonb_build_object('source', 'search', 'count', searches, 'points', round(searches * 0.1, 1)))
        from src)
    )
  );
end $$;
revoke all on function public.favourites_overview() from public, anon;
grant execute on function public.favourites_overview() to authenticated;
