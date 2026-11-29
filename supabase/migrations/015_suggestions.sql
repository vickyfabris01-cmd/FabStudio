-- 015: the suggestions engine (Part 2 of the suggestions plan)
-- ACTION: run ONCE in Supabase > SQL Editor, after 014. Safe to run again. It only adds things.
--
-- How it works (everything is computed from the facts in viewer_item, the tags, and what was shown):
--   * a viewer's TASTE PROFILE: how strongly they lean to each tag, from their latest plays (about the last 10),
--     the newest counting most. Finishing and liking count more than a quick exit.
--   * TASTE GROUPS: the profiles of all viewers clustered into a few patterns (about 4). A group is a list of tag
--     weights and what its members finished. It stores no viewer ids. Which groups a viewer is near is worked out
--     fresh every time from their latest activity, so they move between groups as they watch.
--   * ENGINE PICKS: what viewers near you finished that you have not.
--   * RANKING: New + tag match, then engine picks, then New, then tag match, then most liked. Items shown many times
--     without a tap move down (fatigue). One item outside the viewer's profile is flagged as the exploration pick.
--   * Visitors and guests (no account) simply get New and most liked.
-- Nothing here reads or shows a name or an email. The per-viewer tables have no policies at all.

-- 1. Settings you can change in Studio > Settings > Suggestions -------------------------------------------------------
create table if not exists public.suggest_settings (key text primary key, value real not null);
insert into public.suggest_settings (key, value) values
  ('window', 10),             -- how many of a viewer's latest plays shape their profile
  ('fade', 0.8),              -- each older play counts this much of the one after it (0.8 = a fifth less each step)
  ('groups', 4),              -- how many taste groups to build (1 to 8)
  ('refresh_minutes', 360)    -- how often the groups are rebuilt
on conflict (key) do nothing;
alter table public.suggest_settings enable row level security;
drop policy if exists "owner full access" on public.suggest_settings;
create policy "owner full access" on public.suggest_settings for all to authenticated using (public.is_owner()) with check (public.is_owner());

create or replace function public.suggest_setting(p_key text, p_default real) returns real
language sql stable security definer set search_path = public
as $$ select coalesce((select value from public.suggest_settings where key = p_key), p_default) $$;

-- 2. Groups (no viewer ids anywhere in these tables) ---------------------------------------------------------------------
create table if not exists public.suggest_state (id int primary key check (id = 1), groups_built_at timestamptz);
create table if not exists public.taste_groups (id int primary key, size int not null, built_at timestamptz not null default now());
create table if not exists public.taste_group_tags (
  group_id int not null references public.taste_groups(id) on delete cascade,
  tag_id uuid not null references public.tags(id) on delete cascade,
  weight real not null,
  primary key (group_id, tag_id)
);
create table if not exists public.group_item_scores (
  group_id int not null references public.taste_groups(id) on delete cascade,
  item_id uuid not null references public.published_items(id) on delete cascade,
  sum_interest real not null,
  primary key (group_id, item_id)
);
alter table public.suggest_state enable row level security;
alter table public.taste_groups enable row level security;
alter table public.taste_group_tags enable row level security;
alter table public.group_item_scores enable row level security;
revoke all on public.suggest_state, public.taste_groups, public.taste_group_tags, public.group_item_scores from anon, authenticated;

-- 3. What was shown (private; no policies) -----------------------------------------------------------------------------
create table if not exists public.impressions (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  item_id uuid not null references public.published_items(id) on delete cascade,
  surface text not null check (surface in ('feed', 'related', 'end', 'search')),
  rank int,
  tapped boolean not null default false,
  seen_at timestamptz not null default now()
);
create index if not exists impressions_user_idx on public.impressions (user_id, item_id, seen_at desc);
create table if not exists public.impression_daily (
  day date not null,
  item_id uuid not null references public.published_items(id) on delete cascade,
  surface text not null,
  shown int not null default 0,
  tapped int not null default 0,
  primary key (day, item_id, surface)
);
alter table public.impressions enable row level security;
alter table public.impression_daily enable row level security;
revoke all on public.impressions, public.impression_daily from anon, authenticated;

-- 4. Interest and the taste profile ---------------------------------------------------------------------------------------
-- How much one viewer cares about one item. Real listening time against the length (so a short and a long item compare
-- fairly), plus finishing, a like, comments and a tap to YouTube. A quick exit adds next to nothing.
create or replace function public.vi_interest(p_listened real, p_duration real, p_completions int, p_liked boolean, p_comments int, p_outbound int)
returns real language sql immutable
as $$
  select (least(coalesce(p_listened, 0) / greatest(coalesce(p_duration, 30), 30), 1.5)
        + case when coalesce(p_completions, 0) > 0 then 0.8 else 0 end
        + case when coalesce(p_liked, false) then 1.0 else 0 end
        + 0.5 * least(coalesce(p_comments, 0), 2)
        + case when coalesce(p_outbound, 0) > 0 then 0.3 else 0 end)::real
