-- Dec 27, 2026 audit: Grant Starter quota is 1 and Grant Pro quota is
-- 15 (netlify/functions/lib/credits.js QUOTAS), but reserve_proposal_credit
-- only accepted the RFP quotas (5,20,60). Every emailed-draft submission
-- from a Grant Starter or Grant Pro account raised 'Invalid credit
-- reservation' and returned 503. Widen the accepted quotas to every
-- plan allowance. Apply in the Supabase dashboard SQL Editor (prod
-- project vfdwaqgfepvoujprtuww) after merge; function body otherwise
-- identical to 20261013073847.

create or replace function public.reserve_proposal_credit(
  p_submission_id uuid, p_user_id uuid, p_company_id text,
  p_period_start timestamptz, p_period_end timestamptz,
  p_quota integer, p_legacy_used integer
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  held public.proposal_credit_reservations;
  used integer;
  reserved_time timestamptz;
begin
  if p_submission_id is null or p_user_id is null or p_company_id is null
    or p_period_start is null or p_period_end is null
    or p_quota is null or p_legacy_used is null
    or p_company_id !~ '^rec[A-Za-z0-9]+$' or p_quota not in (1,5,15,20,60)
    or p_legacy_used < 0 or p_period_end <= p_period_start then
    raise exception 'Invalid credit reservation';
  end if;
  -- Serialize all submissions for this company, including different UUIDs.
  perform pg_advisory_xact_lock(hashtextextended(p_company_id, 0));
  reserved_time := clock_timestamp();
  if reserved_time < p_period_start or reserved_time >= p_period_end then
    return jsonb_build_object('code', 'period_expired');
  end if;
  if not exists (select 1 from public.rfp_submissions
      where id = p_submission_id and user_id = p_user_id and status = 'processing') then
    raise exception 'Submission must be owned and claimed before reserving';
  end if;
  select * into held from public.proposal_credit_reservations where submission_id = p_submission_id for update;
  if found then
    if held.company_id <> p_company_id or held.user_id <> p_user_id then
      raise exception 'Credit ownership conflict';
    end if;
    if held.status <> 'released' then
      return jsonb_build_object('code', 'already_held');
    end if;
  end if;
  select count(*) into used from public.proposal_credit_reservations
    where company_id = p_company_id and status <> 'released'
      and reserved_at >= p_period_start and reserved_at < p_period_end;
  if used + p_legacy_used >= p_quota then
    return jsonb_build_object('code', 'quota_exceeded');
  end if;
  insert into public.proposal_credit_reservations
    (submission_id, user_id, company_id, period_start, period_end, reserved_at, status)
    values (p_submission_id, p_user_id, p_company_id, p_period_start, p_period_end, reserved_time, 'reserved')
  on conflict (submission_id) do update set
    period_start = excluded.period_start, period_end = excluded.period_end,
    reserved_at = excluded.reserved_at, status = 'reserved', record_id = null;
  return jsonb_build_object('code', 'reserved');
end $$;


revoke execute on function public.reserve_proposal_credit(uuid,uuid,text,timestamptz,timestamptz,integer,integer) from public,anon,authenticated;
grant execute on function public.reserve_proposal_credit(uuid,uuid,text,timestamptz,timestamptz,integer,integer) to service_role;
