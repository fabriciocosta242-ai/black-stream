-- BLACK STREAM — Official Supabase Schema, RLS Policies & Storage Bucket
-- Revision: hardened-v2 (default-deny role guard, validated privacy JSON, private-schema RLS helpers, minimal public privacy projection)
-- Execute this migration in the Supabase SQL Editor for project "BLACK STREAM".
-- Safe & idempotent: uses IF NOT EXISTS / OR REPLACE / ON CONFLICT DO NOTHING so existing data is preserved.

create extension if not exists pgcrypto;

-- Dedicated internal schema (NOT exposed by PostgREST /rest/v1/rpc/*) for RLS & Storage helper functions
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

-- Pure, cast-safe JSON privacy helpers (SECURITY INVOKER, never throw on malformed/invalid JSON values)
create or replace function private.safe_profile_visibility(raw jsonb)
returns text
language sql
immutable
set search_path = public, private
as $$
  select case
    when raw is null or jsonb_typeof(raw) <> 'object' then 'nobody'
    when not (raw ? 'profileVisibility') then 'everyone'
    when jsonb_typeof(raw->'profileVisibility') = 'string'
      and (raw->>'profileVisibility') in ('everyone', 'friends')
      then raw->>'profileVisibility'
    when jsonb_typeof(raw->'profileVisibility') = 'string'
      and (raw->>'profileVisibility') in ('nobody', 'private')
      then 'nobody'
    else 'nobody'
  end;
$$;

create or replace function private.safe_allow_friend_requests(raw jsonb)
returns text
language sql
immutable
set search_path = public, private
as $$
  select case
    when raw is null or jsonb_typeof(raw) <> 'object' then 'nobody'
    when not (raw ? 'allowFriendRequests') then 'everyone'
    when jsonb_typeof(raw->'allowFriendRequests') = 'string'
      and (raw->>'allowFriendRequests') in ('everyone', 'nobody')
      then raw->>'allowFriendRequests'
    else 'nobody'
  end;
$$;

create or replace function private.safe_allow_direct_messages(raw jsonb)
returns text
language sql
immutable
set search_path = public, private
as $$
  select case
    when raw is null or jsonb_typeof(raw) <> 'object' then 'nobody'
    when not (raw ? 'allowDirectMessages') then 'friends'
    when jsonb_typeof(raw->'allowDirectMessages') = 'string'
      and (raw->>'allowDirectMessages') in ('everyone', 'friends', 'nobody')
      then raw->>'allowDirectMessages'
    else 'nobody'
  end;
$$;

create or replace function private.safe_show_activity_status(raw jsonb)
returns boolean
language sql
immutable
set search_path = public, private
as $$
  select case
    when raw is null or jsonb_typeof(raw) <> 'object' then false
    when not (raw ? 'showActivityStatus') then true
    when jsonb_typeof(raw->'showActivityStatus') = 'boolean'
      then (raw->>'showActivityStatus')::boolean
    else false
  end;
$$;

-- Minimal UI privacy projection for peer profiles (omits friendsListVisibility, allowFriendRequests & showActivityStatus)
create or replace function private.public_privacy_projection(raw jsonb)
returns jsonb
language sql
immutable
set search_path = public, private
as $$
  select jsonb_build_object(
    'profileVisibility', private.safe_profile_visibility(raw),
    'allowDirectMessages', private.safe_allow_direct_messages(raw)
  );
$$;

-- 1. User Profiles (linked 1:1 with auth.users, zero artificial account limits)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  legacy_user_id text unique,
  name text not null default 'Usuário',
  username text not null unique,
  email text not null,
  bio text not null default '',
  avatar_url text,
  banner_url text default 'preset:gamer-red-black',
  role text not null default 'user' check (role in ('user', 'admin')),
  presence_status text not null default 'online' check (presence_status in ('online', 'busy', 'invisible')),
  privacy jsonb not null default '{"profileVisibility":"everyone","friendsListVisibility":"friends","allowFriendRequests":"everyone","allowDirectMessages":"friends","showActivityStatus":true}'::jsonb,
  notification_settings jsonb not null default '{"enableMessages":true,"mutedPeerIds":[],"muteAllUntil":null}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create index if not exists idx_profiles_username on public.profiles (lower(username));
create index if not exists idx_profiles_email on public.profiles (lower(email));

-- Prevent client-side privilege escalation on profiles.role (both INSERT and UPDATE)
-- Default-deny: ONLY trusted service_role JWT or direct privileged DB admin (postgres/supabase_admin without client JWT)
-- can assign or change profiles.role. All authenticated, anon, or unrecognized contexts are locked to 'user' / old.role.
create or replace function public.prevent_profile_role_escalation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  jwt_role text;
  is_privileged_admin boolean;
begin
  jwt_role := coalesce(
    nullif(auth.jwt()->>'role', ''),
    nullif(auth.role(), ''),
    nullif(current_setting('request.jwt.claim.role', true), ''),
    ''
  );

  is_privileged_admin :=
    jwt_role = 'service_role'
    or (
      jwt_role = ''
      and auth.uid() is null
      and session_user in ('postgres', 'supabase_admin')
    );

  if not is_privileged_admin then
    if tg_op = 'INSERT' then
      new.role := 'user';
    elsif new.role is distinct from old.role then
      new.role := old.role;
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_prevent_role_escalation on public.profiles;
create trigger trg_profiles_prevent_role_escalation
before insert or update on public.profiles
for each row execute function public.prevent_profile_role_escalation();

-- Non-destructive fail-closed repair of any pre-existing malformed privacy rows
-- Preserves all valid known keys AND any additional JSON keys; only invalid values are repaired fail-closed ('nobody' / false)
do $$
begin
  update public.profiles
  set privacy = case
    when privacy is null or jsonb_typeof(privacy) <> 'object' then
      jsonb_build_object(
        'profileVisibility', 'nobody',
        'friendsListVisibility', 'nobody',
        'allowFriendRequests', 'nobody',
        'allowDirectMessages', 'nobody',
        'showActivityStatus', false
      )
    else
      privacy
      || case
           when privacy ? 'profileVisibility'
             and (
               jsonb_typeof(privacy->'profileVisibility') <> 'string'
               or (privacy->>'profileVisibility') not in ('everyone', 'friends', 'nobody', 'private')
             )
           then jsonb_build_object('profileVisibility', 'nobody')
           else '{}'::jsonb
         end
      || case
           when privacy ? 'friendsListVisibility'
             and (
               jsonb_typeof(privacy->'friendsListVisibility') <> 'string'
               or (privacy->>'friendsListVisibility') not in ('everyone', 'friends', 'nobody', 'private')
             )
           then jsonb_build_object('friendsListVisibility', 'nobody')
           else '{}'::jsonb
         end
      || case
           when privacy ? 'allowFriendRequests'
             and (
               jsonb_typeof(privacy->'allowFriendRequests') <> 'string'
               or (privacy->>'allowFriendRequests') not in ('everyone', 'nobody')
             )
           then jsonb_build_object('allowFriendRequests', 'nobody')
           else '{}'::jsonb
         end
      || case
           when privacy ? 'allowDirectMessages'
             and (
               jsonb_typeof(privacy->'allowDirectMessages') <> 'string'
               or (privacy->>'allowDirectMessages') not in ('everyone', 'friends', 'nobody')
             )
           then jsonb_build_object('allowDirectMessages', 'nobody')
           else '{}'::jsonb
         end
      || case
           when privacy ? 'showActivityStatus'
             and jsonb_typeof(privacy->'showActivityStatus') <> 'boolean'
           then jsonb_build_object('showActivityStatus', false)
           else '{}'::jsonb
         end
  end
  where
    privacy is null
    or jsonb_typeof(privacy) <> 'object'
    or (
      privacy ? 'profileVisibility'
      and (
        jsonb_typeof(privacy->'profileVisibility') <> 'string'
        or (privacy->>'profileVisibility') not in ('everyone', 'friends', 'nobody', 'private')
      )
    )
    or (
      privacy ? 'friendsListVisibility'
      and (
        jsonb_typeof(privacy->'friendsListVisibility') <> 'string'
        or (privacy->>'friendsListVisibility') not in ('everyone', 'friends', 'nobody', 'private')
      )
    )
    or (
      privacy ? 'allowFriendRequests'
      and (
        jsonb_typeof(privacy->'allowFriendRequests') <> 'string'
        or (privacy->>'allowFriendRequests') not in ('everyone', 'nobody')
      )
    )
    or (
      privacy ? 'allowDirectMessages'
      and (
        jsonb_typeof(privacy->'allowDirectMessages') <> 'string'
        or (privacy->>'allowDirectMessages') not in ('everyone', 'friends', 'nobody')
      )
    )
    or (
      privacy ? 'showActivityStatus'
      and jsonb_typeof(privacy->'showActivityStatus') <> 'boolean'
    );
end;
$$;

-- Table-level validation for profiles.privacy known keys and JSON types
-- Preserves unknown/future JSON keys (never exposed to peers because public_privacy_projection uses an explicit 2-key allowlist)
alter table public.profiles drop constraint if exists profiles_privacy_valid_check;
alter table public.profiles
  add constraint profiles_privacy_valid_check check (
    jsonb_typeof(privacy) = 'object'
    and (
      not (privacy ? 'profileVisibility')
      or (
        jsonb_typeof(privacy->'profileVisibility') = 'string'
        and (privacy->>'profileVisibility') in ('everyone', 'friends', 'nobody', 'private')
      )
    )
    and (
      not (privacy ? 'friendsListVisibility')
      or (
        jsonb_typeof(privacy->'friendsListVisibility') = 'string'
        and (privacy->>'friendsListVisibility') in ('everyone', 'friends', 'nobody', 'private')
      )
    )
    and (
      not (privacy ? 'allowFriendRequests')
      or (
        jsonb_typeof(privacy->'allowFriendRequests') = 'string'
        and (privacy->>'allowFriendRequests') in ('everyone', 'nobody')
      )
    )
    and (
      not (privacy ? 'allowDirectMessages')
      or (
        jsonb_typeof(privacy->'allowDirectMessages') = 'string'
        and (privacy->>'allowDirectMessages') in ('everyone', 'friends', 'nobody')
      )
    )
    and (
      not (privacy ? 'showActivityStatus')
      or jsonb_typeof(privacy->'showActivityStatus') = 'boolean'
    )
  );

-- 2. Individual User Customizations (bound exclusively to authenticated user_id)
create table if not exists public.user_customizations (
  user_id uuid primary key references auth.users(id) on delete cascade,
  schema_version integer not null default 2,
  preferences jsonb not null default '{}'::jsonb,
  profile_customization jsonb not null default '{}'::jsonb,
  chat_customization jsonb not null default '{}'::jsonb,
  player_settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create or replace function public.touch_customizations_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_user_customizations_updated_at on public.user_customizations;
create trigger trg_user_customizations_updated_at
before update on public.user_customizations
for each row execute function public.touch_customizations_updated_at();

-- 3. Social Graph: Friend Requests & Friendships
create table if not exists public.friend_requests (
  id uuid primary key default gen_random_uuid(),
  from_user_id uuid not null references public.profiles(id) on delete cascade,
  to_user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (from_user_id, to_user_id),
  check (from_user_id <> to_user_id)
);

create index if not exists idx_friend_requests_to on public.friend_requests (to_user_id, created_at desc);
create index if not exists idx_friend_requests_from on public.friend_requests (from_user_id, created_at desc);

create table if not exists public.friendships (
  user_a uuid not null references public.profiles(id) on delete cascade,
  user_b uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);

create index if not exists idx_friendships_a on public.friendships (user_a);
create index if not exists idx_friendships_b on public.friendships (user_b);

-- 4. Private Direct Messages
create table if not exists public.direct_messages (
  id uuid primary key default gen_random_uuid(),
  from_user_id uuid not null references public.profiles(id) on delete cascade,
  to_user_id uuid not null references public.profiles(id) on delete cascade,
  text text not null check (char_length(text) between 1 and 1000),
  created_at timestamptz not null default now(),
  check (from_user_id <> to_user_id)
);

create index if not exists idx_direct_messages_pair on public.direct_messages (from_user_id, to_user_id, created_at desc);
create index if not exists idx_direct_messages_to on public.direct_messages (to_user_id, created_at desc);

-- 5. Per-User Notifications
create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null,
  title text not null,
  description text not null,
  read boolean not null default false,
  dedup_key text,
  action_type text,
  action_target_id text,
  created_at timestamptz not null default now()
);

create index if not exists idx_user_notifications_user on public.user_notifications (user_id, created_at desc);

-- 6. Official Announcements
create table if not exists public.official_announcements (
  id text primary key,
  version text not null,
  title text not null,
  summary text not null default '',
  features jsonb not null default '[]'::jsonb,
  improvements jsonb not null default '[]'::jsonb,
  fixes jsonb not null default '[]'::jsonb,
  status text not null default 'draft' check (status in ('draft', 'published')),
  created_by_user_id text not null,
  created_by_name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz
);

create index if not exists idx_official_announcements_published on public.official_announcements (status, published_at desc);

-- Internal RLS helper (in non-exposed schema "private"): check friendship strictly scoped to caller auth.uid()
create or replace function private.are_friends(uid_a uuid, uid_b uuid)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select auth.uid() is not null
    and uid_a is not null
    and uid_b is not null
    and uid_a <> uid_b
    and (auth.uid() = uid_a or auth.uid() = uid_b)
    and exists (
      select 1 from public.friendships f
      where (f.user_a = least(uid_a, uid_b) and f.user_b = greatest(uid_a, uid_b))
    );
$$;

-- Helper: Non-destructive user bootstrap on signup (supports email+password and future Google OAuth without overwriting existing rows)
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  raw_name text;
  raw_avatar text;
  base_username text;
  final_username text;
  suffix int := 0;
begin
  raw_name := coalesce(
    nullif(trim(new.raw_user_meta_data->>'name'), ''),
    nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
    split_part(coalesce(new.email, 'usuario@blackstream'), '@', 1),
    'Usuário'
  );
  raw_avatar := nullif(
    trim(coalesce(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture', '')),
    ''
  );
  if raw_avatar is not null and raw_avatar !~* '^https://' then
    raw_avatar := null;
  end if;

  base_username := regexp_replace(
    lower(coalesce(nullif(trim(new.raw_user_meta_data->>'username'), ''), split_part(coalesce(new.email, 'streamer'), '@', 1))),
    '[^a-z0-9_.]',
    '_',
    'g'
  );
  if char_length(base_username) < 3 then
    base_username := 'streamer_' || substr(replace(new.id::text, '-', ''), 1, 6);
  end if;
  base_username := left(base_username, 20);
  final_username := base_username;

  while exists (select 1 from public.profiles p where p.username = final_username) loop
    suffix := suffix + 1;
    final_username := left(base_username, 18) || '_' || suffix::text;
  end loop;

  insert into public.profiles (id, name, username, email, avatar_url)
  values (new.id, left(raw_name, 40), final_username, coalesce(new.email, ''), raw_avatar)
  on conflict (id) do nothing;

  insert into public.user_customizations (user_id, schema_version)
  values (new.id, 2)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

-- ============================================================================
-- MANDATORY ROW LEVEL SECURITY (RLS) ON ALL TABLES
-- ============================================================================

alter table public.profiles enable row level security;
alter table public.user_customizations enable row level security;
alter table public.friend_requests enable row level security;
alter table public.friendships enable row level security;
alter table public.direct_messages enable row level security;
alter table public.user_notifications enable row level security;
alter table public.official_announcements enable row level security;

-- PROFILES: strict private owner-only access (contains private email, role, notification_settings, legacy_user_id)
drop policy if exists "profiles_select_own_or_visible" on public.profiles;
drop policy if exists "profiles_select_own_only" on public.profiles;
create policy "profiles_select_own_only"
  on public.profiles for select
  using (auth.uid() = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

drop policy if exists "profiles_delete_own" on public.profiles;
create policy "profiles_delete_own"
  on public.profiles for delete
  using (auth.uid() = id);

-- 1b. Strictly Public Profile Projection (zero private columns; minimal UI privacy projection; masked hidden activity)
create table if not exists public.public_profiles (
  id uuid primary key references public.profiles(id) on delete cascade,
  name text not null default 'Usuário',
  username text not null unique,
  bio text not null default '',
  avatar_url text,
  banner_url text default 'preset:gamer-red-black',
  presence_status text not null default 'online' check (presence_status in ('online', 'busy', 'invisible')),
  privacy jsonb not null default '{"profileVisibility":"everyone","allowDirectMessages":"friends"}'::jsonb,
  profile_customization jsonb not null default '{}'::jsonb,
  last_seen_at timestamptz default now()
);

-- Allow NULL last_seen_at on pre-existing installations when showActivityStatus = false
alter table public.public_profiles alter column last_seen_at drop not null;

create index if not exists idx_public_profiles_username on public.public_profiles (lower(username));

alter table public.public_profiles enable row level security;

-- Read-only projection for authenticated clients (zero anon access, zero direct client writes)
revoke all on table public.public_profiles from public, anon, authenticated;
grant select on table public.public_profiles to authenticated;

drop policy if exists "public_profiles_select_authenticated" on public.public_profiles;
create policy "public_profiles_select_authenticated"
  on public.public_profiles for select
  using (
    auth.uid() = id
    or (
      auth.role() = 'authenticated'
      and (
        private.safe_profile_visibility(privacy) = 'everyone'
        or (
          private.safe_profile_visibility(privacy) = 'friends'
          and private.are_friends(auth.uid(), id)
        )
      )
    )
  );

create or replace function public.sync_public_profile_from_profile()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  show_activity boolean;
  projected_privacy jsonb;
begin
  show_activity := private.safe_show_activity_status(new.privacy);
  projected_privacy := private.public_privacy_projection(new.privacy);

  insert into public.public_profiles (
    id, name, username, bio, avatar_url, banner_url, presence_status, privacy, last_seen_at
  )
  values (
    new.id,
    new.name,
    new.username,
    new.bio,
    new.avatar_url,
    new.banner_url,
    case when show_activity then new.presence_status else 'invisible' end,
    projected_privacy,
    case when show_activity then new.last_seen_at else null end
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

-- Internal RLS & Storage policy helpers (stored in non-exposed "private" schema: NEVER callable via PostgREST /rest/v1/rpc/*)
create or replace function private.can_receive_friend_request(target_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select auth.uid() is not null
    and target_uid is not null
    and target_uid <> auth.uid()
    and not private.are_friends(auth.uid(), target_uid)
    and exists (
      select 1 from public.profiles target
      where target.id = target_uid
        and private.safe_profile_visibility(target.privacy) in ('everyone', 'friends')
        and private.safe_allow_friend_requests(target.privacy) = 'everyone'
    );
$$;

create or replace function private.can_receive_direct_message(sender_uid uuid, target_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select auth.uid() is not null
    and sender_uid = auth.uid()
    and target_uid is not null
    and sender_uid <> target_uid
    and exists (
      select 1 from public.profiles recipient
      where recipient.id = target_uid
        and (
          private.safe_allow_direct_messages(recipient.privacy) = 'everyone'
          or (
            private.safe_allow_direct_messages(recipient.privacy) = 'friends'
            and private.are_friends(sender_uid, target_uid)
          )
        )
    );
$$;

create or replace function private.can_view_user_banner(folder_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  target_uid uuid;
  vis text;
begin
  if auth.uid() is null then
    return false;
  end if;
  if folder_name is null or folder_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  target_uid := folder_name::uuid;
  if target_uid = auth.uid() then
    return true;
  end if;

  select private.safe_profile_visibility(p.privacy)
  into vis
  from public.profiles p
  where p.id = target_uid;

  if not found then
    return false;
  end if;

  if vis = 'everyone' then
    return true;
  end if;

  if vis = 'friends' and private.are_friends(auth.uid(), target_uid) then
    return true;
  end if;

  return false;
end;
$$;

-- USER_CUSTOMIZATIONS: 100% isolated per authenticated user_id
drop policy if exists "customizations_select_own" on public.user_customizations;
create policy "customizations_select_own"
  on public.user_customizations for select
  using (auth.uid() = user_id);

drop policy if exists "customizations_insert_own" on public.user_customizations;
create policy "customizations_insert_own"
  on public.user_customizations for insert
  with check (auth.uid() = user_id);

drop policy if exists "customizations_update_own" on public.user_customizations;
create policy "customizations_update_own"
  on public.user_customizations for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "customizations_delete_own" on public.user_customizations;
create policy "customizations_delete_own"
  on public.user_customizations for delete
  using (auth.uid() = user_id);

-- FRIEND_REQUESTS
drop policy if exists "friend_requests_select_participant" on public.friend_requests;
create policy "friend_requests_select_participant"
  on public.friend_requests for select
  using (auth.uid() = from_user_id or auth.uid() = to_user_id);

drop policy if exists "friend_requests_insert_sender" on public.friend_requests;
create policy "friend_requests_insert_sender"
  on public.friend_requests for insert
  with check (
    auth.uid() = from_user_id
    and from_user_id <> to_user_id
    and private.can_receive_friend_request(to_user_id)
  );

drop policy if exists "friend_requests_delete_participant" on public.friend_requests;
create policy "friend_requests_delete_participant"
  on public.friend_requests for delete
  using (auth.uid() = from_user_id or auth.uid() = to_user_id);

-- FRIENDSHIPS
drop policy if exists "friendships_select_participant" on public.friendships;
create policy "friendships_select_participant"
  on public.friendships for select
  using (auth.uid() = user_a or auth.uid() = user_b);

drop policy if exists "friendships_delete_participant" on public.friendships;
create policy "friendships_delete_participant"
  on public.friendships for delete
  using (auth.uid() = user_a or auth.uid() = user_b);

-- Atomic RPC for accepting friend requests safely under RLS
create or replace function public.accept_friend_request(req_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  req public.friend_requests%rowtype;
  ua uuid;
  ub uuid;
  accepter_name text;
  accepter_username text;
begin
  if auth.uid() is null then
    raise exception 'Sessão não autenticada.';
  end if;

  select * into req from public.friend_requests where id = req_id;
  if not found then
    raise exception 'Solicitação não encontrada.';
  end if;

  if req.to_user_id <> auth.uid() then
    raise exception 'Apenas o destinatário pode aceitar esta solicitação.';
  end if;

  ua := least(req.from_user_id, req.to_user_id);
  ub := greatest(req.from_user_id, req.to_user_id);

  insert into public.friendships (user_a, user_b)
  values (ua, ub)
  on conflict do nothing;

  delete from public.friend_requests where id = req_id;

  select name, username into accepter_name, accepter_username
  from public.profiles where id = req.to_user_id;

  insert into public.user_notifications (
    user_id, type, title, description, read, dedup_key, action_type, action_target_id
  )
  values (
    req.from_user_id,
    'friend_accepted',
    'Pedido de amizade aceito',
    coalesce(accepter_name, 'Um usuário') || ' (@' || coalesce(accepter_username, 'blackstream') || ') agora faz parte da sua lista de amigos.',
    false,
    'friend_accepted:' || req.to_user_id::text,
    'chat',
    req.to_user_id::text
  );
end;
$$;

-- Trigger: notify recipient when a friend request is sent
create or replace function public.notify_on_friend_request()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  sender_name text;
  sender_username text;
begin
  select name, username into sender_name, sender_username
  from public.profiles where id = new.from_user_id;

  insert into public.user_notifications (
    user_id, type, title, description, read, dedup_key, action_type, action_target_id
  )
  values (
    new.to_user_id,
    'friend_request',
    'Nova solicitação de amizade',
    coalesce(sender_name, 'Alguém') || ' (@' || coalesce(sender_username, 'blackstream') || ') enviou um pedido de amizade.',
    false,
    'friend_req:' || new.id::text,
    'friends',
    new.from_user_id::text
  );
  return new;
end;
$$;

drop trigger if exists trg_notify_friend_request on public.friend_requests;
create trigger trg_notify_friend_request
after insert on public.friend_requests
for each row execute function public.notify_on_friend_request();

-- DIRECT_MESSAGES
drop policy if exists "direct_messages_select_participant" on public.direct_messages;
create policy "direct_messages_select_participant"
  on public.direct_messages for select
  using (auth.uid() = from_user_id or auth.uid() = to_user_id);

drop policy if exists "direct_messages_insert_sender" on public.direct_messages;
create policy "direct_messages_insert_sender"
  on public.direct_messages for insert
  with check (
    auth.uid() = from_user_id
    and from_user_id <> to_user_id
    and private.can_receive_direct_message(from_user_id, to_user_id)
  );

-- Trigger: notify recipient on new direct message (cast-safe on notification_settings)
create or replace function public.notify_on_direct_message()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  sender_name text;
  notif_cfg jsonb;
  enable_msgs boolean;
  mute_until bigint;
  now_ms bigint;
  is_peer_muted boolean := false;
  preview text;
begin
  select notification_settings into notif_cfg
  from public.profiles where id = new.to_user_id;

  enable_msgs := case
    when jsonb_typeof(notif_cfg) = 'object' and jsonb_typeof(notif_cfg->'enableMessages') = 'boolean'
    then (notif_cfg->>'enableMessages')::boolean
    else true
  end;
  if not enable_msgs then
    return new;
  end if;

  if jsonb_typeof(notif_cfg) = 'object' and coalesce(notif_cfg->>'muteAllUntil', '') ~ '^[0-9]+$' then
    mute_until := (notif_cfg->>'muteAllUntil')::bigint;
    now_ms := (extract(epoch from now()) * 1000)::bigint;
    if mute_until > now_ms then
      return new;
    end if;
  end if;

  if jsonb_typeof(notif_cfg) = 'object' and jsonb_typeof(notif_cfg->'mutedPeerIds') = 'array' then
    select exists (
      select 1
      from jsonb_array_elements_text(notif_cfg->'mutedPeerIds') as pid
      where pid = new.from_user_id::text
    ) into is_peer_muted;
  end if;

  if is_peer_muted then
    return new;
  end if;

  select name into sender_name from public.profiles where id = new.from_user_id;
  preview := left(new.text, 90);
  if char_length(new.text) > 90 then
    preview := preview || '…';
  end if;

  insert into public.user_notifications (
    user_id, type, title, description, read, dedup_key, action_type, action_target_id
  )
  values (
    new.to_user_id,
    'message',
    'Nova mensagem de ' || coalesce(sender_name, 'Amigo'),
    preview,
    false,
    'dm:' || new.id::text,
    'chat',
    new.from_user_id::text
  );

  return new;
end;
$$;

drop trigger if exists trg_notify_direct_message on public.direct_messages;
create trigger trg_notify_direct_message
after insert on public.direct_messages
for each row execute function public.notify_on_direct_message();

-- USER_NOTIFICATIONS
drop policy if exists "notifications_select_own" on public.user_notifications;
create policy "notifications_select_own"
  on public.user_notifications for select
  using (auth.uid() = user_id);

drop policy if exists "notifications_insert_own" on public.user_notifications;
create policy "notifications_insert_own"
  on public.user_notifications for insert
  with check (auth.uid() = user_id);

drop policy if exists "notifications_update_own" on public.user_notifications;
create policy "notifications_update_own"
  on public.user_notifications for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "notifications_delete_own" on public.user_notifications;
create policy "notifications_delete_own"
  on public.user_notifications for delete
  using (auth.uid() = user_id);

-- OFFICIAL_ANNOUNCEMENTS
drop policy if exists "announcements_select_published_or_admin" on public.official_announcements;
create policy "announcements_select_published_or_admin"
  on public.official_announcements for select
  using (
    status = 'published'
    or exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

drop policy if exists "announcements_admin_write" on public.official_announcements;
create policy "announcements_admin_write"
  on public.official_announcements for all
  using (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  )
  with check (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- Safe directory & peer lookup RPCs
-- Never leak email, role, notification_settings, private profiles, or unnecessary privacy keys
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
set search_path = public, private
as $$
  select
    p.id,
    p.name,
    p.username,
    case
      when p.id = auth.uid()
        or private.safe_profile_visibility(p.privacy) = 'everyone'
        or (
          private.safe_profile_visibility(p.privacy) = 'friends'
          and private.are_friends(auth.uid(), p.id)
        )
      then p.bio
      else ''
    end as bio,
    p.avatar_url,
    case
      when p.id = auth.uid()
        or private.safe_profile_visibility(p.privacy) = 'everyone'
        or (
          private.safe_profile_visibility(p.privacy) = 'friends'
          and private.are_friends(auth.uid(), p.id)
        )
      then p.banner_url
      else null
    end as banner_url,
    case
      when p.id = auth.uid() or private.safe_show_activity_status(p.privacy)
      then p.presence_status
      else 'invisible'
    end as presence_status,
    case
      when p.id = auth.uid()
      then p.privacy
      else private.public_privacy_projection(p.privacy)
    end as privacy,
    case
      when p.id = auth.uid()
        or private.safe_profile_visibility(p.privacy) = 'everyone'
        or (
          private.safe_profile_visibility(p.privacy) = 'friends'
          and private.are_friends(auth.uid(), p.id)
        )
      then coalesce(c.profile_customization, '{}'::jsonb)
      else '{}'::jsonb
    end as profile_customization,
    case
      when p.id = auth.uid() or private.safe_show_activity_status(p.privacy)
      then p.last_seen_at
      else null
    end as last_seen_at
  from public.profiles p
  left join public.user_customizations c on c.user_id = p.id
  where auth.uid() is not null
    and p.id = any(target_ids)
    and (
      p.id = auth.uid()
      or private.safe_profile_visibility(p.privacy) = 'everyone'
      or (
        private.safe_profile_visibility(p.privacy) = 'friends'
        and private.are_friends(auth.uid(), p.id)
      )
    );
$$;

create or replace function public.search_public_profiles(search_query text)
returns table (
  id uuid,
  name text,
  username text,
  bio text,
  avatar_url text,
  banner_url text,
  presence_status text,
  privacy jsonb,
  last_seen_at timestamptz
)
language sql
stable
security definer
set search_path = public, private
as $$
  select
    p.id,
    p.name,
    p.username,
    case
      when private.safe_profile_visibility(p.privacy) = 'everyone'
        or (
          private.safe_profile_visibility(p.privacy) = 'friends'
          and private.are_friends(auth.uid(), p.id)
        )
      then p.bio
      else ''
    end as bio,
    p.avatar_url,
    case
      when private.safe_profile_visibility(p.privacy) = 'everyone'
        or (
          private.safe_profile_visibility(p.privacy) = 'friends'
          and private.are_friends(auth.uid(), p.id)
        )
      then p.banner_url
      else null
    end as banner_url,
    case
      when private.safe_show_activity_status(p.privacy)
      then p.presence_status
      else 'invisible'
    end as presence_status,
    private.public_privacy_projection(p.privacy) as privacy,
    case
      when private.safe_show_activity_status(p.privacy)
      then p.last_seen_at
      else null
    end as last_seen_at
  from public.profiles p
  where auth.uid() is not null
    and p.id <> auth.uid()
    and (
      private.safe_profile_visibility(p.privacy) = 'everyone'
      or (
        private.safe_profile_visibility(p.privacy) = 'friends'
        and private.are_friends(auth.uid(), p.id)
      )
    )
    and (
      p.username ilike '%' || replace(trim(coalesce(search_query, '')), '@', '') || '%'
      or p.name ilike '%' || trim(coalesce(search_query, '')) || '%'
    )
  order by
    case
      when private.safe_show_activity_status(p.privacy)
      then p.last_seen_at
      else null
    end desc nulls last,
    p.username asc
  limit 20;
$$;

-- ============================================================================
-- STRICT LEAST-PRIVILEGE EXECUTE GRANTS FOR ALL FUNCTIONS (SECURITY DEFINER AUDIT)
-- ============================================================================

-- 1. Trigger functions: NEVER directly callable via RPC by public, anon, or authenticated
--    (PostgreSQL invokes triggers internally without requiring EXECUTE on client roles)
revoke all on function public.prevent_profile_role_escalation() from public, anon, authenticated;
revoke all on function public.touch_customizations_updated_at() from public, anon, authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.sync_public_profile_from_profile() from public, anon, authenticated;
revoke all on function public.sync_public_profile_from_customization() from public, anon, authenticated;
revoke all on function public.notify_on_friend_request() from public, anon, authenticated;
revoke all on function public.notify_on_direct_message() from public, anon, authenticated;

-- 2. Private-schema internal helpers (NOT exposed on PostgREST /rest/v1/rpc/*):
--    revoke from public & anon; allow authenticated ONLY for internal RLS & Storage policy evaluation
revoke all on function private.safe_profile_visibility(jsonb) from public, anon;
grant execute on function private.safe_profile_visibility(jsonb) to authenticated;

revoke all on function private.safe_allow_friend_requests(jsonb) from public, anon;
grant execute on function private.safe_allow_friend_requests(jsonb) to authenticated;

revoke all on function private.safe_allow_direct_messages(jsonb) from public, anon;
grant execute on function private.safe_allow_direct_messages(jsonb) to authenticated;

revoke all on function private.safe_show_activity_status(jsonb) from public, anon;
grant execute on function private.safe_show_activity_status(jsonb) to authenticated;

revoke all on function private.public_privacy_projection(jsonb) from public, anon;
grant execute on function private.public_privacy_projection(jsonb) to authenticated;

revoke all on function private.are_friends(uuid, uuid) from public, anon;
grant execute on function private.are_friends(uuid, uuid) to authenticated;

revoke all on function private.can_receive_friend_request(uuid) from public, anon;
grant execute on function private.can_receive_friend_request(uuid) to authenticated;

revoke all on function private.can_receive_direct_message(uuid, uuid) from public, anon;
grant execute on function private.can_receive_direct_message(uuid, uuid) to authenticated;

revoke all on function private.can_view_user_banner(text) from public, anon;
grant execute on function private.can_view_user_banner(text) to authenticated;

-- 3. Authenticated application RPCs (the ONLY client-callable RPCs in schema public):
revoke all on function public.accept_friend_request(uuid) from public, anon;
grant execute on function public.accept_friend_request(uuid) to authenticated;

revoke all on function public.get_public_profiles_by_ids(uuid[]) from public, anon;
grant execute on function public.get_public_profiles_by_ids(uuid[]) to authenticated;

revoke all on function public.search_public_profiles(text) from public, anon;
grant execute on function public.search_public_profiles(text) to authenticated;

-- Non-destructive backfill for any users already created in auth.users before this migration ran
do $$
declare
  u record;
  raw_name text;
  raw_avatar text;
  base_username text;
  final_username text;
  suffix int;
begin
  for u in
    select id, email, raw_user_meta_data
    from auth.users
  loop
    if not exists (select 1 from public.profiles p where p.id = u.id) then
      raw_name := coalesce(
        nullif(trim(u.raw_user_meta_data->>'name'), ''),
        nullif(trim(u.raw_user_meta_data->>'full_name'), ''),
        split_part(coalesce(u.email, 'usuario@blackstream'), '@', 1),
        'Usuário'
      );
      raw_avatar := nullif(
        trim(coalesce(u.raw_user_meta_data->>'avatar_url', u.raw_user_meta_data->>'picture', '')),
        ''
      );
      if raw_avatar is not null and raw_avatar !~* '^https://' then
        raw_avatar := null;
      end if;

      base_username := regexp_replace(
        lower(coalesce(nullif(trim(u.raw_user_meta_data->>'username'), ''), split_part(coalesce(u.email, 'streamer'), '@', 1))),
        '[^a-z0-9_.]',
        '_',
        'g'
      );
      if char_length(base_username) < 3 then
        base_username := 'streamer_' || substr(replace(u.id::text, '-', ''), 1, 6);
      end if;
      base_username := left(base_username, 20);
      final_username := base_username;
      suffix := 0;
      while exists (select 1 from public.profiles p where p.username = final_username) loop
        suffix := suffix + 1;
        final_username := left(base_username, 18) || '_' || suffix::text;
      end loop;

      insert into public.profiles (id, name, username, email, avatar_url)
      values (u.id, left(raw_name, 40), final_username, coalesce(u.email, ''), raw_avatar)
      on conflict (id) do nothing;
    end if;

    insert into public.user_customizations (user_id, schema_version)
    values (u.id, 2)
    on conflict (user_id) do nothing;
  end loop;
end;
$$;

-- Backfill public_profiles idempotently (with minimal privacy projection & activity status masking)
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
  case when private.safe_show_activity_status(p.privacy) then p.presence_status else 'invisible' end,
  private.public_privacy_projection(p.privacy),
  coalesce(c.profile_customization, '{}'::jsonb),
  case when private.safe_show_activity_status(p.privacy) then p.last_seen_at else null end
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

-- ============================================================================
-- SUPABASE STORAGE BUCKET & STRICT PER-USER RLS POLICIES
-- Folder layout: {userId}/{avatar|banner|background|chatbg}/{assetId}.webp
-- ============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'blackstream-media',
  'blackstream-media',
  false,
  23068672,
  array['image/png', 'image/jpeg', 'image/webp', 'image/avif']
)
on conflict (id) do update
set
  public = false,
  file_size_limit = 23068672,
  allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp', 'image/avif'];

drop policy if exists "bs_media_select_owner_or_profile" on storage.objects;
create policy "bs_media_select_owner_or_profile"
  on storage.objects for select
  using (
    bucket_id = 'blackstream-media'
    and auth.role() = 'authenticated'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or (
        (storage.foldername(name))[2] in ('avatar', 'banner')
        and private.can_view_user_banner((storage.foldername(name))[1])
      )
    )
  );

drop policy if exists "bs_media_insert_owner_only" on storage.objects;
create policy "bs_media_insert_owner_only"
  on storage.objects for insert
  with check (
    bucket_id = 'blackstream-media'
    and auth.role() = 'authenticated'
    and (storage.foldername(name))[1] = auth.uid()::text
    and (storage.foldername(name))[2] in ('avatar', 'banner', 'background', 'chatbg')
  );

drop policy if exists "bs_media_update_owner_only" on storage.objects;
create policy "bs_media_update_owner_only"
  on storage.objects for update
  using (
    bucket_id = 'blackstream-media'
    and auth.role() = 'authenticated'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'blackstream-media'
    and auth.role() = 'authenticated'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "bs_media_delete_owner_only" on storage.objects;
create policy "bs_media_delete_owner_only"
  on storage.objects for delete
  using (
    bucket_id = 'blackstream-media'
    and auth.role() = 'authenticated'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Remove any legacy public-schema copies of internal RLS/Storage helpers after all policies point to private.*
-- Prevents direct PostgREST /rest/v1/rpc/* exposure if migrating over an older revision
drop function if exists public.can_receive_friend_request(uuid);
drop function if exists public.can_receive_direct_message(uuid, uuid);
drop function if exists public.can_view_user_banner(text);
drop function if exists public.are_friends(uuid, uuid);

-- Enable Supabase Realtime replication idempotently for live chat, notifications & friends
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.direct_messages;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.user_notifications;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.friend_requests;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.friendships;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.official_announcements;
    exception when duplicate_object then null;
    end;
  end if;
end;
$$;
