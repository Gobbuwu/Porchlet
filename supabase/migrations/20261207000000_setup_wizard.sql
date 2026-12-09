-- M5 issue #148, ADR 0056 decisions 1, 4 and 5, spec #147 D5, D6, D7: the setup wizard's database
-- side. Checked by supabase/tests/database/200_setup.test.sql and supabase/tests/race/200_setup.sh.
--
-- 1. public.setup_locked(): one boolean, true once private.instance.setup_completed_at is set.
--    Read by /setup on every request (anon and authenticated may execute it; it names no one).
-- 2. private.setup_store_key_hash(bytea): stores the SHA-256 of the server's RATE_LIMIT_KEY (the one
--    row of private.rate_limit_key). Exactly 32 bytes, else invalid-key-hash. Refuses after the lock.
-- 3. private.setup_claim_admin(email): makes a confirmed account the instance admin and locks setup
--    in one transaction, as scripts/dev/make-admin.sql does for the local stack.
-- Both private functions are owned by postgres and executable by no API role: the wizard runs them
-- through the Management API's query endpoint, which connects as postgres. Both take the instance
-- row's lock (`for update`), so two claims, or a claim and a key store, run one after the other and
-- the second sees the lock. A missing instance row counts as locked (fail closed).

create function public.setup_locked() returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select i.setup_completed_at is not null from private.instance i), true);
$$;

revoke all on function public.setup_locked() from public, anon, authenticated;
grant execute on function public.setup_locked() to anon, authenticated;

create function private.setup_store_key_hash(p_hash bytea) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_done timestamptz;
begin
  select i.setup_completed_at into v_done from private.instance i for update;
  if not found or v_done is not null then
    raise exception 'setup-locked' using errcode = 'P0001';
  end if;
  if p_hash is null or octet_length(p_hash) <> 32 then
    raise exception 'invalid-key-hash' using errcode = 'P0001';
  end if;
  insert into private.rate_limit_key (id, key_hash) values (true, p_hash)
    on conflict (id) do update set key_hash = excluded.key_hash;
end;
$$;

revoke all on function private.setup_store_key_hash(bytea) from public, anon, authenticated, service_role;

-- Refusals in this order: setup-locked, setup-incomplete (no key hash stored), account-not-found,
-- account-ambiguous (two accounts whose emails differ only in case: Supabase's uniqueness covers
-- the exact address), account-not-confirmed. A refusal rolls the call back, so nothing changes.
-- Lock order: the matching account rows first, then the instance row, as public.delete_account
-- takes them (the account, then private.instance for share), so the two can't deadlock. An account
-- that is deleted or banned counts as not found: it could never sign in as the admin.
create function private.setup_claim_admin(p_email text) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_ids uuid[];
  v_done timestamptz;
  v_confirmed timestamptz;
begin
  if coalesce((select i.setup_completed_at is not null from private.instance i), true) then -- nolock: an early refusal only; the instance row is locked and read again below
    raise exception 'setup-locked' using errcode = 'P0001';
  end if;
  v_ids := array(
    select u.id from auth.users u
     where lower(u.email) = v_email and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())
     order by u.id for update);
  select i.setup_completed_at into v_done from private.instance i for update;
  if not found or v_done is not null then
    raise exception 'setup-locked' using errcode = 'P0001';
  end if;
  if not exists (select 1 from private.rate_limit_key k for share) then
    raise exception 'setup-incomplete' using errcode = 'P0001';
  end if;
  if cardinality(v_ids) = 0 then
    raise exception 'account-not-found' using errcode = 'P0001';
  end if;
  if cardinality(v_ids) > 1 then
    raise exception 'account-ambiguous' using errcode = 'P0001';
  end if;
  select u.email_confirmed_at into v_confirmed from auth.users u where u.id = v_ids[1] for update;
  if v_confirmed is null then
    raise exception 'account-not-confirmed' using errcode = 'P0001';
  end if;
  update private.instance set admin_user_id = v_ids[1], setup_completed_at = now();
  return v_ids[1];
end;
$$;

revoke all on function private.setup_claim_admin(text) from public, anon, authenticated, service_role;
