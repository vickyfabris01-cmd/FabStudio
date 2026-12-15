-- 022: reels (portrait videos)
-- ACTION: run ONCE in Supabase > SQL Editor, after 021, BEFORE deploying the site and Studio. Safe to run again.
--
--   * published_items.is_reel   a reel is a normal video item with this switch on.
--   * items_public              shows is_reel (added at the end; nothing existing changes).
--   * suggest_feed / suggest_related   leave reels out, so they never appear among the poems.
--   * suggest_reels             the order of the reels for a viewer: not yet watched first, then by tag points, then newest.
--   * Love on a reel is stored as a 'like', so counts, points and the profile list need no change.

alter table public.published_items add column if not exists is_reel boolean not null default false;

-- Dropped and made again (in one go), so it does not matter which columns the current view has.
drop view if exists public.items_public;
create view public.items_public with (security_invoker = false) as
select i.id, i.kind, i.title, i.description, i.mime, i.duration,
       i.public_media_key, i.public_thumb_key, i.published_at, i.comments_enabled, i.reactions_enabled,
       coalesce(c.n_views, 0) as n_views, coalesce(c.n_love, 0) as n_love, coalesce(c.n_like, 0) as n_like,
       coalesce(c.n_reactions, 0) as n_reactions, coalesce(c.n_comments, 0) as n_comments,
       i.source_live_id, i.thumb_kind,
       i.allow_download, i.public_alt_key, i.alt_mime, i.scene, i.public_bg_key, i.show_lyrics,
       case when i.show_lyrics then i.lyrics end as lyrics,
       i.album_title, i.album_pos,
       i.youtube_id,
       i.lyrics_available,
       i.is_reel
from public.published_items i
left join public.counters c on c.item_id = i.id
where i.status = 'published';

revoke all on public.items_public from anon, authenticated;
grant select on public.items_public to anon, authenticated;

-- The home feed and More from Fabris, exactly as in 019 except that reels are left out.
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
    where i.status = 'published' and i.kind <> 'live' and i.public_media_key is not null and not i.is_reel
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
    where i.status = 'published' and i.kind <> 'live' and i.public_media_key is not null and not i.is_reel and i.id is distinct from p_item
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

-- The reels in this viewer's order. A visitor has no points, so theirs is newest first.
create or replace function public.suggest_reels(p_limit int default 200)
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
    where i.status = 'published' and i.kind <> 'live' and i.public_media_key is not null and i.is_reel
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
  order by coalesce(m.viewed, false), feed_score desc, c.published_at desc nulls last, c.id
  limit least(greatest(coalesce(p_limit, 200), 1), 200);
end $$;

revoke all on function public.suggest_feed(int), public.suggest_related(uuid), public.suggest_reels(int) from public, anon;
grant execute on function public.suggest_feed(int), public.suggest_related(uuid), public.suggest_reels(int) to anon, authenticated;
