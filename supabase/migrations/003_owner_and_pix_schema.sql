-- BLACK STREAM — Migration 003: Exclusive Owner Authorization, PIX Settings, Donations & Webhook Events
-- Execute this migration AFTER 001_black_stream_schema.sql in the Supabase SQL Editor.
-- Safe & idempotent: uses IF NOT EXISTS / OR REPLACE / ON CONFLICT DO NOTHING so existing data is never deleted or overwritten.
-- NOTE: Role escalation protection (public.prevent_profile_role_escalation & trg_profiles_prevent_role_escalation)
-- is enforced exclusively by 001_black_stream_schema.sql and is intentionally NOT redefined here.

-- 1. Exclusive BLACK STREAM Owner Registry (singleton: at most 1 authorized owner account)
create table if not exists public.app_owner (
  id boolean primary key default true check (id = true),
  owner_user_id uuid not null unique references auth.users(id) on delete restrict,
  owner_email text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.app_owner enable row level security;

-- Read-only for the registered owner via RLS; ZERO client write privileges (mutations strictly via backend service_role)
revoke all on table public.app_owner from public, anon, authenticated;
grant select on table public.app_owner to authenticated;

drop policy if exists "app_owner_select_owner_only" on public.app_owner;
create policy "app_owner_select_owner_only"
  on public.app_owner for select
  using (auth.uid() = owner_user_id);

-- Central authorization helper: requires BOTH singleton app_owner match AND profiles.role = 'admin'
create or replace function public.is_black_stream_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.app_owner ao
      join public.profiles p on p.id = ao.owner_user_id
      where ao.id = true
        and ao.owner_user_id = auth.uid()
        and p.role = 'admin'
    );
$$;

revoke all on function public.is_black_stream_owner() from public, anon;
grant execute on function public.is_black_stream_owner() to authenticated;

-- Backend-only exclusive owner registration procedure (NEVER callable by anon or authenticated clients).
-- Invoked strictly by the backend with SUPABASE_SERVICE_ROLE_KEY using BLACK_STREAM_OWNER_USER_ID and BLACK_STREAM_OWNER_EMAIL.
-- Validates exact UUID + email correspondence in auth.users and never grants admin to regular users or fictitious IDs.
create or replace function public.register_exclusive_owner(
  target_owner_id uuid,
  target_owner_email text
)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  jwt_role text;
  is_privileged_admin boolean;
  normalized_email text;
  auth_email text;
  existing_owner_id uuid;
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
    raise exception 'Acesso negado: o registro do proprietário exclusivo é restrito ao backend (service_role).';
  end if;

  if target_owner_id is null then
    raise exception 'BLACK_STREAM_OWNER_USER_ID inválido ou ausente.';
  end if;

  normalized_email := lower(trim(coalesce(target_owner_email, '')));
  if normalized_email = '' or position('@' in normalized_email) = 0 then
    raise exception 'BLACK_STREAM_OWNER_EMAIL inválido ou ausente.';
  end if;

  select lower(trim(coalesce(u.email, '')))
  into auth_email
  from auth.users u
  where u.id = target_owner_id;

  if not found then
    raise exception 'Usuário proprietário não encontrado em auth.users para o UUID informado.';
  end if;

  if auth_email <> normalized_email then
    raise exception 'O e-mail informado não corresponde ao UUID registrado em auth.users.';
  end if;

  insert into public.app_owner (id, owner_user_id, owner_email, updated_at)
  values (true, target_owner_id, normalized_email, now())
  on conflict (id) do nothing;

  select ao.owner_user_id
  into existing_owner_id
  from public.app_owner ao
  where ao.id = true;

  if not found or existing_owner_id <> target_owner_id then
    raise exception 'Já existe outro proprietário exclusivo registrado em public.app_owner.';
  end if;

  update public.profiles
  set
    role = 'admin',
    updated_at = now()
  where id = target_owner_id;

  if not found then
    raise exception 'Perfil correspondente em public.profiles não encontrado para o proprietário.';
  end if;
end;
$$;

revoke all on function public.register_exclusive_owner(uuid, text) from public, anon, authenticated;
grant execute on function public.register_exclusive_owner(uuid, text) to service_role;

-- 2. Tighten official_announcements RLS so ONLY the verified owner can manage drafts and publications
drop policy if exists "announcements_select_published_or_admin" on public.official_announcements;
create policy "announcements_select_published_or_admin"
  on public.official_announcements for select
  using (
    status = 'published'
    or public.is_black_stream_owner()
  );

drop policy if exists "announcements_admin_write" on public.official_announcements;
create policy "announcements_admin_write"
  on public.official_announcements for all
  using (public.is_black_stream_owner())
  with check (public.is_black_stream_owner());

