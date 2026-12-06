-- ============================================================================
-- BLACK STREAM — Migration 004 (Additive)
-- 1. Allows presence_status = 'away' ("Ausente") on public.profiles and public.public_profiles
-- 2. Creates optional public.feedback_reports and public.feedback_likes tables
--
-- IMPORTANT: Does NOT modify migrations 001 or 003, does NOT alter app_owner
-- rules or existing user RLS policies.
-- ============================================================================

-- 1. Extend presence_status CHECK constraints to accept 'away'
alter table public.profiles
  drop constraint if exists profiles_presence_status_check;

alter table public.profiles
  add constraint profiles_presence_status_check
  check (presence_status in ('online', 'away', 'busy', 'invisible'));

alter table public.public_profiles
  drop constraint if exists public_profiles_presence_status_check;

alter table public.public_profiles
  add constraint public_profiles_presence_status_check
  check (presence_status in ('online', 'away', 'busy', 'invisible'));

-- 2. Complaints / Bugs / Suggestions ("Reclamações") tables
create table if not exists public.feedback_reports (
  id text primary key,
  author_user_id uuid not null references public.profiles(id) on delete cascade,
  author_name text not null,
  author_username text not null,
  author_avatar_url text,
  category text not null default 'complaint'
    check (category in ('bug', 'complaint', 'suggestion')),
  title text not null,
  description text not null,
  status text not null default 'pending'
    check (status in ('pending', 'resolved')),
  likes_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by_name text
);

create index if not exists idx_feedback_reports_status_created
  on public.feedback_reports (status, created_at desc);

create table if not exists public.feedback_likes (
  report_id text not null references public.feedback_reports(id) on delete cascade,
  voter_key text not null,
  created_at timestamptz not null default now(),
  primary key (report_id, voter_key)
);

alter table public.feedback_reports enable row level security;
alter table public.feedback_likes enable row level security;

-- Everyone (including visitors) can read feedback reports
drop policy if exists "feedback_reports_select_all" on public.feedback_reports;
create policy "feedback_reports_select_all"
  on public.feedback_reports
  for select
  using (true);

-- Authenticated users can insert their own feedback reports
drop policy if exists "feedback_reports_insert_authenticated" on public.feedback_reports;
create policy "feedback_reports_insert_authenticated"
  on public.feedback_reports
  for insert
  with check (auth.uid() is not null and author_user_id = auth.uid());

-- Only the exclusive app owner can update status or delete reports
drop policy if exists "feedback_reports_update_owner" on public.feedback_reports;
create policy "feedback_reports_update_owner"
  on public.feedback_reports
  for update
  using (public.is_black_stream_owner())
  with check (public.is_black_stream_owner());

drop policy if exists "feedback_reports_delete_owner" on public.feedback_reports;
create policy "feedback_reports_delete_owner"
  on public.feedback_reports
  for delete
  using (public.is_black_stream_owner());
