-- Formation des écouteurs et notifications.
-- listener_trained_at : date où le compte a suivi la formation d'écoute.
-- push_subs : l'adresse de notification du téléphone (donnée par Apple, Google ou Mozilla),
-- jamais de nom, d'e-mail ni de numéro. Les notifications ne contiennent jamais le texte d'un message.
alter table public.users add column if not exists listener_trained_at timestamptz;

create table if not exists public.push_subs (
  endpoint text primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  wants_messages boolean not null default true,
  wants_waiting boolean not null default false,
  last_alert_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_user_idx on public.push_subs(user_id);
create index if not exists push_subs_waiting_idx on public.push_subs(wants_waiting) where wants_waiting;
alter table public.push_subs enable row level security;
revoke all on table public.push_subs from anon, authenticated;
grant select, insert, update, delete on table public.push_subs to service_role;
