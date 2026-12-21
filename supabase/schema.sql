-- Disso : comptes, sessions, notes, statistiques, pseudos, codes SMS.
-- Aucune table de messages ni de discussions. Les confidences ne sont pas en base.
-- À coller dans le SQL Editor de Supabase (une fois).
-- La clé service_role du serveur contourne ces droits. La clé anon ne doit rien lire.

create table if not exists users (
  id uuid primary key,
  phone_hash text not null unique,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);

create table if not exists sessions (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists sessions_user on sessions(user_id);

create table if not exists listener_ratings (
  user_id uuid primary key references users(id) on delete cascade,
  count integer not null default 0,
  sum integer not null default 0,
  judged integer not null default 0
);

create table if not exists stats_days (
  day date primary key,
  conversations integer not null default 0,
  messages integer not null default 0,
  voices integer not null default 0,
  blocked integer not null default 0,
  new_users integer not null default 0,
  active integer not null default 0,
  ended integer not null default 0,
  inactive integer not null default 0,
  duration bigint not null default 0
);

-- Sert uniquement à ne pas compter deux fois la même personne dans la journée.
create table if not exists daily_active (
  day date not null,
  user_id uuid not null references users(id) on delete cascade,
  primary key (day, user_id)
);

create table if not exists stats_hours (
  hour integer primary key check (hour >= 0 and hour < 24),
  conversations integer not null default 0
);

insert into stats_hours (hour, conversations)
select h, 0 from generate_series(0, 23) as h
on conflict (hour) do nothing;

create table if not exists pseudos (
  name text primary key,
  pos integer not null
);

create table if not exists otp_challenges (
  id uuid primary key,
  phone_hash text not null,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  consumed_at timestamptz
);

create index if not exists otp_phone_created on otp_challenges(phone_hash, created_at);

-- Incrémente un compteur du jour sans lire-modifier-écrire côté application.
create or replace function bump_stat(p_day date, p_field text, p_n bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_field not in (
    'conversations', 'messages', 'voices', 'blocked', 'new_users',
    'active', 'ended', 'inactive', 'duration'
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

create or replace function bump_hour(p_hour integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_hour < 0 or p_hour > 23 then
    raise exception 'heure interdite';
  end if;
  insert into stats_hours (hour, conversations) values (p_hour, 1)
  on conflict (hour) do update set conversations = stats_hours.conversations + 1;
end;
$$;

revoke all on function bump_hour(integer) from public, anon, authenticated;
grant execute on function bump_hour(integer) to service_role;

alter table users enable row level security;
alter table sessions enable row level security;
alter table listener_ratings enable row level security;
alter table stats_days enable row level security;
alter table daily_active enable row level security;
alter table stats_hours enable row level security;
alter table pseudos enable row level security;
alter table otp_challenges enable row level security;

revoke all on table users from anon, authenticated;
revoke all on table sessions from anon, authenticated;
revoke all on table listener_ratings from anon, authenticated;
revoke all on table stats_days from anon, authenticated;
revoke all on table daily_active from anon, authenticated;
revoke all on table stats_hours from anon, authenticated;
revoke all on table pseudos from anon, authenticated;
revoke all on table otp_challenges from anon, authenticated;

-- Certains projets récents ne donnent plus ces droits par défaut : le serveur en a besoin.
grant usage on schema public to service_role;
grant select, insert, update, delete on table
  users, sessions, listener_ratings, stats_days, daily_active, stats_hours, pseudos, otp_challenges
to service_role;
