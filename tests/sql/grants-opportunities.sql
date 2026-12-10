-- Grants feed admission (Dec 9, 2026 fix): the grants budget is 50 per
-- IP per UTC day (500 shared), and admissions are keyed by UTC date, so
-- a full day D never counts against day D+1 — the feed resets at UTC
-- midnight (4:00 PM PST). A rejected admission must not increment the
-- counter. Run with scripts/test-grants-feed-sql.sh (local Postgres
-- container); it is not part of `npm test`, which runs only node suites.
select public.ft_admit('grants-fixture-ip','grants',50,50);
select public.ft_test((select n=1 from public.ft_rates where day=(now() at time zone 'UTC')::date and kind='grants' and key='grants-fixture-ip'),'Grants admission counted once for today');
-- Simulate a full yesterday: 50 admissions already recorded for day D-1.
insert into public.ft_rates(day,kind,key,n) values((now() at time zone 'UTC')::date - 1,'grants','grants-fixture-ip',50);
select public.ft_admit('grants-fixture-ip','grants',50,500);
select public.ft_test((select n=2 from public.ft_rates where day=(now() at time zone 'UTC')::date and kind='grants' and key='grants-fixture-ip'),'Yesterday at the limit does not block today');
select public.ft_test((select n=50 from public.ft_rates where day=(now() at time zone 'UTC')::date - 1 and kind='grants' and key='grants-fixture-ip'),'Yesterday row untouched by today');
-- Fill today to the 50 cap, then the next admission must be rejected
-- and must not increment the counter.
do $$begin for i in 3..50 loop perform public.ft_admit('grants-fixture-ip','grants',50,500);end loop;end$$;
do $$begin begin perform public.ft_admit('grants-fixture-ip','grants',50,500);raise exception 'Grants limit was not enforced';exception when raise_exception then if SQLERRM not like 'Free tool limit%'then raise;end if;end;end$$;
select public.ft_test((select n=50 from public.ft_rates where day=(now() at time zone 'UTC')::date and kind='grants' and key='grants-fixture-ip'),'Rejected grants request does not increment quota');
select 'Grants admission checks passed' as result;
