-- Glasswing database. Run once in Supabase › SQL editor (safe to re-run).
-- Two accounts only: one 'user', one 'admin'. Sign-ups must be disabled in Auth settings.
-- Every table has row-level security; nothing is readable without a signed-in session.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  role text not null check (role in ('user', 'admin')),
  display_name text default '',
  tz text default 'UTC',
  created_at timestamptz default now()
);

-- Admin only counts with a second factor (TOTP) verified in this session.
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin')
     and coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

create or replace function public.user_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from profiles where role = 'user' limit 1;
$$;

-- ---------------------------------------------------------------- data tables
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users on delete cascade,
  title text not null check (length(title) between 1 and 200),
  due_at timestamptz,
  due_kind text default 'date' check (due_kind in ('date', 'time', 'week', 'none')),
  proof_required boolean not null default false,
  proof_path text,
  done_at timestamptz,
  locked boolean not null default false,       -- true = set by admin, user cannot edit/delete
  notified_24 boolean not null default false,
  notified_2 boolean not null default false,
  created_at timestamptz default now()
);

create table if not exists public.routines (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users on delete cascade,
  title text not null check (length(title) between 1 and 120),
  freq text not null check (freq in ('daily', 'weekly', 'monthly')),
  days int[] not null default '{}',
  dom int not null default 1 check (dom between 1 and 31),
  due_time text not null default '23:59' check (due_time ~ '^\d\d:\d\d$'),
  start_date date not null default current_date,
  proof_required boolean not null default false,
  paused boolean not null default false,
  snooze_until date,
  locked boolean not null default false,       -- admin routines: cannot be paused, snoozed, edited or removed by the user
  pause_log jsonb not null default '[]',        -- [{from, to}] days paused/snoozed: never cost a heart
  created_at timestamptz default now()
);
alter table public.routines add column if not exists pause_log jsonb not null default '[]';

create table if not exists public.routine_checks (
  routine_id uuid references public.routines on delete cascade,
  owner uuid not null references auth.users on delete cascade,
  day date not null,
  done_at timestamptz not null default now(),
  proof_path text,
  primary key (routine_id, day)
);

create table if not exists public.routine_notifs (
  routine_id uuid references public.routines on delete cascade,
  day date not null,
  kind text not null check (kind in ('24h', '2h')),
  primary key (routine_id, day, kind)
);

create table if not exists public.sleeps (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users on delete cascade,
  sleep_at timestamptz,
  wake_at timestamptz,
  sleep_source text,
  wake_source text,
  note text,
  created_at timestamptz default now()
);

-- Phone activity from the Shortcut automations: app opens and alarm start/snooze/stop.
-- Only the admin can read these (app names are private); the user sees only the nights and alarm counts.
create table if not exists public.phone_events (
  id bigint generated always as identity primary key,
  owner uuid not null references public.profiles(id) on delete cascade,
  kind text not null,
  at timestamptz not null,
  detail text,                                  -- the Shortcut's label (app name / alarm name)
  created_at timestamptz default now()
);
alter table public.phone_events drop constraint if exists phone_events_kind_check;
alter table public.phone_events add constraint phone_events_kind_check
  check (kind in ('app', 'app_open', 'app_close', 'alarm_start', 'alarm_snooze', 'alarm_stop'));
create index if not exists phone_events_owner_at on public.phone_events (owner, at);
alter table public.phone_events enable row level security;
drop policy if exists admin_all on public.phone_events;
create policy admin_all on public.phone_events for select using (is_admin());
-- Alarm summary per night (worked out by the hooks function).
alter table public.sleeps add column if not exists alarms jsonb;

-- Morning check-in, answered on the first open after a night's sleep.
alter table public.sleeps add column if not exists quality smallint check (quality between 1 and 5);
alter table public.sleeps add column if not exists dream text check (dream in ('nightmare', 'neutral', 'good'));
alter table public.sleeps add column if not exists pain boolean;
alter table public.sleeps add column if not exists pain_level smallint check (pain_level between 1 and 5);
alter table public.sleeps add column if not exists checked_in_at timestamptz;

