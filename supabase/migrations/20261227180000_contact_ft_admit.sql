-- Dec 27, 2026 E2E audit: the contact form's DB-backed daily cap has been
-- dead since Nov 19. The 'contact' kind was added by
-- 20261114190000_ft_admit_contact_kind.sql, then dropped from the allowlist
-- by the later ft_admit replacements (grants/bonfire, webs, socrata/dc-pass,
-- grants-dossier, proposal-share), each of which rebuilt the list without it.
-- ft_admit raised 'Invalid tool admission' for every contact message and
-- contact-email.js fell back to its in-memory throttle only, so the daily
-- cap (20 per IP, 100 global) silently did not exist.
-- This restores 'contact' on top of the latest definition
-- (20261209000000_proposal_share_track_price.sql). Only the allowlist
-- changes; admission logic is identical. Additive and idempotent: safe to
-- apply more than once, and until it is applied the contact form keeps
-- working on the in-memory limit, as before.
create or replace function public.ft_admit(p_ip text,p_kind text,p_limit integer,p_global integer) returns void language plpgsql security invoker set search_path='' as $$
declare d date:=(now() at time zone 'UTC')::date;a integer;b integer;
begin
 if p_kind not in ('shred','email','event','sam','ai','nyc','contact','grants','bonfire','webs','socrata','dc-pass','grants-dossier','proposal-share') or p_limit<1 or p_global<1 then raise exception 'Invalid tool admission' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('ft:'||d::text||':'||p_kind,0));
 select n into a from public.ft_rates where day=d and kind=p_kind and key=p_ip;
 select n into b from public.ft_rates where day=d and kind=p_kind and key='global';
 if coalesce(a,0)>=p_limit or coalesce(b,0)>=p_global then raise exception 'Free tool limit reached. Try again after the UTC daily reset or explore a trial.' using errcode='P0001';end if;
 insert into public.ft_rates values(d,p_kind,p_ip,1) on conflict(day,kind,key) do update set n=ft_rates.n+1;
 insert into public.ft_rates values(d,p_kind,'global',1) on conflict(day,kind,key) do update set n=ft_rates.n+1;
end $$;

revoke all on function public.ft_admit(text,text,integer,integer) from public,anon,authenticated;
grant execute on function public.ft_admit(text,text,integer,integer) to service_role;

-- Refund one admission (same audit): the free shredder now admits before
-- parsing uploaded content, so an over-quota request is rejected without
-- burning CPU on extraction. When a later step fails (unparseable upload,
-- job insert failure), the server releases the admission so the visitor's
-- daily quota is not burned by a failure that produced no result. Counts
-- floor at zero and only the service role can call this, so a client cannot
-- mint quota. Until this migration is applied the release call fails and
-- the server treats that as best-effort (quota stays consumed, as today).
create or replace function public.ft_release(p_ip text,p_kind text) returns void language plpgsql security invoker set search_path='' as $$
declare d date:=(now() at time zone 'UTC')::date;
begin
 if p_kind not in ('shred','email','event','sam','ai','nyc','contact','grants','bonfire','webs','socrata','dc-pass','grants-dossier','proposal-share') then raise exception 'Invalid tool admission' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('ft:'||d::text||':'||p_kind,0));
 update public.ft_rates set n=greatest(n-1,0) where day=d and kind=p_kind and key in (p_ip,'global');
end $$;

revoke all on function public.ft_release(text,text) from public,anon,authenticated;
grant execute on function public.ft_release(text,text) to service_role;
