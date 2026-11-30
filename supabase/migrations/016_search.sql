-- 016: smart search (Part 3 of the suggestions plan)
-- ACTION: run ONCE in Supabase > SQL Editor, after 015. Safe to run again. It only adds things (and replaces
-- delete_my_account with the same function plus the search history).
--
--   * tag_aliases     other words for a tag ("evening" for Night). Managed in Studio > Settings > Tags. Public to read:
--                     the search runs in the visitor's browser and needs them.
--   * search_history  a signed-in viewer's own recent searches (by id only). Private: no policy, only the functions below.
--   * search_log      what people searched that found nothing or only part, with no identity at all: a term and a count
--                     per day. It also records which item people tapped after words nobody has an alias for, so Studio
--                     can suggest aliases.

-- 1. Aliases ------------------------------------------------------------------------------------------------------------
create table if not exists public.tag_aliases (
  id uuid primary key default gen_random_uuid(),
  tag_id uuid not null references public.tags(id) on delete cascade,
  alias text not null check (char_length(alias) between 1 and 40),
  created_at timestamptz not null default now()
);
create unique index if not exists tag_aliases_alias_idx on public.tag_aliases (lower(alias));
create index if not exists tag_aliases_tag_idx on public.tag_aliases (tag_id);
alter table public.tag_aliases enable row level security;
drop policy if exists "read aliases" on public.tag_aliases;
create policy "read aliases" on public.tag_aliases for select to anon, authenticated using (true);
drop policy if exists "owner full access" on public.tag_aliases;
create policy "owner full access" on public.tag_aliases for all to authenticated using (public.is_owner()) with check (public.is_owner());
grant select on public.tag_aliases to anon, authenticated;
grant insert, update, delete on public.tag_aliases to authenticated;        -- the policy above limits writes to the owner

-- 2. A viewer's own search history (private) ------------------------------------------------------------------------------
create table if not exists public.search_history (
  user_id uuid not null,
  query text not null check (char_length(query) between 2 and 80),
  searches int not null default 1,
  last_at timestamptz not null default now(),
  primary key (user_id, query)
);
alter table public.search_history enable row level security;
revoke all on public.search_history from anon, authenticated;