create table if not exists public.rest_days (
  owner uuid references auth.users on delete cascade,
  day date not null,
  primary key (owner, day)
);

create table if not exists public.push_subscriptions (
  endpoint text primary key,
  owner uuid not null references auth.users on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz default now()
);

-- Public key for photo encryption (private key never leaves the admin's device).
create table if not exists public.app_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz default now()
);

-- Webhook token, stored only as a SHA-256 hash.
create table if not exists public.hook_tokens (
  id int primary key default 1 check (id = 1),
  token_hash text not null,
  created_at timestamptz default now()
);

-- ---------------------------------------------------------------- row-level security
alter table public.profiles enable row level security;
alter table public.tasks enable row level security;
alter table public.routines enable row level security;
alter table public.routine_checks enable row level security;
alter table public.routine_notifs enable row level security;
alter table public.sleeps enable row level security;
alter table public.rest_days enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.app_config enable row level security;
alter table public.hook_tokens enable row level security;

do $$ declare t text; begin
  foreach t in array array['profiles','tasks','routines','routine_checks','sleeps','rest_days','push_subscriptions','app_config','hook_tokens','routine_notifs'] loop
    execute format('drop policy if exists own_rw on public.%I', t);
    execute format('drop policy if exists admin_all on public.%I', t);
    execute format('drop policy if exists read_all on public.%I', t);
  end loop;
end $$;

-- Admin (with MFA) can do everything everywhere.
create policy admin_all on public.profiles for all using (is_admin()) with check (is_admin());
create policy admin_all on public.tasks for all using (is_admin()) with check (is_admin());
create policy admin_all on public.routines for all using (is_admin()) with check (is_admin());
create policy admin_all on public.routine_checks for all using (is_admin()) with check (is_admin());
create policy admin_all on public.sleeps for all using (is_admin()) with check (is_admin());
create policy admin_all on public.rest_days for all using (is_admin()) with check (is_admin());
create policy admin_all on public.push_subscriptions for all using (is_admin()) with check (is_admin());
create policy admin_all on public.app_config for all using (is_admin()) with check (is_admin());
create policy admin_all on public.hook_tokens for all using (is_admin()) with check (is_admin());
create policy admin_all on public.routine_notifs for select using (is_admin());

-- The user: own rows only. Lock rules are enforced by triggers below.
create policy own_rw on public.profiles for select using (id = auth.uid());
create policy own_rw on public.tasks for all using (owner = auth.uid()) with check (owner = auth.uid());
create policy own_rw on public.routines for all using (owner = auth.uid()) with check (owner = auth.uid());
create policy own_rw on public.routine_checks for all using (owner = auth.uid()) with check (owner = auth.uid());
create policy own_rw on public.sleeps for all using (owner = auth.uid()) with check (owner = auth.uid());
create policy own_rw on public.rest_days for all using (owner = auth.uid()) with check (owner = auth.uid());
create policy own_rw on public.push_subscriptions for all using (owner = auth.uid()) with check (owner = auth.uid());
-- Signed-in users can read the public encryption key and the heart rules (nothing else in app_config).
create policy read_all on public.app_config for select using (auth.uid() is not null and key in ('proof_public_key', 'lives_rules'));

-- The user may only change their own time zone / name, never their role.
create or replace function public.profiles_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() and new.role is distinct from old.role then raise exception 'not allowed'; end if;
  return new;
end $$;
drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before update on public.profiles for each row execute function profiles_guard();
drop policy if exists own_update on public.profiles;
create policy own_update on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());

