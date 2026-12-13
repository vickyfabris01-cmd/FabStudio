-- FabStudio: a deleted item stays deleted.
-- ACTION: run ONCE in Supabase > SQL Editor, after 020_fair_points_and_search_history.sql. Safe to run again.
--
-- A second device that still holds unsaved changes to a deleted item would otherwise save it back.
-- Every deleted item leaves its id here; saving that id again is refused.

create table if not exists public.deleted_items (
  id uuid primary key,
  deleted_at timestamptz not null default now()
);
alter table public.deleted_items enable row level security;
revoke all on public.deleted_items from anon, authenticated;
grant select on public.deleted_items to authenticated;
drop policy if exists "owner reads deleted" on public.deleted_items;
create policy "owner reads deleted" on public.deleted_items for select to authenticated using (public.is_owner());

create or replace function public.note_deleted_item() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.deleted_items (id) values (old.id) on conflict do nothing;
  return old;
end $$;
drop trigger if exists note_deleted_item on public.published_items;
create trigger note_deleted_item after delete on public.published_items
  for each row execute function public.note_deleted_item();

create or replace function public.refuse_deleted_item() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.deleted_items d where d.id = new.id) then
    raise exception 'item_deleted';
  end if;
  return new;
end $$;
drop trigger if exists refuse_deleted_item on public.published_items;
create trigger refuse_deleted_item before insert on public.published_items
  for each row execute function public.refuse_deleted_item();
