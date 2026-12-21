-- Disso : signalements, comptes à surveiller, journal de l'admin, parcours d'inscription.

-- Signalements. On garde le compte signalé, jamais celui qui signale,
-- ni le contenu de la discussion.
create table if not exists reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  reported_id uuid references users(id) on delete cascade,
  reporter_role text not null check (reporter_role in ('speaker', 'listener')),
  reason text not null check (reason in ('insult', 'flirt', 'contact', 'threat', 'other')),
  status text not null default 'open' check (status in ('open', 'dismissed', 'actioned')),
  handled_at timestamptz
);
create index if not exists reports_open on reports(status, created_at desc);
create index if not exists reports_user on reports(reported_id);
alter table reports enable row level security;
revoke all on table reports from anon, authenticated;
grant select, insert, update, delete on table reports to service_role;

-- Tentatives de partager un numéro, un lien ou un réseau social (messages bloqués).
alter table users add column if not exists contact_attempts integer not null default 0;

create or replace function add_contact_attempt(uid uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update users set contact_attempts = contact_attempts + 1 where id = uid;
$$;
revoke all on function add_contact_attempt(uuid) from public, anon, authenticated;
grant execute on function add_contact_attempt(uuid) to service_role;

-- Journal de l'administration.
create table if not exists admin_log (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  action text not null,
  target text,
  detail text,
  origin text
);
create index if not exists admin_log_at on admin_log(at desc);
alter table admin_log enable row level security;
revoke all on table admin_log from anon, authenticated;
grant select, insert on table admin_log to service_role;

-- Parcours d'inscription : numéros saisis et codes validés par jour.
alter table stats_days add column if not exists otp_started integer not null default 0;
alter table stats_days add column if not exists otp_verified integer not null default 0;

create or replace function bump_stat(p_day date, p_field text, p_n bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_field not in (
    'conversations', 'messages', 'voices', 'blocked', 'new_users',
    'active', 'ended', 'inactive', 'duration', 'otp_started', 'otp_verified'
  ) then
    raise exception 'champ interdit';
  end if;
  execute format(
    'insert into stats_days (day, %1$I) values ($1, $2)
     on conflict (day) do update set %1$I = stats_days.%1$I + $2',
    p_field
  ) using p_day, p_n;
end;
$$;
revoke all on function bump_stat(date, text, bigint) from public, anon, authenticated;
grant execute on function bump_stat(date, text, bigint) to service_role;

-- Reconnexions, comptées à part des nouveaux comptes dans le parcours.
alter table stats_days add column if not exists logins integer not null default 0;

create or replace function bump_stat(p_day date, p_field text, p_n bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_field not in (
    'conversations', 'messages', 'voices', 'blocked', 'new_users',
    'active', 'ended', 'inactive', 'duration', 'otp_started', 'otp_verified', 'logins'
  ) then
    raise exception 'champ interdit';
  end if;
  execute format(
    'insert into stats_days (day, %1$I) values ($1, $2)
     on conflict (day) do update set %1$I = stats_days.%1$I + $2',
    p_field
  ) using p_day, p_n;
end;
$$;
revoke all on function bump_stat(date, text, bigint) from public, anon, authenticated;
grant execute on function bump_stat(date, text, bigint) to service_role;
