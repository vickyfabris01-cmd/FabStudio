-- 014: tags and viewer facts (Part 1 of the suggestions plan)
-- ACTION: run ONCE in Supabase > SQL Editor, after 013. Safe to run again. It only adds things; nothing existing is
-- dropped or renamed (two functions and one view are replaced by versions that do everything they did before).
--
--   * tag_types, tags, item_tags     what each item is about. Anyone can read the tags of published items; only the
--                                    owner writes them.
--   * published_items.lyrics_available   ticked in Studio on a video item; a locked "Lyrics" tag follows it by itself.
--   * viewer_item                    one row per viewer and item: how far they got, how long they listened, plays,
--                                    plus copies of their view, like and comments. PRIVATE: no policy, no owner policy,
--                                    only the functions below can touch it, and each one works on the caller's own rows.
--   * save_progress, get_progress, record_outbound, my_history, hide_history, my_reactions
--   * a publish needs at least one tag (checked here for a first publish, and in Studio for every Update)
--   * merge_users and delete_my_account also handle viewer_item

-- 1. Tag types and tags ------------------------------------------------------------------------------------------
create table if not exists public.tag_types (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(name) between 1 and 40),
  sort int not null default 0
);

create table if not exists public.tags (
  id uuid primary key default gen_random_uuid(),
  type_id uuid not null references public.tag_types(id) on delete restrict,
  name text not null check (char_length(name) between 1 and 40),
  system_key text unique,                       -- a tag the app keeps by itself (Lyrics); it cannot be renamed or deleted
  created_at timestamptz not null default now()
);
create unique index if not exists tags_type_name_idx on public.tags (type_id, lower(name));

create table if not exists public.item_tags (
  item_id uuid not null references public.published_items(id) on delete cascade,
  tag_id uuid not null references public.tags(id) on delete cascade,
  primary key (item_id, tag_id)
);
create index if not exists item_tags_tag_idx on public.item_tags (tag_id);

alter table public.tag_types enable row level security;
alter table public.tags enable row level security;
alter table public.item_tags enable row level security;

drop policy if exists "read tag types" on public.tag_types;
create policy "read tag types" on public.tag_types for select to anon, authenticated using (true);
drop policy if exists "owner full access" on public.tag_types;
create policy "owner full access" on public.tag_types for all to authenticated using (public.is_owner()) with check (public.is_owner());

drop policy if exists "read tags" on public.tags;
create policy "read tags" on public.tags for select to anon, authenticated using (true);
drop policy if exists "owner full access" on public.tags;
create policy "owner full access" on public.tags for all to authenticated using (public.is_owner()) with check (public.is_owner());

drop policy if exists "read published item tags" on public.item_tags;
create policy "read published item tags" on public.item_tags for select to anon, authenticated using (public.item_published(item_id));
drop policy if exists "owner full access" on public.item_tags;
create policy "owner full access" on public.item_tags for all to authenticated using (public.is_owner()) with check (public.is_owner());

grant select on public.tag_types, public.tags, public.item_tags to anon, authenticated;
grant insert, update, delete on public.tag_types, public.tags, public.item_tags to authenticated;   -- the policies above limit writes to the owner

-- The types, the three languages and the locked Lyrics tag. You add everything else in Studio, Settings, Tags.
insert into public.tag_types (name, sort) values
  ('Theme', 1), ('Mood', 2), ('Form', 3), ('Language', 4), ('Occasion', 5), ('Delivery', 6)
on conflict (name) do nothing;

insert into public.tags (type_id, name)
select t.id, v.n from public.tag_types t join (values ('Luo'), ('English'), ('Kiswahili')) as v(n) on t.name = 'Language'
on conflict do nothing;

insert into public.tags (type_id, name, system_key)
select id, 'Lyrics', 'lyrics' from public.tag_types where name = 'Delivery'
on conflict do nothing;

-- A locked tag cannot be renamed or deleted.
create or replace function public.trg_system_tag_guard() returns trigger
language plpgsql set search_path = public
as $$
begin
  if old.system_key is not null then raise exception 'this tag is managed by the app'; end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists system_tag_guard on public.tags;
create trigger system_tag_guard before update or delete on public.tags
  for each row execute function public.trg_system_tag_guard();

-- 2. Lyrics available -> the locked Lyrics tag ----------------------------------------------------------------------
alter table public.published_items add column if not exists lyrics_available boolean not null default false;

create or replace function public.trg_lyrics_tag() returns trigger
language plpgsql security definer set search_path = public
as $$
declare tid uuid;
begin
  select id into tid from public.tags where system_key = 'lyrics';
  if tid is null then return null; end if;
  if new.lyrics_available then
    insert into public.item_tags (item_id, tag_id) values (new.id, tid) on conflict do nothing;
  else
    delete from public.item_tags where item_id = new.id and tag_id = tid;
  end if;
  return null;
