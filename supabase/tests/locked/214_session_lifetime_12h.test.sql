-- M6 issue #214, spec #195 US19, D21 (ASVS 4.0.3 3.3.2 at L2): the absolute session lifetime is 12 hours.
--   * AC2: private.session_limits defaults to a 12-hour absolute lifetime (the idle timeout stays 2 hours,
--     ADR 0020), and a session started 13 hours ago is past its limit while one started 11 hours ago is
--     held to 12 hours, not 24.
-- Locked (ADR 0049): merged before the migration; #214's PR moves it to supabase/tests/database/ and
-- changes the 24-hour lines of 030_session_limits.test.sql with the owner's test-change-approved label.
-- Covers: private.session_limits
begin;
select plan(4);

select is((select absolute_lifetime from private.session_limits), interval '12 hours', 'absolute lifetime defaults to 12 hours');
select is((select idle_timeout from private.session_limits), interval '2 hours', 'idle timeout stays 2 hours');
select ok((select private.session_not_after(now() - interval '13 hours')) <= now(),
  'a session started 13 hours ago is past its limit');
select is((select private.session_not_after(now() - interval '11 hours')), now() + interval '1 hour',
  'a session started 11 hours ago may refresh until 12 hours after its start');

select * from finish();
rollback;
