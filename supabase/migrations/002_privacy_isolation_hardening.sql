-- BLACK STREAM — Incremental Privacy, Public/Private Separation & RLS Hardening
-- Execute this idempotent migration on an already-initialized BLACK STREAM Supabase project.
-- It does NOT delete any accounts, profiles, media, or customizations.

-- 1. Lock down public.profiles SELECT strictly to the authenticated owner (protects email, role, notification_settings, legacy_user_id)
drop policy if exists "profiles_select_own_or_visible" on public.profiles;
drop policy if exists "profiles_select_own_only" on public.profiles;
create policy "profiles_select_own_only"
  on public.profiles for select
  using (auth.uid() = id);

-- 2. Create read-only public_profiles projection table (zero private columns)
create table if not exists public.public_profiles (
  id uuid primary key references public.profiles(id) on delete cascade,
  name text not null default 'Usuário',
  username text not null unique,
  bio text not null default '',
  avatar_url text,
  banner_url text default 'preset:gamer-red-black',
  presence_status text not null default 'online' check (presence_status in ('online', 'busy', 'invisible')),
  privacy jsonb not null default '{"profileVisibility":"everyone","friendsListVisibility":"friends","allowFriendRequests":"everyone","allowDirectMessages":"friends","showActivityStatus":true}'::jsonb,
  profile_customization jsonb not null default '{}'::jsonb,
  last_seen_at timestamptz not null default now()
);

create index if not exists idx_public_profiles_username on public.public_profiles (lower(username));

alter table public.public_profiles enable row level security;

drop policy if exists "public_profiles_select_authenticated" on public.public_profiles;
create policy "public_profiles_select_authenticated"
  on public.public_profiles for select
  using (
    auth.uid() = id
    or (
      auth.role() = 'authenticated'
      and (
        (privacy->>'profileVisibility') = 'everyone'
        or (
          (privacy->>'profileVisibility') = 'friends'
          and public.are_friends(auth.uid(), id)
        )
        or exists (
          select 1 from public.friend_requests fr
          where (fr.from_user_id = auth.uid() and fr.to_user_id = id)
             or (fr.from_user_id = id and fr.to_user_id = auth.uid())
        )
      )
    )
  );

-- 3. Automatic sync triggers from private tables to public_profiles
create or replace function public.sync_public_profile_from_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.public_profiles (
    id, name, username, bio, avatar_url, banner_url, presence_status, privacy, last_seen_at
  )
  values (
    new.id, new.name, new.username, new.bio, new.avatar_url, new.banner_url, new.presence_status, new.privacy, new.last_seen_at
  )
  on conflict (id) do update
  set
    name = excluded.name,
    username = excluded.username,
    bio = excluded.bio,
    avatar_url = excluded.avatar_url,
    banner_url = excluded.banner_url,
    presence_status = excluded.presence_status,
    privacy = excluded.privacy,
    last_seen_at = excluded.last_seen_at;
  return new;
end;
$$;

drop trigger if exists trg_profiles_sync_public on public.profiles;
create trigger trg_profiles_sync_public
after insert or update on public.profiles
for each row execute function public.sync_public_profile_from_profile();

create or replace function public.sync_public_profile_from_customization()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.public_profiles
  set profile_customization = coalesce(new.profile_customization, '{}'::jsonb)
  where id = new.user_id;
  return new;
end;
$$;

drop trigger if exists trg_customizations_sync_public on public.user_customizations;
create trigger trg_customizations_sync_public
after insert or update of profile_customization on public.user_customizations
for each row execute function public.sync_public_profile_from_customization();

-- 4. Security-definer helpers so cross-user policies never require exposing public.profiles
create or replace function public.can_receive_friend_request(target_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles target
    where target.id = target_uid
      and coalesce(target.privacy->>'allowFriendRequests', 'everyone') <> 'nobody'
  );
$$;

create or replace function public.can_receive_direct_message(sender_uid uuid, target_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles recipient
    where recipient.id = target_uid
      and (
        (recipient.privacy->>'allowDirectMessages') = 'everyone'
        or (
          coalesce(recipient.privacy->>'allowDirectMessages', 'friends') = 'friends'
          and public.are_friends(sender_uid, target_uid)
        )
      )
  );
$$;

