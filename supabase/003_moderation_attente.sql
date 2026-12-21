-- Disso : exclusion à la main, activité par jour de chaque compte, temps d'attente.

-- Exclusion décidée dans l'administration (en plus de l'exclusion automatique par les notes)
alter table users add column if not exists blocked_at timestamptz;
alter table users add column if not exists blocked_reason text;

-- Activité du compte par jour : combien de fois il a parlé, écouté, et combien de temps.
-- Ne dit pas avec qui.
alter table daily_active add column if not exists spoke integer not null default 0;
alter table daily_active add column if not exists listened integer not null default 0;
alter table daily_active add column if not exists talk_ms bigint not null default 0;

-- Chaque attente dans la file, sans le compte : rôle, durée, et si elle a abouti.
create table if not exists waits (
  id uuid primary key default gen_random_uuid(),
  role text not null check (role in ('speak', 'listen')),
  joined_at timestamptz not null,
  waited_ms bigint not null default 0,
  outcome text not null check (outcome in ('matched', 'left'))
);
create index if not exists waits_joined on waits(joined_at);
alter table waits enable row level security;
revoke all on table waits from anon, authenticated;
grant select, insert, update, delete on table waits to service_role;

create or replace function add_user_chat(uid uuid, spoke boolean, ms bigint)
returns void
language sql
security definer
set search_path = public
as $$
  update users set
    chats_spoke = chats_spoke + case when spoke then 1 else 0 end,
    chats_listened = chats_listened + case when spoke then 0 else 1 end,
    talk_ms = talk_ms + greatest(ms, 0),
    last_chat_at = now()
  where id = uid;
  insert into daily_active (day, user_id, spoke, listened, talk_ms)
  select (now() at time zone 'utc')::date, uid, case when spoke then 1 else 0 end, case when spoke then 0 else 1 end, greatest(ms, 0)
  where exists (select 1 from users where id = uid)
  on conflict (day, user_id) do update set
    spoke = daily_active.spoke + excluded.spoke,
    listened = daily_active.listened + excluded.listened,
    talk_ms = daily_active.talk_ms + excluded.talk_ms;
$$;
revoke all on function add_user_chat(uuid, boolean, bigint) from public, anon, authenticated;
grant execute on function add_user_chat(uuid, boolean, bigint) to service_role;
