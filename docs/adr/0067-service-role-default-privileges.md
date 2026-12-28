# 0067. service_role gets nothing by default

- Status: Accepted (2026-12-28, audit #269; spec #260 US9, D9). Finishes what [ADR 0063](0063-service-role-grants-explicit.md) left for later.

## Context

`service_role` is the role of the project's secret key. On the local stack Supabase's default privileges give it every right on each new table, sequence and function in `public`; on hosted projects (measured on porchlet-r6, ADR 0063) it gets no read or write on new tables. So code that reads a table with the secret key could pass CI and fail on every hosted project, which is what happened to the orphan script (#250). ADR 0063 fixed that one table and left the rest to a rule nobody checks.

## Decision

1. Migration `20261228110000_service_role_rights.sql` revokes the default privileges of `service_role` in `public` for what `postgres` creates, and every right it already has there, then grants back the one it needs: `select (object_path)` on `public.files`. In `private` it keeps execute on `valid_text` (ADR 0046) and nothing else. The app itself uses the secret key only for Auth and Storage (ADR 0005), so nothing in it changes.
2. `supabase/tests/database/269_service_role_rights.test.sql` lists everything `service_role` may do in `public` and `private`, and checks that a new table, view, sequence and function give it nothing. Its messages say what to do: grant the right in a migration and add it to the list, or revoke it. This is the first test written under the repeat-mistakes rule ([ADR 0065](0065-repeat-mistakes-become-checks.md)).
3. E2E setup that wrote `workspace_members` with the secret key now inserts the row as `postgres` (`addMember` in `e2e/support/workspaces.ts`).

## Options not taken

- **Give hosted projects the local defaults**: more power for a key that needs almost none.
- **Keep rule 2 of ADR 0063 on its own**: a rule with no check is how #250 happened.

## Consequences

- An operator who reads tables with the secret key over the REST API gets 403. Use SQL (the dashboard's editor or `psql`) instead.
- Supabase's own objects (`auth`, `storage`) keep their grants; Storage and Auth admin calls work as before.