create or replace function public.can_view_user_banner(folder_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  target_uid uuid;
  vis text;
begin
  if folder_name is null or folder_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  target_uid := folder_name::uuid;
  if target_uid = auth.uid() then
    return true;
  end if;
  select coalesce(p.privacy->>'profileVisibility', 'everyone')
  into vis
  from public.profiles p
  where p.id = target_uid;

  if not found then
    return false;
  end if;

  if vis = 'everyone' then
    return true;
  end if;

  if vis = 'friends' and public.are_friends(auth.uid(), target_uid) then
    return true;
  end if;

  return false;
end;
$$;

drop policy if exists "friend_requests_insert_sender" on public.friend_requests;
create policy "friend_requests_insert_sender"
  on public.friend_requests for insert
  with check (
    auth.uid() = from_user_id
    and from_user_id <> to_user_id
    and public.can_receive_friend_request(to_user_id)
  );

drop policy if exists "direct_messages_insert_sender" on public.direct_messages;
create policy "direct_messages_insert_sender"
  on public.direct_messages for insert
  with check (
    auth.uid() = from_user_id
    and from_user_id <> to_user_id
    and public.can_receive_direct_message(from_user_id, to_user_id)
  );

-- 5. Privacy-filtered public lookup RPC (never exposes private fields)
create or replace function public.get_public_profiles_by_ids(target_ids uuid[])
returns table (
  id uuid,
  name text,
  username text,
  bio text,
  avatar_url text,
  banner_url text,
  presence_status text,
  privacy jsonb,
  profile_customization jsonb,
  last_seen_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    p.id,
    p.name,
    p.username,
    case
      when p.id = auth.uid()
        or (p.privacy->>'profileVisibility') = 'everyone'
        or ((p.privacy->>'profileVisibility') = 'friends' and public.are_friends(auth.uid(), p.id))
      then p.bio
      else ''
    end as bio,
    p.avatar_url,
    case
      when p.id = auth.uid()
        or (p.privacy->>'profileVisibility') = 'everyone'
        or ((p.privacy->>'profileVisibility') = 'friends' and public.are_friends(auth.uid(), p.id))
      then p.banner_url
      else null
    end as banner_url,
    case
      when coalesce((p.privacy->>'showActivityStatus')::boolean, true)
      then p.presence_status
      else 'invisible'
    end as presence_status,
    p.privacy,
    case
      when p.id = auth.uid()
        or (p.privacy->>'profileVisibility') = 'everyone'
        or ((p.privacy->>'profileVisibility') = 'friends' and public.are_friends(auth.uid(), p.id))
      then coalesce(c.profile_customization, '{}'::jsonb)
      else '{}'::jsonb
    end as profile_customization,
    p.last_seen_at
  from public.profiles p
  left join public.user_customizations c on c.user_id = p.id
  where auth.uid() is not null
    and p.id = any(target_ids)
    and (
      p.id = auth.uid()
      or (p.privacy->>'profileVisibility') = 'everyone'
      or public.are_friends(auth.uid(), p.id)
      or exists (
        select 1 from public.friend_requests fr
        where (fr.from_user_id = auth.uid() and fr.to_user_id = p.id)
           or (fr.from_user_id = p.id and fr.to_user_id = auth.uid())
      )
    );
$$;

-- 6. Tighten storage banner SELECT to respect profile visibility
drop policy if exists "bs_media_select_owner_or_profile" on storage.objects;
create policy "bs_media_select_owner_or_profile"
  on storage.objects for select
  using (
    bucket_id = 'blackstream-media'
    and auth.role() = 'authenticated'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or (storage.foldername(name))[2] = 'avatar'
      or (
        (storage.foldername(name))[2] = 'banner'
        and public.can_view_user_banner((storage.foldername(name))[1])
      )
    )
  );

-- 7. Non-destructive backfill of existing accounts into public_profiles
insert into public.public_profiles (
  id, name, username, bio, avatar_url, banner_url, presence_status, privacy, profile_customization, last_seen_at
)
select
  p.id,
  p.name,
  p.username,
  p.bio,
  p.avatar_url,
  p.banner_url,
  p.presence_status,
  p.privacy,
  coalesce(c.profile_customization, '{}'::jsonb),
  p.last_seen_at
from public.profiles p
left join public.user_customizations c on c.user_id = p.id
on conflict (id) do update
set
  name = excluded.name,
  username = excluded.username,
  bio = excluded.bio,
  avatar_url = excluded.avatar_url,
  banner_url = excluded.banner_url,
  presence_status = excluded.presence_status,
  privacy = excluded.privacy,
  profile_customization = excluded.profile_customization,
  last_seen_at = excluded.last_seen_at;
