-- 018: total accounts + growth graph, and better end-of-item suggestions
-- ACTION: run ONCE in Supabase > SQL Editor, after 017. Safe to run again. It only adds or replaces functions.
--
--   1. account_growth()      owner only: how many real accounts (not guests) and how many joined each day.
--   2. suggest_related()     replaced. Used by "More from Fabris" and the end card:
--        * items the viewer has already played are NOT suggested, unless there is no unplayed item left
--        * the order rotates a little for each viewer, item and day, so the same few items do not always win
--        * items that have been suggested least get a bonus, so none is ignored for ever
--        * an item shown to this viewer here and not tapped moves down from the first showing
--      suggest_core() and suggest_feed() are not touched.
--   3. suggest_coverage()    owner only: the items suggested least (shown in Studio > Settings > Suggestions).

-- 1. Accounts ------------------------------------------------------------------------------------------------------------
create or replace function public.account_growth() returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  return jsonb_build_object(
    'total', (select count(*) from auth.users u where not coalesce(u.is_anonymous, false)),
    'daily', coalesce((
      select jsonb_agg(jsonb_build_object('day', d.day, 'n', d.n) order by d.day)
      from (select (u.created_at at time zone 'utc')::date as day, count(*)::int as n
            from auth.users u where not coalesce(u.is_anonymous, false)
            group by 1) d), '[]'::jsonb)
  );
end $$;

-- 2. Related / end card -----------------------------------------------------------------------------------------------------
create or replace function public.suggest_related(p_item uuid, p_limit int default 6)
returns table (item_id uuid, tier int, score real, explore boolean)
language plpgsql volatile security definer set search_path = public
as $$
#variable_conflict use_column
declare uid uuid := case when auth.uid() is not null and public.is_member() then auth.uid() else null end;
begin
  perform public.ensure_groups();
  return query
  with core as (select c.item_id, c.tier, c.score, c.explore from public.suggest_core(uid, p_item) c),
  played as (select v.item_id from public.viewer_item v where uid is not null and v.user_id = uid and v.play_count > 0),
  -- how often each item was suggested here (related + end card), to everybody, in the last 30 days
  expo as (
    select im.item_id, count(*)::float8 as shown from public.impressions im
    where im.surface in ('related', 'end') and im.seen_at > now() - interval '30 days' group by im.item_id
  ),
  avgexpo as (select coalesce(avg(coalesce(e.shown, 0)), 0)::float8 as a from core c left join expo e on e.item_id = c.item_id),
  -- shown to THIS viewer here in the last 7 days, and whether they tapped it
  mine as (
    select im.item_id, count(*)::float8 as shown, bool_or(im.tapped) as tapped from public.impressions im
    where uid is not null and im.user_id = uid and im.surface in ('related', 'end') and im.seen_at > now() - interval '7 days' group by im.item_id
  ),
  scored as (
    select c.item_id, c.tier, c.explore, (p.item_id is not null) as is_played,
           (c.score
            + 1.2 * case when (select a from avgexpo) <= 0 then 1.0 else 1.0 - least(coalesce(e.shown, 0) / (select a from avgexpo), 1.0) end
            + case when c.explore then 1.0 else 0 end)
           * (0.7 + 0.6 * ((hashtext(coalesce(uid::text, '') || p_item::text || current_date::text || c.item_id::text)::bigint + 2147483648) / 4294967296.0))
           * case when m.item_id is null or m.tapped then 1.0 else 1.0 - least(0.2 * m.shown, 0.6) end as sc
    from core c
    left join played p on p.item_id = c.item_id
    left join expo e on e.item_id = c.item_id
    left join mine m on m.item_id = c.item_id
  ),
  -- Unplayed items only; played ones are used only when there is nothing unplayed at all.
  pick as (select * from scored s where not s.is_played or not exists (select 1 from scored x where not x.is_played))
  select p.item_id, p.tier, p.sc::real, p.explore from pick p
  order by p.sc desc, p.item_id
  limit least(greatest(coalesce(p_limit, 6), 1), 50);
end $$;

-- 3. Which items are suggested least (owner) --------------------------------------------------------------------------------
create or replace function public.suggest_coverage() returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('title', x.title, 'shown', x.shown, 'tapped', x.tapped) order by x.shown, x.title)
    from (
      select i.title,
             (select count(*) from public.impressions im where im.item_id = i.id and im.surface in ('related', 'end') and im.seen_at > now() - interval '30 days')::int as shown,
             (select count(*) from public.impressions im where im.item_id = i.id and im.surface in ('related', 'end') and im.tapped and im.seen_at > now() - interval '30 days')::int as tapped
      from public.published_items i
      where i.status = 'published' and i.kind <> 'live' and i.public_media_key is not null
      order by 2, i.title limit 15) x), '[]'::jsonb);
end $$;

revoke all on function public.account_growth(), public.suggest_coverage() from public, anon;
grant execute on function public.account_growth(), public.suggest_coverage() to authenticated;
revoke all on function public.suggest_related(uuid, int) from public;
grant execute on function public.suggest_related(uuid, int) to anon, authenticated;
