-- Questline sync storage. Run once in the Supabase SQL Editor. Safe to run again.
-- Questline encrypts everything before it arrives; these rules keep each account to its own rows.

create table if not exists public.azu_blobs (
  user_id    uuid   not null default auth.uid() references auth.users (id) on delete cascade,
  profile_id text   not null check (profile_id ~ '^[0-9a-f]{32}$'),
  device_id  text   not null check (device_id ~ '^[0-9a-f]{32}$'),
  kind       text   not null check (kind in ('ops', 'snapshot', 'device', 'keyslot', 'invite')),
  seq        bigint not null check (seq >= 0),
  body       text   not null check (length(body) <= 5600000),
  created_at timestamptz not null default now(),
  primary key (user_id, profile_id, device_id, kind, seq)
);

create table if not exists public.azu_profiles (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  profile_id text not null check (profile_id ~ '^[0-9a-f]{32}$'),
  username   text not null check (length(username) between 1 and 64),
  primary key (user_id, profile_id)
);

alter table public.azu_blobs enable row level security;
alter table public.azu_profiles enable row level security;

-- Signed-out requests get nothing. Rows never change: read, add and delete only.
revoke all on public.azu_blobs, public.azu_profiles from anon, authenticated;
grant select, insert, delete on public.azu_blobs, public.azu_profiles to authenticated;

drop policy if exists azu_select on public.azu_blobs;
drop policy if exists azu_insert on public.azu_blobs;
drop policy if exists azu_delete on public.azu_blobs;
create policy azu_select on public.azu_blobs for select to authenticated
  using ((select auth.uid()) = user_id);
create policy azu_insert on public.azu_blobs for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy azu_delete on public.azu_blobs for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists azu_select on public.azu_profiles;
drop policy if exists azu_insert on public.azu_profiles;
drop policy if exists azu_delete on public.azu_profiles;
create policy azu_select on public.azu_profiles for select to authenticated
  using ((select auth.uid()) = user_id);
create policy azu_insert on public.azu_profiles for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy azu_delete on public.azu_profiles for delete to authenticated
  using ((select auth.uid()) = user_id);