$$;

-- The tag weights of one viewer: the latest plays (window), each older one fading by `fade`.
create or replace function public.viewer_profile(p_user uuid)
returns table (tag_id uuid, weight real)
language sql stable security definer set search_path = public
as $$
  with act as (
    select v.item_id,
           public.vi_interest(v.listened_seconds, v.duration, v.completions, v.liked, v.comment_count, v.outbound_clicks) as s,
           row_number() over (order by coalesce(v.last_played_at, v.updated_at) desc) as rn
    from public.viewer_item v
    join public.published_items i on i.id = v.item_id and i.status = 'published'
    where v.user_id = p_user and (v.play_count > 0 or v.liked or v.comment_count > 0)
  )
  select it.tag_id, sum(power(public.suggest_setting('fade', 0.8)::float8, (a.rn - 1)::float8) * a.s)::real
  from act a join public.item_tags it on it.item_id = a.item_id
  where a.rn <= public.suggest_setting('window', 10)::int and a.s > 0
  group by it.tag_id;
$$;

-- 5. Building the groups (a small k-means over the viewers' profiles) -------------------------------------------------
create or replace function public.rebuild_groups() returns void
language plpgsql security definer set search_path = public
as $$
#variable_conflict use_column
declare k int; n int; i int; seed uuid; r int;
begin
  if not pg_try_advisory_xact_lock(15015) then return; end if;     -- someone else is building it right now
  k := greatest(1, least(public.suggest_setting('groups', 4)::int, 8));

  create temp table tp (user_id uuid, tag_id uuid, w float8) on commit drop;
  create temp table tc (g int, tag_id uuid, w float8) on commit drop;
  create temp table tcn (g int, tag_id uuid, w float8) on commit drop;
  create temp table ts (g int, user_id uuid) on commit drop;
  create temp table tb (user_id uuid primary key, best float8) on commit drop;
  create temp table ta (user_id uuid primary key, g int) on commit drop;

  insert into tp
    select u.user_id, vp.tag_id, vp.weight
    from (select distinct user_id from public.viewer_item where play_count > 0 or liked or comment_count > 0) u
    cross join lateral public.viewer_profile(u.user_id) vp;
  update tp set w = tp.w / nn.norm
    from (select user_id, sqrt(sum(w * w)) as norm from tp group by user_id) nn
    where nn.user_id = tp.user_id and nn.norm > 0;

  select count(distinct user_id) into n from tp;
  delete from public.taste_groups;
  insert into public.suggest_state (id, groups_built_at) values (1, now())
    on conflict (id) do update set groups_built_at = now();
  if n = 0 then return; end if;
  k := least(k, n);

  -- seeds: the viewer with the most tags first, then always the viewer least like the seeds so far
  insert into tb select distinct user_id, 0 from tp;
  select user_id into seed from tp group by user_id order by count(*) desc, user_id limit 1;
  i := 1;
  loop
    insert into ts values (i, seed);
    update tb set best = greatest(tb.best, s.sim)
      from (select a.user_id, sum(a.w * b.w) as sim from tp a join tp b on b.tag_id = a.tag_id and b.user_id = seed group by a.user_id) s
      where s.user_id = tb.user_id;
    exit when i >= k;
    select user_id into seed from tb where user_id not in (select user_id from ts) order by best, user_id limit 1;
    exit when seed is null;
    i := i + 1;
  end loop;
  insert into tc select ts.g, p.tag_id, p.w from ts join tp p on p.user_id = ts.user_id;

  for r in 1..7 loop
    truncate ta;
    insert into ta
      select distinct on (user_id) user_id, g
      from (select p.user_id, c.g, sum(p.w * c.w) as s from tp p join tc c on c.tag_id = p.tag_id group by p.user_id, c.g) x
      order by user_id, s desc, g;
    exit when r = 7;
    truncate tcn;
    insert into tcn
      select a.g, p.tag_id, sum(p.w) / (select count(*) from ta t where t.g = a.g)
      from ta a join tp p on p.user_id = a.user_id group by a.g, p.tag_id;
    truncate tc;
    insert into tc
      select c.g, c.tag_id, c.w / nn.norm
      from tcn c join (select g, sqrt(sum(w * w)) as norm from tcn group by g) nn on nn.g = c.g where nn.norm > 0;
  end loop;

  insert into public.taste_groups (id, size) select g, count(*) from ta group by g;
  insert into public.taste_group_tags (group_id, tag_id, weight)
    select g, tag_id, w from tc where g in (select id from public.taste_groups);
  insert into public.group_item_scores (group_id, item_id, sum_interest)
    select a.g, v.item_id, sum(public.vi_interest(v.listened_seconds, v.duration, v.completions, v.liked, v.comment_count, v.outbound_clicks))
    from ta a
    join public.viewer_item v on v.user_id = a.user_id
    join public.published_items pi on pi.id = v.item_id and pi.status = 'published'
    where v.play_count > 0 or v.liked or v.comment_count > 0
    group by a.g, v.item_id
    having sum(public.vi_interest(v.listened_seconds, v.duration, v.completions, v.liked, v.comment_count, v.outbound_clicks)) > 0;
end $$;

create or replace function public.ensure_groups() returns void
language plpgsql security definer set search_path = public
as $$
declare built timestamptz;
begin
  select groups_built_at into built from public.suggest_state where id = 1;
  if built is null or built < now() - make_interval(mins => public.suggest_setting('refresh_minutes', 360)::int) then
    perform public.rebuild_groups();
  end if;
end $$;

-- 6. The score of every item for one viewer ---------------------------------------------------------------------------
-- p_user null = a visitor (New and most liked). p_current = the item being viewed (for Related), or null.
create or replace function public.suggest_core(p_user uuid, p_current uuid)
returns table (item_id uuid, tier int, score real, explore boolean, finished boolean)
language plpgsql volatile security definer set search_path = public
as $$
#variable_conflict use_column
begin
  return query
  with prof as (select vp.tag_id, vp.weight from public.viewer_profile(p_user) vp),
  tot as (select coalesce(sum(weight), 0)::float8 as t, sqrt(coalesce(sum(weight * weight), 0))::float8 as n from prof),
  cand as (
    select i.id, i.published_at from public.published_items i
    where i.status = 'published' and i.kind <> 'live' and i.public_media_key is not null and (p_current is null or i.id <> p_current)
  ),
  -- how much of the viewer's taste this item's tags cover (0 to 1)
  tm as (
    select c.id, case when (select t from tot) > 0 then coalesce(sum(p.weight), 0) / (select t from tot) else 0 end as m
    from cand c left join public.item_tags it on it.item_id = c.id left join prof p on p.tag_id = it.tag_id
    group by c.id
  ),
  -- the groups this viewer is near right now, and what those groups finished (never counting the viewer's own plays)
  ng as (
    select gt.group_id as gid, gs.size,
           sum(p.weight * gt.weight)::float8 / nullif((select n from tot), 0) as sim
    from prof p
    join public.taste_group_tags gt on gt.tag_id = p.tag_id
    join public.taste_groups gs on gs.id = gt.group_id
    group by gt.group_id, gs.size
  ),
  topg as (select gid from ng order by sim desc, gid limit 1),
  own as (
    select v.item_id, public.vi_interest(v.listened_seconds, v.duration, v.completions, v.liked, v.comment_count, v.outbound_clicks)::float8 as s
    from public.viewer_item v where v.user_id = p_user
  ),
  eng as (
    select gi.item_id,
           sum(ng.sim * (ng.size::float8 / (ng.size + 3))
               * greatest(gi.sum_interest - case when ng.gid = (select gid from topg) then coalesce(o.s, 0) else 0 end, 0)
               / greatest(ng.size - case when ng.gid = (select gid from topg) then 1 else 0 end, 1)) as e
    from ng
    join public.group_item_scores gi on gi.group_id = ng.gid
    left join own o on o.item_id = gi.item_id
    where ng.sim >= 0.1
    group by gi.item_id
  ),
  engmax as (select coalesce(max(e), 0) as mx from eng),
  fat as (
    select im.item_id, count(*) as shown, count(*) filter (where im.tapped) as taps
    from public.impressions im
    where im.user_id = p_user and im.seen_at > now() - interval '14 days'
    group by im.item_id
  ),
  fin as (select v.item_id from public.viewer_item v where v.user_id = p_user and v.completions > 0),
  likes as (select c.item_id, c.n_like from public.counters c),
  maxl as (select coalesce(max(n_like), 0) as mx from likes),
  curtags as (select it.tag_id from public.item_tags it where it.item_id = p_current),
  rel as (
    select it.item_id,
           count(*)::float8 / nullif((select count(*) from curtags) + (select count(*) from public.item_tags x where x.item_id = it.item_id) - count(*), 0) as j
    from public.item_tags it join curtags ct on ct.tag_id = it.tag_id
    group by it.item_id
  ),
  scored as (
    select c.id, c.published_at,
           (c.published_at > now() - interval '7 days') as is_new,
           tm.m,
           case when (select mx from engmax) > 0 then coalesce(e.e, 0) / (select mx from engmax) else 0 end as en,
           coalesce(l.n_like, 0) as nl,
           case when f.item_id is null or f.taps > 0 then 1.0 else 1.0 - least(greatest(f.shown - 2, 0) * 0.1, 0.6) end as fatf,
           (fi.item_id is not null) as is_fin,
           coalesce(r.j, 0) as rj
    from cand c
    join tm on tm.id = c.id
    left join eng e on e.item_id = c.id
    left join likes l on l.item_id = c.id
    left join fat f on f.item_id = c.id
    left join fin fi on fi.item_id = c.id
    left join rel r on r.item_id = c.id
  ),
  tiered as (
    select s.*,
           case when s.is_new and s.m >= 0.15 then 1      -- New + tag match
                when s.en > 0 then 2                       -- engine picks
                when s.is_new then 3                       -- New
                when s.m >= 0.15 then 4                    -- tag match
                else 5 end as tr                           -- the rest, by likes
    from scored s
  ),
  final as (
    select t.id, t.tr, t.is_fin, t.m,
           ((6 - t.tr)::float8
            + 0.99 * case t.tr
                       when 1 then t.m
                       when 2 then t.en
                       when 3 then greatest(1 - extract(epoch from (now() - t.published_at))::float8 / 604800.0, 0)
                       when 4 then t.m
                       else ln(1 + t.nl) / (ln(1 + (select mx from maxl)) + 1) end
            + 0.5 * t.rj) * t.fatf * case when t.is_fin then 0.3 else 1 end as sc
    from tiered t
  ),
  ex as (
    select f.id from final f
    where (select t from tot) > 0 and f.m < 0.05 and not f.is_fin
    order by md5(coalesce(p_user::text, '') || current_date::text || f.id::text) limit 1
  )
  select f.id, f.tr, f.sc::real, coalesce(f.id = (select id from ex), false), f.is_fin
  from final f order by f.sc desc, f.id;
end $$;

-- 7. What the site calls ---------------------------------------------------------------------------------------------------
create or replace function public.suggest_feed(p_limit int default 60)
returns table (item_id uuid, tier int, score real, explore boolean)
language plpgsql volatile security definer set search_path = public
as $$
#variable_conflict use_column
declare uid uuid := case when auth.uid() is not null and public.is_member() then auth.uid() else null end;
begin
  perform public.ensure_groups();
  return query
    select c.item_id, c.tier, c.score, c.explore from public.suggest_core(uid, null) c
    order by c.score desc, c.item_id limit least(greatest(coalesce(p_limit, 60), 1), 200);
end $$;

-- Related: ranked like the feed, leaning to items that share tags with this one, skipping this one and anything finished.
create or replace function public.suggest_related(p_item uuid, p_limit int default 6)
returns table (item_id uuid, tier int, score real, explore boolean)
language plpgsql volatile security definer set search_path = public
as $$
#variable_conflict use_column
declare uid uuid := case when auth.uid() is not null and public.is_member() then auth.uid() else null end;
begin
  perform public.ensure_groups();
  return query
    select c.item_id, c.tier, c.score, c.explore from public.suggest_core(uid, p_item) c
    where not c.finished
    order by c.score desc, c.item_id limit least(greatest(coalesce(p_limit, 6), 1), 50);
end $$;

-- The Continue row: items the viewer left part-way (not finished, not removed from their history).
create or replace function public.continue_items(p_limit int default 10)
returns table (item_id uuid, title text, public_thumb_key text, item_duration real, last_position real, last_played_at timestamptz)
language sql stable security definer set search_path = public
as $$
  select v.item_id, i.title, i.public_thumb_key, i.duration::real, v.last_position, v.last_played_at
  from public.viewer_item v join public.items_public i on i.id = v.item_id
  where v.user_id = auth.uid() and public.is_member() and i.kind <> 'live'
    and v.play_count > 0 and not v.hidden and not v.last_finished and v.last_position >= 5
    and coalesce(v.duration, i.duration) - v.last_position > least(0.1 * coalesce(v.duration, i.duration), 30)
  order by v.last_played_at desc nulls last
  limit least(greatest(coalesce(p_limit, 10), 1), 30);
$$;

-- What was shown, and what was tapped (signed-in viewers only; the page counts a card after about a second in view).
create or replace function public.roll_impressions() returns void
language plpgsql security definer set search_path = public
as $$
begin
  with old as (
    delete from public.impressions where seen_at < now() - interval '60 days'
    returning item_id, surface, (seen_at at time zone 'utc')::date as d, tapped
  )
  insert into public.impression_daily (day, item_id, surface, shown, tapped)
  select d, item_id, surface, count(*), count(*) filter (where tapped) from old group by d, item_id, surface
  on conflict (day, item_id, surface) do update
    set shown = public.impression_daily.shown + excluded.shown, tapped = public.impression_daily.tapped + excluded.tapped;
end $$;

create or replace function public.log_impressions(p_surface text, p_items uuid[], p_ranks int[] default null)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_member() or p_surface not in ('feed', 'related', 'end', 'search') or p_items is null then return; end if;
  insert into public.impressions (user_id, item_id, surface, rank)
  select auth.uid(), x.id, p_surface, x.rk
  from unnest(p_items[1:50], coalesce(p_ranks, array[]::int[])) as x(id, rk)
  where public.item_published(x.id);
  if random() < 0.02 then perform public.roll_impressions(); end if;
end $$;

create or replace function public.log_tap(p_surface text, p_item uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare uid uuid := auth.uid(); last_id bigint;
begin
  if uid is null or not public.is_member() or p_surface not in ('feed', 'related', 'end', 'search') or not public.item_published(p_item) then return; end if;
  select id into last_id from public.impressions
    where user_id = uid and item_id = p_item and surface = p_surface and seen_at > now() - interval '1 day'
    order by seen_at desc limit 1;
  if last_id is null then
    insert into public.impressions (user_id, item_id, surface, tapped) values (uid, p_item, p_surface, true);
  else
    update public.impressions set tapped = true where id = last_id;
  end if;
end $$;

-- 8. Studio: aggregates only (owner) -----------------------------------------------------------------------------------------
create or replace function public.suggest_overview() returns jsonb
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  return jsonb_build_object(
    'built_at', (select groups_built_at from public.suggest_state where id = 1),
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object('id', g.id, 'size', g.size, 'tags', (
        select coalesce(jsonb_agg(x.name), '[]'::jsonb) from (
          select t.name from public.taste_group_tags gt join public.tags t on t.id = gt.tag_id
          where gt.group_id = g.id order by gt.weight desc limit 5) x)) order by g.size desc)
      from public.taste_groups g), '[]'::jsonb),
    'surfaces', coalesce((
      select jsonb_agg(jsonb_build_object('surface', s.surface, 'shown', s.shown, 'tapped', s.tapped) order by s.surface)
      from (select surface, sum(shown)::int as shown, sum(tapped)::int as tapped from (
              select surface, count(*)::int as shown, (count(*) filter (where tapped))::int as tapped from public.impressions group by surface
              union all
              select surface, sum(shown)::int, sum(tapped)::int from public.impression_daily group by surface) u
            group by surface) s), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('title', x.title, 'viewers', x.viewers, 'plays', x.plays, 'avg_completion', x.avgc) order by x.plays desc)
      from (select i.title, (count(*) filter (where v.play_count > 0))::int as viewers, sum(v.play_count)::int as plays,
                   round((avg(least(v.max_position / nullif(coalesce(v.duration, i.duration), 0), 1)) filter (where v.play_count > 0))::numeric, 2) as avgc
            from public.viewer_item v join public.published_items i on i.id = v.item_id
            where i.status = 'published' and v.play_count > 0
            group by i.id, i.title order by sum(v.play_count) desc limit 20) x), '[]'::jsonb)
  );
end $$;

create or replace function public.rebuild_groups_now() returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  perform public.rebuild_groups();
end $$;

-- 9. Who may call what ----------------------------------------------------------------------------------------------------------
revoke all on function public.suggest_setting(text, real), public.viewer_profile(uuid), public.rebuild_groups(), public.ensure_groups(),
  public.suggest_core(uuid, uuid), public.roll_impressions() from public, anon, authenticated;
revoke all on function public.suggest_feed(int), public.suggest_related(uuid, int), public.continue_items(int),
  public.log_impressions(text, uuid[], int[]), public.log_tap(text, uuid), public.suggest_overview(), public.rebuild_groups_now()
  from public, anon;
grant execute on function public.suggest_feed(int), public.suggest_related(uuid, int) to anon, authenticated;
grant execute on function public.continue_items(int), public.log_impressions(text, uuid[], int[]), public.log_tap(text, uuid),
  public.suggest_overview(), public.rebuild_groups_now() to authenticated;
