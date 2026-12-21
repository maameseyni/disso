-- Disso : données pour l'administration.
-- Le numéro est chiffré par le serveur (AES-256-GCM) : la base seule ne permet pas de le lire.
-- La table chats ne dit pas qui a parlé avec qui : aucune référence aux comptes.

alter table users add column if not exists phone_enc text;
alter table users add column if not exists chats_spoke integer not null default 0;
alter table users add column if not exists chats_listened integer not null default 0;
alter table users add column if not exists talk_ms bigint not null default 0;
alter table users add column if not exists last_chat_at timestamptz;

alter table otp_challenges add column if not exists phone_enc text;

create table if not exists chats (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null,
  ended_at timestamptz not null,
  duration_ms bigint not null default 0,
  cause text not null,
  messages integer not null default 0,
  voices integer not null default 0,
  blocked integer not null default 0,
  exchanged boolean not null default false
);
create index if not exists chats_started on chats(started_at);

alter table chats enable row level security;
revoke all on table chats from anon, authenticated;
grant select, insert, update, delete on table chats to service_role;

-- Ajoute une discussion au compte, sans lire-modifier-écrire côté application.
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
$$;
revoke all on function add_user_chat(uuid, boolean, bigint) from public, anon, authenticated;
grant execute on function add_user_chat(uuid, boolean, bigint) to service_role;
