-- Disso : sujet choisi avant de parler (totaux seulement) et mots de merci aux écouteurs.

-- Combien de fois chaque sujet est choisi, par jour. Aucun lien avec un compte.
create table if not exists public.stats_topics (
  day date not null,
  topic text not null check (topic in ('famille', 'couple', 'travail', 'argent', 'solitude', 'sante', 'foi', 'autre')),
  count integer not null default 0,
  primary key (day, topic)
);
alter table public.stats_topics enable row level security;
revoke all on table public.stats_topics from anon, authenticated;
grant select, insert, update, delete on table public.stats_topics to service_role;

create or replace function public.bump_topic(p_day date, p_topic text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into stats_topics (day, topic, count) values (p_day, p_topic, 1)
  on conflict (day, topic) do update set count = stats_topics.count + 1;
$$;
revoke all on function public.bump_topic(date, text) from public, anon, authenticated;
grant execute on function public.bump_topic(date, text) to service_role;

-- Mercis reçus par un écouteur : un total, et ceux qu'il n'a pas encore vus. Jamais qui a remercié.
create table if not exists public.listener_thanks (
  user_id uuid primary key references public.users(id) on delete cascade,
  count integer not null default 0,
  unseen text[] not null default '{}'
);
alter table public.listener_thanks enable row level security;
revoke all on table public.listener_thanks from anon, authenticated;
grant select, insert, update, delete on table public.listener_thanks to service_role;

create or replace function public.add_thanks(p_uid uuid, p_key text, p_seen boolean)
returns integer
language sql
security definer
set search_path = public
as $$
  insert into listener_thanks (user_id, count, unseen)
  values (p_uid, 1, case when p_seen then '{}'::text[] else array[p_key] end)
  on conflict (user_id) do update set
    count = listener_thanks.count + 1,
    unseen = case when p_seen or cardinality(listener_thanks.unseen) >= 50
      then listener_thanks.unseen else listener_thanks.unseen || p_key end
  returning count;
$$;
revoke all on function public.add_thanks(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.add_thanks(uuid, text, boolean) to service_role;
