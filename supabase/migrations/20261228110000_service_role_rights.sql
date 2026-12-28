-- service_role, the role of the project's secret key, holds only what a migration grants (#269,
-- ADR 0067). Supabase's default privileges give it different rights on the local stack (everything
-- on new public objects) and on hosted projects (no reads or writes), so code could pass CI and fail
-- hosted. The app uses the secret key for Auth and Storage only (src/lib/supabase/admin.ts); the
-- orphan-objects script reads one column (ADR 0063).
alter default privileges for role postgres in schema public revoke all on tables from service_role;
alter default privileges for role postgres in schema public revoke all on sequences from service_role;
alter default privileges for role postgres in schema public revoke execute on functions from service_role;

-- Revoking a table right also takes the column grants with it, so the script's one is made again.
revoke all on all tables in schema public from service_role;
revoke all on all sequences in schema public from service_role;
revoke execute on all functions in schema public from service_role;
grant select (object_path) on table public.files to service_role;
