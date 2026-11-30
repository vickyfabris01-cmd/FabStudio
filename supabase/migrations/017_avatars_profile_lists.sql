-- FabStudio: profile avatar (Google photo by default, own photo optional) and the profile page's Likes / Comments lists.
-- ACTION: run ONCE in Supabase > SQL Editor, after 016. Safe to run again.

-- 1. The viewer's own photo. Stored as a small square JPEG data URL (the page shrinks it to 192 px first).
--    The Google photo is never stored here: it comes from the sign-in itself, so "Use Google photo" just clears this column.
alter table public.viewer_profiles add column if not exists custom_avatar text;
alter table public.viewer_profiles drop constraint if exists viewer_profiles_custom_avatar_check;
alter table public.viewer_profiles add constraint viewer_profiles_custom_avatar_check
  check (custom_avatar is null or (char_length(custom_avatar) <= 60000 and custom_avatar like 'data:image/jpeg;base64,%'));

create or replace function public.my_avatar() returns text
language sql stable security definer set search_path = public
as $$ select custom_avatar from public.viewer_profiles where user_id = auth.uid(); $$;

create or replace function public.set_my_avatar(p_data text) returns void
language plpgsql security definer set search_path = public
as $$
declare uid uuid := auth.uid();
begin
  if uid is null or not public.is_member() then raise exception 'not signed in'; end if;
  if p_data is null or p_data not like 'data:image/jpeg;base64,%' or char_length(p_data) > 60000 then raise exception 'bad photo'; end if;
  insert into public.viewer_profiles (user_id, nickname, custom_avatar) values (uid, '', p_data)
    on conflict (user_id) do update set custom_avatar = excluded.custom_avatar;
end $$;

create or replace function public.clear_my_avatar() returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  update public.viewer_profiles set custom_avatar = null where user_id = auth.uid();
end $$;

-- 2. The profile page's Likes list (newest first, with the time of the like) and Comments list (with the comment text).
create or replace function public.my_likes(p_limit int default 20)
returns table (item_id uuid, title text, public_thumb_key text, at timestamptz)
language sql stable security definer set search_path = public
as $$
  select r.item_id, i.title, i.public_thumb_key, r.created_at
  from public.reactions r join public.items_public i on i.id = r.item_id
  where r.user_id = auth.uid() and public.is_member() and r.type = 'like'
  order by r.created_at desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;

create or replace function public.my_comments(p_limit int default 20)
returns table (item_id uuid, title text, public_thumb_key text, body text, at timestamptz)
language sql stable security definer set search_path = public
as $$
  select c.item_id, i.title, i.public_thumb_key, c.body, c.created_at
  from public.comments c join public.items_public i on i.id = c.item_id
  where c.user_id = auth.uid() and public.is_member() and not c.hidden
  order by c.created_at desc
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;

revoke all on function public.my_avatar(), public.set_my_avatar(text), public.clear_my_avatar(),
  public.my_likes(int), public.my_comments(int) from public, anon;
grant execute on function public.my_avatar(), public.set_my_avatar(text), public.clear_my_avatar(),
  public.my_likes(int), public.my_comments(int) to authenticated;
