-- Alert settings per saved search (Dec 9, 2026, E2E #14): a search can
-- be paused (no alert emails until resumed; the alert history is kept,
-- so resuming does not re-email old matches) and its frequency can be
-- daily or weekly. Weekly alerts go out on one weekday (0 Sunday to 6
-- Saturday). The daily runner reads these columns; the list function
-- returns the whole row, so no list/create change is needed.
alter table public.grant_saved_searches
 add column if not exists paused boolean not null default false,
 add column if not exists alert_frequency text not null default 'daily' check (alert_frequency in ('daily', 'weekly')),
 add column if not exists alert_weekday smallint check (alert_weekday between 0 and 6);

-- Update a search's alert settings. The row must belong to the
-- organization, and the caller must be an active member of it. The
-- keyword, filters and alert history are never touched by this edit.
create function public.pw_grant_saved_search_settings(p_id uuid, p_org uuid, p_user uuid, p_paused boolean, p_frequency text, p_weekday smallint)
returns public.grant_saved_searches language plpgsql security invoker set search_path = '' as $$
declare s public.grant_saved_searches;
begin
 perform public.kb_require(p_org, p_user, array['owner', 'reviewer', 'editor', 'viewer']);
 if p_paused is null then raise exception 'Pause must be true or false' using errcode = '22023'; end if;
 if p_frequency not in ('daily', 'weekly') then raise exception 'Choose daily or weekly alerts' using errcode = '22023'; end if;
 if p_frequency = 'weekly' and (p_weekday is null or p_weekday < 0 or p_weekday > 6) then raise exception 'Choose a weekday for weekly alerts' using errcode = '22023'; end if;
 if p_frequency = 'daily' then p_weekday := null; end if;
 update public.grant_saved_searches set paused = p_paused, alert_frequency = p_frequency, alert_weekday = p_weekday where id = p_id and org_id = p_org returning * into s;
 if not found then raise exception 'Saved search not found' using errcode = 'P0002'; end if;
 return s;
end $$;
revoke all on function public.pw_grant_saved_search_settings(uuid, uuid, uuid, boolean, text, smallint) from public, anon, authenticated;
grant execute on function public.pw_grant_saved_search_settings(uuid, uuid, uuid, boolean, text, smallint) to service_role;