create or replace function public.search_norm(p text) returns text
language sql immutable
as $$ select left(lower(regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g')), 80) $$;

create or replace function public.save_search(p_query text) returns void
language plpgsql security definer set search_path = public
as $$
declare uid uuid := auth.uid(); q text := public.search_norm(p_query);
begin
  if uid is null or not public.is_member() or char_length(q) < 2 then return; end if;
  insert into public.search_history (user_id, query) values (uid, q)
  on conflict (user_id, query) do update set searches = public.search_history.searches + 1, last_at = now();
  delete from public.search_history h where h.user_id = uid and h.query not in (
    select s.query from public.search_history s where s.user_id = uid order by s.last_at desc limit 30);
end $$;

create or replace function public.my_searches(p_limit int default 8)
returns table (query text, last_at timestamptz)
language sql stable security definer set search_path = public
as $$
  select h.query, h.last_at from public.search_history h
  where h.user_id = auth.uid() and public.is_member()
  order by h.last_at desc limit least(greatest(coalesce(p_limit, 8), 1), 30);
$$;

create or replace function public.delete_search(p_query text) returns void
language sql security definer set search_path = public
as $$ delete from public.search_history where user_id = auth.uid() and query = public.search_norm(p_query) and public.is_member() $$;

create or replace function public.clear_searches() returns void
language sql security definer set search_path = public
as $$ delete from public.search_history where user_id = auth.uid() and public.is_member() $$;

-- 3. The not-found log: no viewer id, only counts per term per day ------------------------------------------------------------
create table if not exists public.search_log (
  day date not null default current_date,
  term text not null check (char_length(term) between 2 and 80),
  bucket text not null check (bucket in ('none', 'partial', 'tapped')),
  item_id uuid not null default '00000000-0000-0000-0000-000000000000',      -- only for 'tapped'
  n int not null default 1,
  primary key (day, term, bucket, item_id)
);
alter table public.search_log enable row level security;
revoke all on public.search_log from anon, authenticated;

-- none = nothing found; partial = something found but not everything the words asked for; tapped = after words nobody has
-- an alias for, this item was opened. Anyone may call it (visitors search too). Terms that look like contact details are dropped.
create or replace function public.log_search(p_query text, p_bucket text, p_item uuid default null) returns void
language plpgsql security definer set search_path = public
as $$
declare q text := public.search_norm(p_query); it uuid := '00000000-0000-0000-0000-000000000000';
begin
  if char_length(q) < 2 or p_bucket not in ('none', 'partial', 'tapped') then return; end if;
  if q ~ '@|https?:|www\.|[0-9]{5,}' then return; end if;
  if p_bucket = 'tapped' then
    if p_item is null or not public.item_published(p_item) then return; end if;
    it := p_item;
  end if;
  insert into public.search_log (day, term, bucket, item_id) values (current_date, q, p_bucket, it)
  on conflict (day, term, bucket, item_id) do update set n = public.search_log.n + 1;
  if random() < 0.01 then delete from public.search_log where day < current_date - 90; end if;
end $$;

-- 4. Studio: what people searched (owner only; no identities exist to show) ------------------------------------------------------
create or replace function public.search_overview() returns jsonb
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  return jsonb_build_object(
    'none', coalesce((select jsonb_agg(jsonb_build_object('term', x.term, 'n', x.n) order by x.n desc)
      from (select term, sum(n)::int as n from public.search_log where bucket = 'none' and day > current_date - 60
            group by term order by sum(n) desc limit 30) x), '[]'::jsonb),
    'partial', coalesce((select jsonb_agg(jsonb_build_object('term', x.term, 'n', x.n) order by x.n desc)
      from (select term, sum(n)::int as n from public.search_log where bucket = 'partial' and day > current_date - 60
            group by term order by sum(n) desc limit 30) x), '[]'::jsonb),
    -- words people typed that no tag or alias knows, with the tags of the items they then opened
    'suggestions', coalesce((select jsonb_agg(jsonb_build_object('term', s.term, 'n', s.n, 'tags', s.tags) order by s.n desc)
      from (
        select t.term, t.n, (
          select coalesce(jsonb_agg(jsonb_build_object('id', g.tag_id, 'name', g.name, 'n', g.w) order by g.w desc), '[]'::jsonb)
          from (select tg.id as tag_id, tg.name, sum(l.n)::int as w
                from public.search_log l
                join public.item_tags it on it.item_id = l.item_id
                join public.tags tg on tg.id = it.tag_id and tg.system_key is null
                where l.bucket = 'tapped' and l.term = t.term and l.day > current_date - 60
                  and not exists (select 1 from public.tag_aliases a where a.tag_id = tg.id and a.alias = t.term)
                group by tg.id, tg.name order by sum(l.n) desc limit 3) g) as tags
        from (select term, sum(n)::int as n from public.search_log where bucket = 'tapped' and day > current_date - 60
              group by term order by sum(n) desc limit 20) t
        where not exists (select 1 from public.tag_aliases a where a.alias = t.term)
          and not exists (select 1 from public.tags g2 where lower(g2.name) = t.term)) s), '[]'::jsonb)
  );
end $$;

-- 5. Who may call what ----------------------------------------------------------------------------------------------------------------
revoke all on function public.save_search(text), public.my_searches(int), public.delete_search(text), public.clear_searches(),
  public.log_search(text, text, uuid), public.search_overview() from public, anon;
grant execute on function public.save_search(text), public.my_searches(int), public.delete_search(text), public.clear_searches(),
  public.search_overview() to authenticated;
grant execute on function public.log_search(text, text, uuid) to anon, authenticated;

-- 6. Account deletion also removes the search history (everything else exactly as before) --------------------------------------------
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
  delete from public.impressions where user_id = uid;
  delete from public.search_history where user_id = uid;
  delete from public.viewer_profiles where user_id = uid;
  delete from auth.users where id = uid;
end $$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
