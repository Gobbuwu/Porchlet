# 0063. service_role gets explicit grants for secret-key REST reads

- Status: Accepted (2026-12-28, M6 #250, found by R6 #206 AC3; DoD 1.0 item 1). [ADR 0067](0067-service-role-default-privileges.md) does the option left for later here.

## Context

The orphan-objects script (ADR 0057) reads `public.files.object_path` through PostgREST with the project's secret key, which runs as `service_role`. On porchlet-r6, a hosted project made on 2026-12-28, it stopped with `GET /rest/v1/files answered 403`. The `postgres` default privileges for new tables in `public` on hosted projects give `service_role` only `Dxtm`, so no SELECT, INSERT, UPDATE or DELETE. The measured `pg_default_acl` is `{postgres=arwdDxtm/postgres,service_role=Dxtm/postgres}`, and porchlet-test has the same grants on `public.files`. The local stack gives `service_role` every privilege, so the CI test passed while every hosted run would fail. The app's own secret-key use (`src/lib/supabase/admin.ts`) is Auth and Storage only, so it isn't affected.

## Decision

1. Migration `20261228000000_orphan_script_grant.sql` revokes every privilege on `public.files` from `service_role`, then grants `SELECT (object_path)`. That's the one column the script reads. Local and hosted now have the same grants, so `scripts/ci/orphan-objects/test-orphan-objects.sh` runs against the real grant.
2. Rule: any code that reads or writes a `public` or `private` table through the REST API with the secret key needs an explicit grant in a migration, with a pgTAP check. Supabase's default privileges differ between hosted and local and aren't something Porchlet controls.

## Options considered

- Revoke `service_role`'s default privileges on all public tables, so the local stack matches hosted everywhere. This catches the whole class in CI. But the E2E harness adds membership rows through REST with the local secret key (`e2e/owner-mfa-required.spec.ts`, `joinAsClient`). Those would need their own grants or a SQL path. Left for later; the rule in decision 2 covers new code.
- A `security definer` function for the script. That's more surface than one column grant.

## Consequences

The script works on hosted projects. `service_role` loses the TRUNCATE, REFERENCES and TRIGGER privileges on `public.files` that it had by default; Porchlet uses none of them.
