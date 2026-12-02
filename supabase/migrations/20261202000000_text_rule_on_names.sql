-- M3 (issue #79, ADR 0046): the one text rule (private.valid_text, ADR 0039) on the text people
-- type that predates it: display names, workspace and project names, and invitation emails. Checked
-- by supabase/tests/database/110_name_text_rule.test.sql; 006_text_columns (ADR 0045) checks the
-- shape and no longer allowlists these columns.
--
-- Each column gets one plain, validated constraint (the shapes 006 accepts). The rule counts the
-- same characters as the length checks it replaces (char_length, code points) with the same bounds,
-- so those are dropped: one place holds each column's limits. The email keeps its own check
-- (lower case, 3 to 254), and create_invitation keeps its address pattern.
--
-- Existing rows: the constraints are added validated, so a database with a row the rule refuses
-- stops this migration with 23514 and changes nothing (it runs in one transaction). Measured
-- 2026-12-02: the local stack and porchlet-test have no rows in these tables (ADR 0046).

-- A check constraint runs its function as the writing role. authenticated writes profiles
-- (display_name), workspaces (name) and projects (insert, and update of name and status) directly,
-- so it needs execute on the rule, which reads no data and says only whether text passes.
-- workspaces and invitations are otherwise written by security definer functions (as postgres).
grant execute on function private.valid_text(text, integer, integer, boolean) to authenticated;

alter table public.profiles drop constraint profiles_display_name_check;
alter table public.profiles add constraint profiles_display_name_text
  check (private.valid_text(display_name, 0, 80, false));

alter table public.workspaces drop constraint workspaces_name_check;
alter table public.workspaces add constraint workspaces_name_text
  check (private.valid_text(name, 1, 80, false));

alter table public.projects drop constraint projects_name_check;
alter table public.projects add constraint projects_name_text
  check (private.valid_text(name, 1, 120, false));

alter table public.invitations add constraint invitations_email_text
  check (private.valid_text(email, 3, 254, false));
