-- Turn off one user's two-factor sign-in (ADR 0050 decision 7, issue #113).
--
-- For an operator who has already checked the user's identity out of band (ASVS 2.5.7); see
-- docs/operations.md. Run as the `postgres` role of the project's database:
--
--   psql "$DATABASE_URL" -v user_id=<the user's uuid> -f scripts/ops/reset-2fa.sql
--
-- It deletes every row of auth.mfa_factors that belongs to that one user, whatever its status or
-- type (their challenges go with them by cascade), and prints how many factors it deleted. The
-- account, its password, its sessions and every other user are untouched. It stops before
-- deleting anything if user_id is missing or not a uuid. Running it again prints 0.
\set ON_ERROR_STOP on
\if :{?user_id}
\else
  \echo 'reset-2fa: set the user with -v user_id=<uuid>'
  \quit 3
\endif

begin;

with deleted as (
  delete from auth.mfa_factors where user_id = :'user_id'::uuid returning 1
)
select count(*) as factors_deleted from deleted;

commit;
