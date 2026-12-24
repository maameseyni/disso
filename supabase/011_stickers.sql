-- Disso : stickers ajoutés depuis l'administration. Aucune trace de qui les envoie.
create table if not exists public.stickers (
  id uuid primary key,
  pack text not null,
  label text not null,
  mime text not null check (mime in ('image/webp', 'image/png', 'image/gif')),
  data text not null,
  hidden boolean not null default false,
  pos integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.stickers enable row level security;
revoke all on table public.stickers from anon, authenticated;
grant select, insert, update, delete on table public.stickers to service_role;