-- 3. PIX Settings (singleton, separate encrypted Sandbox & Production credentials)
-- CRITICAL SECURITY: RLS enabled with ZERO client privileges/policies so encrypted credentials are NEVER exposed to the browser.
-- All reads/writes occur exclusively through the backend server using SUPABASE_SERVICE_ROLE_KEY.
create table if not exists public.pix_settings (
  id boolean primary key default true check (id = true),
  owner_user_id uuid references auth.users(id) on delete restrict,
  enabled boolean not null default true,
  provider text not null default 'mercadopago' check (provider in ('mercadopago', 'asaas')),
  environment text not null default 'production' check (environment in ('sandbox', 'production')),
  project_name text not null default 'BLACK STREAM',
  recipient_label text not null default 'Projeto BLACK STREAM',
  min_amount_brl numeric(10, 2) not null default 2.00 check (min_amount_brl >= 1.00),
  max_amount_brl numeric(10, 2) not null default 1000.00 check (max_amount_brl >= min_amount_brl),
  -- AES-256-GCM encrypted envelopes generated strictly on the backend (never readable from client)
  sandbox_access_token_enc jsonb,
  sandbox_webhook_secret_enc jsonb,
  production_access_token_enc jsonb,
  production_webhook_secret_enc jsonb,
  updated_at timestamptz not null default now()
);

alter table public.pix_settings enable row level security;
revoke all on table public.pix_settings from public, anon, authenticated;

-- Drop any accidental client policies if an earlier draft existed
drop policy if exists "pix_settings_owner_select" on public.pix_settings;
drop policy if exists "pix_settings_owner_update" on public.pix_settings;
drop policy if exists "pix_settings_owner_insert" on public.pix_settings;
drop policy if exists "pix_settings_owner_delete" on public.pix_settings;

-- Public non-secret RPC for the donation screen (NEVER exposes tokens, secrets, or encrypted envelopes)
create or replace function public.get_public_pix_config()
returns table (
  enabled boolean,
  provider text,
  environment text,
  project_name text,
  recipient_label text,
  min_amount_brl numeric,
  max_amount_brl numeric,
  credentials_configured boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select
    s.enabled,
    s.provider,
    s.environment,
    s.project_name,
    s.recipient_label,
    s.min_amount_brl,
    s.max_amount_brl,
    case
      when s.environment = 'production' then s.production_access_token_enc is not null
      else s.sandbox_access_token_enc is not null
    end as credentials_configured
  from public.pix_settings s
  where s.id = true;
$$;

revoke all on function public.get_public_pix_config() from public;
grant execute on function public.get_public_pix_config() to anon, authenticated;

-- 4. PIX Donations History (backend-only mutations after official Payments API /v1/payments verification)
create table if not exists public.pix_donations (
  id text primary key,
  provider text not null check (provider in ('mercadopago', 'asaas')),
  environment text not null default 'production' check (environment in ('sandbox', 'production')),
  provider_charge_id text unique,
  donor_user_id uuid references auth.users(id) on delete set null,
  amount_brl numeric(10, 2) not null check (amount_brl > 0),
  status text not null check (status in ('pending', 'paid', 'expired', 'cancelled')),
  project_name text not null default 'BLACK STREAM',
  recipient_label text not null default 'Projeto BLACK STREAM',
  qr_code_text text,
  qr_code_base64 text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  paid_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists idx_pix_donations_status_created on public.pix_donations (status, created_at desc);
create index if not exists idx_pix_donations_paid_at on public.pix_donations (paid_at desc) where status = 'paid';
create index if not exists idx_pix_donations_donor on public.pix_donations (donor_user_id, created_at desc);
create index if not exists idx_pix_donations_provider_charge on public.pix_donations (provider, provider_charge_id);

alter table public.pix_donations enable row level security;
revoke all on table public.pix_donations from public, anon, authenticated;
grant select on table public.pix_donations to authenticated;

-- Owner can view all financial history; authenticated donor can view only their own donations.
-- ZERO client INSERT/UPDATE/DELETE privileges: strictly managed by the backend server.
drop policy if exists "pix_donations_select_owner_or_donor" on public.pix_donations;
create policy "pix_donations_select_owner_or_donor"
  on public.pix_donations for select
  using (
    public.is_black_stream_owner()
    or (auth.uid() is not null and auth.uid() = donor_user_id)
  );

-- 5. PIX Webhook Idempotency Log (100% backend-only, ZERO client access)
create table if not exists public.pix_webhook_events (
  event_key text primary key,
  provider text not null,
  provider_charge_id text,
  received_at timestamptz not null default now()
);

alter table public.pix_webhook_events enable row level security;
revoke all on table public.pix_webhook_events from public, anon, authenticated;
-- Intentionally NO policies for anon or authenticated: strictly inaccessible from browsers.
