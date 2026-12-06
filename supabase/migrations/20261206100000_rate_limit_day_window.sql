-- M4 (ADR 0050 decision 5): rate_limit_take allows windows up to 86,400 s, and keeps hits for a day.
-- It refused any window over 3,600 s (null, which the app reports as "Something went wrong") and
-- deleted hits older than 1 hour, so the two-factor rule (100 wrong codes per account per day)
-- could not be expressed. Windows of 1 to 86,400 s are accepted, and a hit is deleted after 1 day,
-- so a window of any allowed length sees all its hits. Everything else is unchanged from
-- 20261125000000_rate_limit_take.sql; the grants of the function stay as they were.

create or replace function public.rate_limit_take(
  p_key text,
  p_ip text,
  p_scopes text[],
  p_limits integer[],
  p_windows integer[]
) returns bigint[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer := cardinality(p_scopes);
  v_ip inet;
  v_who text;
  v_buckets text[];
  v_lock integer;
  v_ids bigint[];
  v_now timestamptz;
begin
  if not private.rate_limit_key_ok(p_key) then
    return null;
  end if;
  if v_n is null or v_n not between 1 and 10
     or cardinality(p_limits) is distinct from v_n or cardinality(p_windows) is distinct from v_n
     or array_position(p_scopes, null) is not null
     or array_position(p_limits, null) is not null or array_position(p_windows, null) is not null
     or exists (select 1 from unnest(p_scopes) s where char_length(s) > 120)
     or exists (select 1 from unnest(p_limits) l where l not between 1 and 1000)
     or exists (select 1 from unnest(p_windows) w where w not between 1 and 86400)
     or (select count(distinct s) from unnest(p_scopes) s) <> v_n then
    return null;
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'rate_limit_take needs read committed, not %', current_setting('transaction_isolation');
  end if;

  begin
    v_ip := p_ip::inet;
  exception when others then
    v_ip := null;
  end;
  -- A netmask in the value is dropped. An IPv4 address written as IPv6 (::ffff:a.b.c.d, as a
  -- dual-stack socket reports it, or the old ::a.b.c.d form) counts as that IPv4 address; as IPv6
  -- its /64 would be ::/64, one bucket for every such visitor. :: and ::1 stay IPv6.
  v_ip := host(v_ip)::inet;
  if v_ip <<= '::ffff:0:0/96'::inet then
    v_ip := '0.0.0.0'::inet + (v_ip - '::ffff:0.0.0.0'::inet);
  elsif v_ip <<= '::/96'::inet and v_ip > '::1'::inet then
    v_ip := '0.0.0.0'::inet + (v_ip - '::'::inet);
  end if;
  v_who := coalesce(
    case when family(v_ip) = 6 then network(set_masklen(v_ip, 64))::text else host(v_ip) end,
    'unknown');
  select array_agg(s || '|' || v_who order by i) into v_buckets
  from unnest(p_scopes) with ordinality as t (s, i);

  delete from private.rate_limit_hits
  where id in (
    select id from private.rate_limit_hits where at < now() - interval '1 day'
    for update skip locked);

  -- A hash collision only makes two buckets share a lock, which is still correct.
  for v_lock in select distinct hashtext(b) from unnest(v_buckets) b order by 1 loop
    perform pg_advisory_xact_lock(hashtext('porchlet.rate_limit'), v_lock);
  end loop;
  -- The time after the wait, not now() (the transaction's start): a call that waited for the
  -- lock must not record or count its hit as if it came earlier.
  v_now := clock_timestamp();

  if exists (
    select 1 from unnest(v_buckets, p_limits, p_windows) as r (bucket, lim, win)
    where (select count(*) from private.rate_limit_hits h -- nolock: counted under each bucket's advisory lock, which every insert for that bucket also holds (ADR 0022; db-race-check is the race test)
           where h.bucket = r.bucket and h.at > v_now - make_interval(secs => r.win)) >= r.lim
  ) then
    return '{}'::bigint[];
  end if;

  with ins as (
    insert into private.rate_limit_hits (bucket, at) select unnest(v_buckets), v_now returning id
  )
  select array_agg(id) into v_ids from ins;
  return v_ids;
end;
$$;
