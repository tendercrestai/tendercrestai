-- 24-hour cache writes for the funder dossier (Dec 8, 2026):
-- ft_cache_put hardcodes a 1-hour expiry, which is right for the
-- Grants.gov feed but too short for USAspending history, which the
-- dossier caches per agency for 24 hours. Same ft_cache table, same
-- service-role-only grant; the caller passes the TTL in whole hours
-- (1 to 168). No new table is created.
-- NOT APPLIED by this PR: apply manually via the Supabase dashboard SQL
-- Editor. Until it is applied the dossier still works: the cache write
-- is best effort, so a missing function means fresh USAspending lookups
-- on every open, not a failed dossier.
create or replace function public.ft_cache_put_ttl(p_key text,p_body jsonb,p_hours integer) returns void language plpgsql security invoker set search_path='' as $$
begin
 if p_hours is null or p_hours<1 or p_hours>168 then raise exception 'Invalid cache TTL' using errcode='22023';end if;
 insert into public.ft_cache(key,body,expires_at) values(p_key,p_body,now()+make_interval(hours=>p_hours)) on conflict(key) do update set body=excluded.body,expires_at=excluded.expires_at;
end $$;
revoke all on function public.ft_cache_put_ttl(text,jsonb,integer) from public,anon,authenticated;
grant execute on function public.ft_cache_put_ttl(text,jsonb,integer) to service_role;
