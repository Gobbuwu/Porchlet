-- M5 issue #148, ADR 0056 decisions 1, 4 and 5, spec #147 D5, D6, D7, US5, US6, T1: the setup
-- functions and the lock in the database, seen as postgres (the query endpoint's role) and from
-- the API roles.
--   * AC1 (D7): public.setup_locked() returns one boolean, false until a claim, true after; anon and
--     authenticated may execute it; it is security definer.
--   * AC2 (D6): private.setup_claim_admin(email) refuses with P0001 and the exact key
--     setup-incomplete (no key hash stored), account-not-found, account-ambiguous (two accounts whose
--     emails differ only in case), account-not-confirmed, and setup-locked (after a claim); a
--     refusal changes nothing.
--   * AC3 (D6): one successful claim returns the admin's id and sets admin_user_id and
--     setup_completed_at together; the email is matched trimmed and case-folded.
--   * AC4 (D5): private.setup_store_key_hash(bytea) accepts exactly 32 bytes (anything else,
--     including null, raises P0001 invalid-key-hash), replaces the stored hash (one row, the table
--     private.rate_limit_key_ok reads), and raises setup-locked after the claim.
--   * AC5 (T1): the two private functions are owned by postgres and anon, authenticated and
--     service_role (and PUBLIC) can't execute them.
-- Key choice: a hash that is not 32 bytes raises P0001 with the message invalid-key-hash (the
-- issue names no key for it).
-- Locked (ADR 0049): merged before the migration; #148's PR moves it to supabase/tests/database/
-- unchanged. The race row (AC6) is in supabase/tests/locked/race/200_setup.sh.
-- Covers: private.instance, private.rate_limit_key
begin;
select plan(55);

-- A fresh instance: no admin, not set up, no key hash (rolled back at the end).
update private.instance set admin_user_id = null, setup_completed_at = null;
delete from private.rate_limit_key;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-000000002001', 'adm@example.test', now()),
  ('00000000-0000-4000-a000-000000002002', 'other@example.test', now()),
  ('00000000-0000-4000-a000-000000002003', 'new@example.test', null),
  ('00000000-0000-4000-a000-000000002004', 'Dup@Example.test', now()),
  ('00000000-0000-4000-a000-000000002005', 'dup@example.test', now());

-- ---- The functions exist, with these types and owners ----
select has_function('public', 'setup_locked', array[]::name[], 'public.setup_locked() exists');
select has_function('private', 'setup_store_key_hash', array['bytea'], 'private.setup_store_key_hash(bytea) exists');
select has_function('private', 'setup_claim_admin', array['text'], 'private.setup_claim_admin(text) exists');
select function_returns('public', 'setup_locked', array[]::name[], 'boolean', 'setup_locked() returns boolean');
select function_returns('private', 'setup_store_key_hash', array['bytea'], 'void', 'setup_store_key_hash(bytea) returns void');
select function_returns('private', 'setup_claim_admin', array['text'], 'uuid', 'setup_claim_admin(text) returns uuid');
select is_definer('public', 'setup_locked', array[]::name[], 'setup_locked() is security definer');
select function_owner_is('private', 'setup_store_key_hash', array['bytea'], 'postgres', 'setup_store_key_hash is owned by postgres');
select function_owner_is('private', 'setup_claim_admin', array['text'], 'postgres', 'setup_claim_admin is owned by postgres');

-- ---- AC5: no API role can execute the private functions ----
select is(
  (select string_agg(r || ':' || f, ', ' order by r, f)
     from unnest(array['anon', 'authenticated', 'service_role']) r,
          unnest(array['private.setup_store_key_hash(bytea)', 'private.setup_claim_admin(text)']) f
    where has_function_privilege(r, f, 'execute')),
  null,
  'anon, authenticated and service_role can execute neither private function');
select is(
  (select count(*)::int from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.oid in ('private.setup_store_key_hash(bytea)'::regprocedure, 'private.setup_claim_admin(text)'::regprocedure)
      and a.privilege_type = 'EXECUTE' and a.grantee = 0),
  0,
  'PUBLIC can execute neither private function');
select is(
  (select string_agg(r, ', ' order by r)
     from unnest(array['anon', 'authenticated']) r
    where not has_function_privilege(r, 'public.setup_locked()', 'execute')),
  null,
  'anon and authenticated can execute public.setup_locked()');

set local role anon;
select throws_ok($$ select private.setup_claim_admin('adm@example.test') $$, '42501', null, 'anon calling setup_claim_admin is refused');
select throws_ok($$ select private.setup_store_key_hash(decode(repeat('11', 32), 'hex')) $$, '42501', null, 'anon calling setup_store_key_hash is refused');
set local role authenticated;
select throws_ok($$ select private.setup_claim_admin('adm@example.test') $$, '42501', null, 'authenticated calling setup_claim_admin is refused');
select throws_ok($$ select private.setup_store_key_hash(decode(repeat('11', 32), 'hex')) $$, '42501', null, 'authenticated calling setup_store_key_hash is refused');
set local role service_role;
select throws_ok($$ select private.setup_claim_admin('adm@example.test') $$, '42501', null, 'service_role calling setup_claim_admin is refused');
select throws_ok($$ select private.setup_store_key_hash(decode(repeat('11', 32), 'hex')) $$, '42501', null, 'service_role calling setup_store_key_hash is refused');
reset role;

-- ---- AC1: not locked on a fresh instance, for postgres and for both API roles ----
select is(public.setup_locked(), false, 'setup_locked() is false before any claim');
set local role anon;
select is(public.setup_locked(), false, 'anon sees setup_locked() = false before any claim');
set local role authenticated;
select is(public.setup_locked(), false, 'authenticated sees setup_locked() = false before any claim');
reset role;
select is((select count(*)::int from public.setup_locked()), 1, 'setup_locked() returns exactly one row');

-- ---- AC2: the claim refuses before the key hash is stored ----
select throws_ok($$ select private.setup_claim_admin('adm@example.test') $$, 'P0001', 'setup-incomplete',
  'claim with no key hash stored: setup-incomplete');
select is((select admin_user_id is null and setup_completed_at is null from private.instance), true,
  'setup-incomplete changed nothing');

-- ---- AC4: store_key_hash ----
select lives_ok($$ select private.setup_store_key_hash(decode(repeat('11', 32), 'hex')) $$, 'a 32-byte hash is accepted');
select is((select count(*)::int from private.rate_limit_key), 1, 'one key hash row after the first store');
select is((select encode(key_hash, 'hex') from private.rate_limit_key), repeat('11', 32), 'the stored hash is the one given');
select lives_ok($$ select private.setup_store_key_hash(extensions.digest('porchlet-setup-test-key-0123456789abcdef', 'sha256')) $$,
  'a second 32-byte hash is accepted');
select is((select count(*)::int from private.rate_limit_key), 1, 'storing again replaces the hash: still one row');
select is(private.rate_limit_key_ok('porchlet-setup-test-key-0123456789abcdef'), true,
  'the replaced hash is the one the rate limiter checks');
select is(private.rate_limit_key_ok('some other key'), false, 'the old hash is gone');
select throws_ok($$ select private.setup_store_key_hash(decode(repeat('22', 31), 'hex')) $$, 'P0001', 'invalid-key-hash', '31 bytes: invalid-key-hash');
select throws_ok($$ select private.setup_store_key_hash(decode(repeat('22', 33), 'hex')) $$, 'P0001', 'invalid-key-hash', '33 bytes: invalid-key-hash');
select throws_ok($$ select private.setup_store_key_hash(''::bytea) $$, 'P0001', 'invalid-key-hash', 'empty: invalid-key-hash');
select throws_ok($$ select private.setup_store_key_hash(null) $$, 'P0001', 'invalid-key-hash', 'null: invalid-key-hash');
select is(private.rate_limit_key_ok('porchlet-setup-test-key-0123456789abcdef'), true, 'refused stores left the stored hash alone');
select is((select admin_user_id is null and setup_completed_at is null from private.instance), true, 'storing a hash does not lock setup');
select is(public.setup_locked(), false, 'setup_locked() is still false with a key hash stored');

-- ---- AC2: the other refusals, each leaving the instance unchanged ----
select throws_ok($$ select private.setup_claim_admin('nobody@example.test') $$, 'P0001', 'account-not-found', 'no such account: account-not-found');
select throws_ok($$ select private.setup_claim_admin('   ') $$, 'P0001', 'account-not-found', 'a blank email: account-not-found');
select throws_ok($$ select private.setup_claim_admin(' DUP@example.test ') $$, 'P0001', 'account-ambiguous', 'two accounts match: account-ambiguous');
select throws_ok($$ select private.setup_claim_admin('new@example.test') $$, 'P0001', 'account-not-confirmed', 'email not confirmed: account-not-confirmed');
select is((select admin_user_id is null and setup_completed_at is null from private.instance), true, 'the refusals changed nothing');
select is(public.setup_locked(), false, 'setup_locked() is still false after the refusals');

-- ---- AC3: one claim sets the admin and the lock together; email trimmed and case-folded ----
select is(private.setup_claim_admin('  ADM@Example.TEST  '), '00000000-0000-4000-a000-000000002001'::uuid,
  'claim returns the admin''s id (email matched trimmed and case-folded)');
select is((select admin_user_id from private.instance), '00000000-0000-4000-a000-000000002001'::uuid, 'admin_user_id is set');
select is((select setup_completed_at is not null and setup_completed_at between now() - interval '1 minute' and now() from private.instance), true,
  'setup_completed_at is set to now() in the same call');

-- ---- AC1: locked after the claim ----
select is(public.setup_locked(), true, 'setup_locked() is true after the claim');
set local role anon;
select is(public.setup_locked(), true, 'anon sees setup_locked() = true');
set local role authenticated;
select is(public.setup_locked(), true, 'authenticated sees setup_locked() = true');
reset role;

-- ---- AC2 and AC4: the lock holds ----
select throws_ok($$ select private.setup_claim_admin('other@example.test') $$, 'P0001', 'setup-locked', 'a second claim for another account: setup-locked');
select throws_ok($$ select private.setup_claim_admin('adm@example.test') $$, 'P0001', 'setup-locked', 'a second claim for the same account: setup-locked');
select throws_ok($$ select private.setup_store_key_hash(decode(repeat('33', 32), 'hex')) $$, 'P0001', 'setup-locked', 'storing a key hash after the lock: setup-locked');
select is(private.rate_limit_key_ok('porchlet-setup-test-key-0123456789abcdef'), true, 'the stored hash is unchanged after the lock');
select is((select admin_user_id from private.instance), '00000000-0000-4000-a000-000000002001'::uuid, 'the admin is unchanged after the refused claims');

select * from finish();
rollback;
