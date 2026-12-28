-- Annual grant plans in authenticated checkout (Dec 27, 2026 follow-up to
-- the E2E audit): annual Grant Starter/Plus/Pro now route through the
-- in-app checkout like monthly, so the webhook receives
-- tendercrest_user_id metadata and binds the plan to the account instead
-- of relying on email matching from a Payment Link. Widen the
-- cc_checkouts plan check and cc_begin_checkout to the nine plans.
-- Plan-switch supersede semantics from 20261112094500 are unchanged.
-- Apply in the Supabase dashboard SQL Editor (prod project
-- vfdwaqgfepvoujprtuww) after merge, before annual checkout is used.
begin;
alter table public.cc_checkouts drop constraint if exists cc_checkouts_plan_check;
alter table public.cc_checkouts add constraint cc_checkouts_plan_check check(plan in ('pro','growth','enterprise','grant-starter','grant-plus','grant-pro','grant-starter-annual','grant-plus-annual','grant-pro-annual'));
create or replace function public.cc_begin_checkout(p_user uuid,p_key uuid,p_plan text) returns jsonb language plpgsql security invoker set search_path='' as $$
declare c public.cc_checkouts;
begin
 if p_plan not in ('pro','growth','enterprise','grant-starter','grant-plus','grant-pro','grant-starter-annual','grant-plus-annual','grant-pro-annual') then raise exception 'Invalid checkout plan' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('checkout:'||p_user::text,0));
 select * into c from public.cc_checkouts where user_id=p_user for update;
 if found and c.expires_at>now() and c.state<>'Failed' and c.plan=p_plan then
  return to_jsonb(c);
 end if;
 insert into public.cc_checkouts(user_id,request_key,plan,state,expires_at) values(p_user,p_key,p_plan,'Pending',now()+interval '31 minutes') on conflict(user_id) do update set request_key=excluded.request_key,plan=excluded.plan,state='Pending',url=null,provider_id=null,expires_at=excluded.expires_at,updated_at=now() returning * into c;
 return to_jsonb(c);
end$$;
commit;
