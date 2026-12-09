-- 019: the points engine (replaces the suggestions engine of 015 and 018)
-- ACTION: run ONCE in Supabase > SQL Editor, after 018. Safe to run again.
-- WARNING: it DROPS the old engine's tables (taste groups, settings, what was shown and tapped).
--
-- The rules:
--   * each viewer earns points on each item: view 0.5, like 1.0, comment 1.5 (once per item). Most per item: 3.0.
--   * a tag's points = the viewer's points on every published item that carries the tag.
--   * home feed: an item scores the sum of its tags' points, halved once it is played; then newest first.
--   * More from Fabris: exactly 6 cards by fixed rules (see suggest_related). Nothing random.
--   * watch history is read-only.

-- 1. Account deletion no longer touches impressions (must come first: the table goes below) --------------------------------
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not signed in'; end if;
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then raise exception 'guest accounts cannot be deleted here'; end if;
  if public.is_owner() then raise exception 'the owner account cannot be deleted here'; end if;
  delete from public.comments  where user_id = uid;
  delete from public.reactions where user_id = uid;
  delete from public.views     where user_id = uid;
  delete from public.live_love where user_id = uid;
  delete from public.viewer_item where user_id = uid;
  delete from public.search_history where user_id = uid;
  delete from public.viewer_profiles where user_id = uid;
  delete from auth.users where id = uid;
end $$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- 2. Drop the old engine --------------------------------------------------------------------------------------------------
drop function if exists public.suggest_feed(int);
drop function if exists public.suggest_related(uuid, int);
drop function if exists public.suggest_core(uuid, uuid);
drop function if exists public.ensure_groups();
drop function if exists public.rebuild_groups();
drop function if exists public.rebuild_groups_now();
drop function if exists public.viewer_profile(uuid);
drop function if exists public.vi_interest(real, real, int, boolean, int, int);
drop function if exists public.suggest_setting(text, real);
drop function if exists public.suggest_overview();
drop function if exists public.suggest_coverage();
drop function if exists public.continue_items(int);
drop function if exists public.log_impressions(text, uuid[], int[]);
drop function if exists public.log_tap(text, uuid);
drop function if exists public.roll_impressions();

drop table if exists public.group_item_scores;
drop table if exists public.taste_group_tags;
drop table if exists public.taste_groups;
drop table if exists public.suggest_state;
drop table if exists public.suggest_settings;
drop table if exists public.impression_daily;
drop table if exists public.impressions;

-- 3. Watch history is read-only --------------------------------------------------------------------------------------------
-- The hidden column stays (save_progress writes it); nothing sets it to true any more.
drop function if exists public.hide_history(uuid);
update public.viewer_item set hidden = false where hidden;     -- brings back the entries people removed earlier

-- 4. Internal helpers (never callable from the site) -------------------------------------------------------------------------
-- One viewer's points and playback state, one row per published item they have touched.
create or replace function public.item_points(p_user uuid)
returns table (item_id uuid, points real, viewed boolean, played boolean, last_position real, duration real)
language sql stable security definer set search_path = public
as $$
  with k as (
    select
      0.5::real   as view_points,      -- a view: 5 seconds of real playback (tracker.js PLAY_AFTER)
      1.0::real   as like_points,      -- a like
      1.5::real   as comment_points,   -- commenting, once per item however many comments
      0.8::float8 as played_at         -- an item is "played" once this share of it has been reached
  )
  select v.item_id,
         ((case when v.play_count > 0 then k.view_points else 0 end)
        + (case when v.liked then k.like_points else 0 end)
        + (case when v.comment_count > 0 then k.comment_points else 0 end))::real,
         v.play_count > 0,
         coalesce(coalesce(v.duration, i.duration) > 0 and v.max_position >= k.played_at * coalesce(v.duration, i.duration), false),
         v.last_position,
         coalesce(v.duration, i.duration)::real
  from public.viewer_item v
  join public.published_items i on i.id = v.item_id and i.status = 'published'
  cross join k
  where v.user_id = p_user;
$$;

-- One viewer's points for each tag.
create or replace function public.tag_points(p_user uuid)
returns table (tag_id uuid, points real)
language sql stable security definer set search_path = public
as $$
  select it.tag_id, sum(p.points)::real
  from public.item_points(p_user) p
  join public.item_tags it on it.item_id = p.item_id
  group by it.tag_id;
$$;

-- 5. The home feed ------------------------------------------------------------------------------------------------------------
-- A visitor (or guest) has no points, so every score is 0 and the order is newest first.
create or replace function public.suggest_feed(p_limit int default 60)
returns table (item_id uuid, score real, viewed boolean, played boolean, last_position real, duration real)
language plpgsql stable security definer set search_path = public
as $$
#variable_conflict use_column
declare
  PLAYED_FACTOR constant real := 0.5;     -- a played item keeps this share of its score
  uid uuid := case when auth.uid() is not null and public.is_member() then auth.uid() else null end;
