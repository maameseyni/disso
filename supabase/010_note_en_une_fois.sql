-- Disso : ajouter une note en une seule opération, pour que deux notes simultanées ne se perdent pas.
create or replace function public.add_rating(p_uid uuid, p_stars integer, p_judged boolean)
returns table (count integer, sum integer, judged integer)
language sql
security definer
set search_path = public
as $$
  insert into listener_ratings as r (user_id, count, sum, judged)
  values (p_uid, 1, p_stars, p_judged::int)
  on conflict (user_id) do update set
    count = r.count + 1,
    sum = r.sum + excluded.sum,
    judged = r.judged + excluded.judged
  returning r.count, r.sum, r.judged;
$$;
revoke all on function public.add_rating(uuid, integer, boolean) from public, anon, authenticated;
grant execute on function public.add_rating(uuid, integer, boolean) to service_role;
