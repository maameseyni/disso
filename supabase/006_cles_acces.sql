-- Clés d'accès (passkeys) : on se reconnecte avec l'empreinte, le visage ou le code du téléphone.
-- On ne garde que la clé publique. Ni e-mail, ni numéro, ni nom.
create table if not exists public.passkeys (
  id text primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  public_key text not null,
  alg integer not null,
  counter bigint not null default 0,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index if not exists passkeys_user_idx on public.passkeys(user_id);
alter table public.passkeys enable row level security;
revoke all on table public.passkeys from anon, authenticated;
grant select, insert, update, delete on table public.passkeys to service_role;