-- Tasks: user-made rows are never locked; locked rows only accept done/proof changes from the user.
create or replace function public.tasks_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if is_admin() or auth.uid() is null then return coalesce(new, old); end if; -- admin or service role
  if tg_op = 'INSERT' then new.locked := false; new.notified_24 := false; new.notified_2 := false; return new; end if;
  if tg_op = 'DELETE' then
    if old.locked then raise exception 'This was set by Absar and can''t be removed'; end if;
    return old;
  end if;
  if old.locked and (new.title, new.due_at, new.due_kind, new.proof_required, new.locked, new.owner)
     is distinct from (old.title, old.due_at, old.due_kind, old.proof_required, old.locked, old.owner) then
    raise exception 'This was set by Absar and can''t be changed';
  end if;
  new.locked := old.locked;
  if old.proof_required and new.done_at is not null and old.done_at is null and new.proof_path is null then
    raise exception 'A photo is needed to finish this';
  end if;
  if new.due_at is distinct from old.due_at then new.notified_24 := false; new.notified_2 := false; end if;
  return new;
end $$;
drop trigger if exists tasks_guard on public.tasks;
create trigger tasks_guard before insert or update or delete on public.tasks for each row execute function tasks_guard();

-- Routines: the user cannot touch locked routines at all (no pause, snooze, edit, delete).
create or replace function public.routines_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if is_admin() or auth.uid() is null then return coalesce(new, old); end if;
  if tg_op = 'INSERT' then new.locked := false; return new; end if;
  if old.locked then raise exception 'This routine was set by Absar and must be kept'; end if;
  if tg_op = 'UPDATE' then new.locked := false; return new; end if;
  return old;
end $$;
drop trigger if exists routines_guard on public.routines;
create trigger routines_guard before insert or update or delete on public.routines for each row execute function routines_guard();

-- Checks on proof-required routines need a photo; checks on locked routines can't be undone by the user.
create or replace function public.checks_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare r public.routines;
begin
  if is_admin() or auth.uid() is null then return coalesce(new, old); end if;
  select * into r from routines where id = coalesce(new.routine_id, old.routine_id);
  if tg_op = 'DELETE' then
    if r.locked then raise exception 'Can''t undo a routine set by Absar'; end if;
    return old;
  end if;
  if r.proof_required and new.proof_path is null then raise exception 'A photo is needed to finish this'; end if;
  return new;
end $$;
drop trigger if exists checks_guard on public.routine_checks;
create trigger checks_guard before insert or update or delete on public.routine_checks for each row execute function checks_guard();

-- ---------------------------------------------------------------- photo storage (encrypted blobs only)
insert into storage.buckets (id, name, public, file_size_limit)
values ('proofs', 'proofs', false, 3145728)
on conflict (id) do update set public = false;

drop policy if exists proofs_user_insert on storage.objects;
drop policy if exists proofs_admin_all on storage.objects;
-- The user can upload into their own folder but can never list, read or overwrite anything.
create policy proofs_user_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'proofs' and (storage.foldername(name))[1] = auth.uid()::text);
create policy proofs_admin_all on storage.objects for all to authenticated
  using (bucket_id = 'proofs' and is_admin()) with check (bucket_id = 'proofs' and is_admin());

-- ---------------------------------------------------------------- reminders every 5 minutes
-- Needs the pg_cron and pg_net extensions (Database › Extensions) and two vault secrets:
--   select vault.create_secret('https://<project>.supabase.co/functions/v1/notify', 'notify_url');
--   select vault.create_secret('<same value as the CRON_SECRET function secret>', 'cron_secret');
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('glasswing-notify') where exists (select 1 from cron.job where jobname = 'glasswing-notify');
select cron.schedule('glasswing-notify', '*/5 * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'notify_url'),
    headers := jsonb_build_object('content-type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb);
$$);

-- Keep phone activity for 60 days only.
select cron.unschedule('glasswing-phone-retention') where exists (select 1 from cron.job where jobname = 'glasswing-phone-retention');
select cron.schedule('glasswing-phone-retention', '17 4 * * *', $$delete from public.phone_events where at < now() - interval '60 days'$$);