begin
  return query
  with mine as (select * from public.item_points(uid)),
  tp as (select * from public.tag_points(uid)),
  cand as (
    select i.id, i.published_at, i.duration as item_duration
    from public.published_items i
    where i.status = 'published' and i.kind <> 'live' and i.public_media_key is not null
  ),
  summed as (
    select c.id, coalesce(sum(tp.points), 0)::real as pts
    from cand c
    left join public.item_tags it on it.item_id = c.id
    left join tp on tp.tag_id = it.tag_id
    group by c.id
  )
  select c.id,
         (s.pts * case when coalesce(m.played, false) then PLAYED_FACTOR else 1 end)::real as feed_score,
         coalesce(m.viewed, false),
         coalesce(m.played, false),
         coalesce(m.last_position, 0)::real,
         coalesce(m.duration, c.item_duration)::real
  from cand c
  join summed s on s.id = c.id
  left join mine m on m.item_id = c.id
  order by feed_score desc, c.published_at desc nulls last, c.id
  limit least(greatest(coalesce(p_limit, 60), 1), 200);
end $$;

-- 6. More from Fabris: 6 cards, never the current item -------------------------------------------------------------------------
--   slots 1-2: unplayed, sharing tags with this item   (most shared, then newest)
--   slots 3-4: unplayed, the viewer's favourites       (feed score, then newest)
--   slots 5-6: played, sharing tags                    (most shared, then newest)
--   A group that cannot fill its places passes them to the next list; 5-6 fall back to unplayed favourites;
--   anything still empty is filled newest first. Visitors: most shared, then newest.
create or replace function public.suggest_related(p_item uuid)
returns table (item_id uuid, slot int, played boolean)
language plpgsql stable security definer set search_path = public
as $$
#variable_conflict use_column
declare
  uid uuid := case when auth.uid() is not null and public.is_member() then auth.uid() else null end;
begin
  return query
  with mine as (select * from public.item_points(uid)),
  tp as (select * from public.tag_points(uid)),
  cur as (select it.tag_id from public.item_tags it where it.item_id = p_item),
  cand as (
    select i.id, i.published_at,
           coalesce(m.played, false) as is_played,
           (select count(*) from public.item_tags it join cur on cur.tag_id = it.tag_id where it.item_id = i.id) as shared,
           (select coalesce(sum(tp.points), 0) from public.item_tags it join tp on tp.tag_id = it.tag_id where it.item_id = i.id) as fav
    from public.published_items i
    left join mine m on m.item_id = i.id
    where i.status = 'published' and i.kind <> 'live' and i.public_media_key is not null and i.id is distinct from p_item
  ),
  -- each candidate's place in each of the lists
  ranked as (
    select c.*,
           row_number() over (order by c.shared desc, c.published_at desc nulls last, c.id) as r_shared,
           row_number() over (order by c.fav desc, c.published_at desc nulls last, c.id) as r_fav,
           row_number() over (order by c.published_at desc nulls last, c.id) as r_new
    from cand c
  ),
  -- slots 1-2
  g1 as (
    select r.id, row_number() over (order by r.r_shared) as n
    from ranked r where uid is not null and not r.is_played and r.shared > 0
    order by r.r_shared limit 2
  ),
  -- up to slot 4 (it also takes the places g1 could not fill)
  g2 as (
    select r.id, row_number() over (order by r.r_fav) as n
    from ranked r where uid is not null and not r.is_played and r.id not in (select id from g1)
    order by r.r_fav limit 4 - (select count(*) from g1)
  ),
  -- slots 5-6 (and any place still open before them)
  g3 as (
    select r.id, row_number() over (order by r.r_shared) as n
    from ranked r where uid is not null and r.is_played and r.shared > 0
    order by r.r_shared limit 6 - (select count(*) from g1) - (select count(*) from g2)
  ),
  -- fallback for 5-6: more unplayed favourites
  g4 as (
    select r.id, row_number() over (order by r.r_fav) as n
    from ranked r
    where uid is not null and not r.is_played and r.id not in (select id from g1 union all select id from g2)
    order by r.r_fav limit 6 - (select count(*) from g1) - (select count(*) from g2) - (select count(*) from g3)
  ),
  chosen as (
    select id, 1 as grp, n from g1
    union all select id, 2, n from g2
    union all select id, 3, n from g3
    union all select id, 4, n from g4
  ),
  -- whatever is still empty: newest first. For a visitor this is the whole list: most shared, then newest.
  rest as (
    select r.id, 5 as grp, case when uid is null then r.r_shared else r.r_new end as n
    from ranked r where r.id not in (select id from chosen)
  ),
  six as (
    select x.id, row_number() over (order by x.grp, x.n) as pos
    from (select * from chosen union all select * from rest) x
    order by x.grp, x.n
    limit 6
  )
  select s.id, s.pos::int, r.is_played
  from six s join ranked r on r.id = s.id
  order by s.pos;
end $$;

-- 7. Studio > Settings > Favourites (owner only; totals across all members, never one viewer's) --------------------------------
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
              group by i.kind) x), '[]'::jsonb)
    )
  );
end $$;

-- 8. Who may call what --------------------------------------------------------------------------------------------------------------
revoke all on function public.item_points(uuid), public.tag_points(uuid) from public, anon, authenticated;
revoke all on function public.suggest_feed(int), public.suggest_related(uuid), public.favourites_overview() from public, anon;
grant execute on function public.suggest_feed(int), public.suggest_related(uuid) to anon, authenticated;
grant execute on function public.favourites_overview() to authenticated;