end $$;
drop trigger if exists lyrics_tag on public.published_items;
create trigger lyrics_tag after insert or update of lyrics_available on public.published_items
  for each row execute function public.trg_lyrics_tag();

-- 3. A publish needs at least one tag (not counting the locked Lyrics tag) ---------------------------------------------
-- Checked here when an item becomes public or its public files change. Studio checks it again on every Update.
-- Ordinary edits of an item that is already public (title, switches) are never blocked, and neither are lives.
create or replace function public.trg_require_tag() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.status is distinct from 'published' or new.kind = 'live' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'published'
     and new.public_media_key is not distinct from old.public_media_key
     and new.public_thumb_key is not distinct from old.public_thumb_key
     and new.public_alt_key   is not distinct from old.public_alt_key
     and new.public_bg_key    is not distinct from old.public_bg_key then
    return new;
  end if;
  if not exists (select 1 from public.item_tags it join public.tags t on t.id = it.tag_id
                 where it.item_id = new.id and t.system_key is null) then
    raise exception 'tags required: add at least one tag before publishing';
  end if;
  return new;
end $$;
drop trigger if exists require_tag on public.published_items;
create trigger require_tag before insert or update on public.published_items
  for each row execute function public.trg_require_tag();

-- 4. viewer_item: the facts, one row per viewer and item (private) ------------------------------------------------
create table if not exists public.viewer_item (
  user_id uuid not null,
  item_id uuid not null references public.published_items(id) on delete cascade,
  -- playback (written by save_progress)
  last_position real not null default 0,          -- seconds, where to resume
  max_position real not null default 0,           -- the furthest point reached
  duration real,                                  -- the length the player reported
  listened_seconds real not null default 0,       -- real playing time, seeks do not count
  play_count int not null default 0,              -- a play counts after about 5 seconds of playback
  completions int not null default 0,
  last_finished boolean not null default false,   -- the latest play reached the end (then Replay starts from 0)
  auto_started boolean not null default false,    -- the latest play started by itself (Part 2 uses this)
  mode text check (mode in ('listen', 'watch')),
  outbound_clicks int not null default 0,         -- taps on "Watch on YouTube"
  first_played_at timestamptz,
  last_played_at timestamptz,
  hidden boolean not null default false,          -- removed from the viewer's history list; the facts stay
  -- copies, filled by triggers from views, reactions and comments (those tables stay the truth)
  first_viewed_at timestamptz,
  liked boolean not null default false,
  comment_count int not null default 0,
  last_commented_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, item_id)
);
create index if not exists viewer_item_item_idx on public.viewer_item (item_id);
create index if not exists viewer_item_played_idx on public.viewer_item (user_id, last_played_at desc);
alter table public.viewer_item enable row level security;
revoke all on public.viewer_item from anon, authenticated;     -- no policies on purpose, not even for the owner

-- 4a. Copies from views, likes and comments
create or replace function public.trg_vi_view() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.viewer_item (user_id, item_id, first_viewed_at) values (new.user_id, new.item_id, new.created_at)
  on conflict (user_id, item_id) do update set first_viewed_at = excluded.first_viewed_at, updated_at = now();
  return null;
end $$;
drop trigger if exists vi_view on public.views;
create trigger vi_view after insert on public.views for each row execute function public.trg_vi_view();

create or replace function public.trg_vi_like() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.type = 'like' then update public.viewer_item set liked = false, updated_at = now() where user_id = old.user_id and item_id = old.item_id; end if;
    return null;
  end if;
  if new.type = 'like' then
    insert into public.viewer_item (user_id, item_id, liked) values (new.user_id, new.item_id, true)
    on conflict (user_id, item_id) do update set liked = true, updated_at = now();
  end if;
  return null;
end $$;
drop trigger if exists vi_like on public.reactions;
create trigger vi_like after insert or delete on public.reactions for each row execute function public.trg_vi_like();

create or replace function public.vi_refresh_comments(p_item uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.viewer_item (user_id, item_id, comment_count, last_commented_at)
  select p_user, p_item, count(*), max(created_at) from public.comments where item_id = p_item and user_id = p_user and not hidden
  on conflict (user_id, item_id) do update set comment_count = excluded.comment_count, last_commented_at = excluded.last_commented_at, updated_at = now();
end $$;
revoke all on function public.vi_refresh_comments(uuid, uuid) from public, anon, authenticated;

create or replace function public.trg_vi_comment() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if tg_op <> 'INSERT' then perform public.vi_refresh_comments(old.item_id, old.user_id); end if;
  if tg_op <> 'DELETE' then perform public.vi_refresh_comments(new.item_id, new.user_id); end if;
  return null;
end $$;
drop trigger if exists vi_comment on public.comments;
create trigger vi_comment after insert or update or delete on public.comments for each row execute function public.trg_vi_comment();

-- 4b. Rebuild the copies from the source tables (all viewers, or one). Run it from the SQL editor if they ever look off.
create or replace function public.rebuild_viewer_item(p_user uuid default null) returns void
language plpgsql security definer set search_path = public
as $$
begin
  update public.viewer_item set liked = false, comment_count = 0, last_commented_at = null
    where p_user is null or user_id = p_user;
  insert into public.viewer_item (user_id, item_id, first_viewed_at)
    select user_id, item_id, created_at from public.views where p_user is null or user_id = p_user
  on conflict (user_id, item_id) do update set first_viewed_at = excluded.first_viewed_at;
  insert into public.viewer_item (user_id, item_id, liked)
    select user_id, item_id, true from public.reactions where type = 'like' and (p_user is null or user_id = p_user)
  on conflict (user_id, item_id) do update set liked = true;
  insert into public.viewer_item (user_id, item_id, comment_count, last_commented_at)
    select user_id, item_id, count(*), max(created_at) from public.comments
      where not hidden and (p_user is null or user_id = p_user) group by user_id, item_id
  on conflict (user_id, item_id) do update set comment_count = excluded.comment_count, last_commented_at = excluded.last_commented_at;
  update public.viewer_item set updated_at = now() where p_user is null or user_id = p_user;
end $$;
revoke all on function public.rebuild_viewer_item(uuid) from public, anon, authenticated;

select public.rebuild_viewer_item();     -- fills the copies from the views, likes and comments that already exist

-- 5. What a viewer's own page can call ---------------------------------------------------------------------------------
-- All of these look only at auth.uid() (the caller) and need a real account (not a guest).
create or replace function public.save_progress(
  p_item uuid, p_position real, p_duration real, p_listened real,
  p_play boolean, p_finished boolean, p_mode text, p_auto boolean default false
) returns void
language plpgsql security definer set search_path = public
as $$
declare
  uid uuid := auth.uid();
  d real := greatest(coalesce(p_duration, 0), 0);
  pos real := greatest(coalesce(p_position, 0), 0);
  gain real := least(greatest(coalesce(p_listened, 0), 0), 120);   -- one save never adds more than 2 minutes
  mode_ text := case when p_mode in ('listen', 'watch') then p_mode else null end;
begin
  if uid is null or not public.is_member() or public.is_blocked() or not public.item_published(p_item) then return; end if;
  if d > 0 then pos := least(pos, d); end if;
  insert into public.viewer_item (user_id, item_id, last_position, max_position, duration, listened_seconds, play_count,
                                  completions, last_finished, auto_started, mode, first_played_at, last_played_at)
  values (uid, p_item, pos, pos, nullif(d, 0), gain, case when coalesce(p_play, false) then 1 else 0 end,
          case when coalesce(p_finished, false) then 1 else 0 end, coalesce(p_finished, false),
          coalesce(p_play, false) and coalesce(p_auto, false), mode_, now(), now())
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
    updated_at       = now();
end $$;

create or replace function public.get_progress(p_item uuid)
returns table (last_position real, max_position real, duration real, last_finished boolean, mode text, play_count int)
language sql stable security definer set search_path = public
as $$
  select v.last_position, v.max_position, v.duration, v.last_finished, v.mode, v.play_count
  from public.viewer_item v where v.user_id = auth.uid() and v.item_id = p_item and public.is_member();
$$;

create or replace function public.record_outbound(p_item uuid) returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_member() or public.is_blocked() or not public.item_published(p_item) then return; end if;
  insert into public.viewer_item (user_id, item_id, outbound_clicks) values (auth.uid(), p_item, 1)
  on conflict (user_id, item_id) do update set outbound_clicks = public.viewer_item.outbound_clicks + 1, updated_at = now();
end $$;

-- The viewer's own watch history (what they played, newest first). Removing an entry only hides it from this list.
create or replace function public.my_history(p_limit int default 50)
returns table (item_id uuid, title text, public_thumb_key text, item_duration real, last_position real,
               max_position real, last_finished boolean, completions int, last_played_at timestamptz)
language sql stable security definer set search_path = public
as $$
  select v.item_id, i.title, i.public_thumb_key, i.duration::real, v.last_position, v.max_position,
         v.last_finished, v.completions, v.last_played_at
  from public.viewer_item v join public.items_public i on i.id = v.item_id
  where v.user_id = auth.uid() and public.is_member() and v.play_count > 0 and not v.hidden
  order by v.last_played_at desc nulls last
  limit least(greatest(coalesce(p_limit, 50), 1), 100);
$$;

create or replace function public.hide_history(p_item uuid) returns void
language sql security definer set search_path = public
as $$
  update public.viewer_item set hidden = true, updated_at = now()
  where user_id = auth.uid() and item_id = p_item and public.is_member();
$$;

-- The viewer's own likes and comments, newest first.
create or replace function public.my_reactions(p_limit int default 50)
returns table (item_id uuid, title text, public_thumb_key text, liked boolean, comments int, at timestamptz)
language sql stable security definer set search_path = public
as $$
  select x.item_id, x.title, x.public_thumb_key, x.liked, x.comments, x.at from (
    select v.item_id, i.title, i.public_thumb_key, v.liked, v.comment_count as comments,
           greatest(
             coalesce((select r.created_at from public.reactions r where r.item_id = v.item_id and r.user_id = v.user_id and r.type = 'like'), 'epoch'::timestamptz),
             coalesce(v.last_commented_at, 'epoch'::timestamptz)) as at
    from public.viewer_item v join public.items_public i on i.id = v.item_id
    where v.user_id = auth.uid() and public.is_member() and (v.liked or v.comment_count > 0)
  ) x order by x.at desc limit least(greatest(coalesce(p_limit, 50), 1), 100);
$$;

revoke all on function public.save_progress(uuid, real, real, real, boolean, boolean, text, boolean),
  public.get_progress(uuid), public.record_outbound(uuid), public.my_history(int), public.hide_history(uuid),
  public.my_reactions(int) from public, anon;
grant execute on function public.save_progress(uuid, real, real, real, boolean, boolean, text, boolean),
  public.get_progress(uuid), public.record_outbound(uuid), public.my_history(int), public.hide_history(uuid),
  public.my_reactions(int) to authenticated;

-- 6. The public view gets lyrics_available at the end (nothing existing changes) -------------------------------------
create or replace view public.items_public with (security_invoker = false) as
select i.id, i.kind, i.title, i.description, i.mime, i.duration,
       i.public_media_key, i.public_thumb_key, i.published_at, i.comments_enabled, i.reactions_enabled,
       coalesce(c.n_views, 0) as n_views, coalesce(c.n_love, 0) as n_love, coalesce(c.n_like, 0) as n_like,
       coalesce(c.n_reactions, 0) as n_reactions, coalesce(c.n_comments, 0) as n_comments,
       i.source_live_id, i.thumb_kind,
       i.allow_download, i.public_alt_key, i.alt_mime, i.scene, i.public_bg_key, i.show_lyrics,
       case when i.show_lyrics then i.lyrics end as lyrics,
       i.album_title, i.album_pos,
       i.youtube_id,
       i.lyrics_available
from public.published_items i
left join public.counters c on c.item_id = i.id
where i.status = 'published';

revoke all on public.items_public from anon, authenticated;
grant select on public.items_public to anon, authenticated;

-- 7. Guest merge and account deletion also handle viewer_item (the rest is exactly as before) -----------------------
create or replace function public.merge_users(p_guest uuid, p_account uuid) returns void
language plpgsql security definer set search_path = public
as $$
begin
  if p_guest is null or p_account is null or p_guest = p_account then raise exception 'bad ids'; end if;
  delete from public.reactions g using public.reactions a
    where g.user_id = p_guest and a.user_id = p_account and a.item_id = g.item_id and a.type = g.type;
  update public.reactions set user_id = p_account where user_id = p_guest;
  update public.comments set user_id = p_account where user_id = p_guest;
  delete from public.views g using public.views a
    where g.user_id = p_guest and a.user_id = p_account and a.item_id = g.item_id;
  update public.views set user_id = p_account where user_id = p_guest;
  insert into public.viewer_profiles (user_id, nickname)
    select p_account, nickname from public.viewer_profiles where user_id = p_guest
    on conflict (user_id) do update
      set nickname = case when public.viewer_profiles.nickname = '' then excluded.nickname
                          else public.viewer_profiles.nickname end;
  delete from public.viewer_profiles where user_id = p_guest;
  delete from public.viewer_item where user_id = p_guest;          -- guests cannot play, so there is nothing to keep
  perform public.rebuild_viewer_item(p_account);                  -- the account's copies now include what the guest did
end $$;

revoke all on function public.merge_users(uuid, uuid) from public;
grant execute on function public.merge_users(uuid, uuid) to service_role;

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
  delete from public.viewer_profiles where user_id = uid;
  delete from auth.users where id = uid;
end $$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
