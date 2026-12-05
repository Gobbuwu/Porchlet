-- Issue #55: planted case constraint-workspace-members-role survived the whole suite. The role
-- column's own check (owner or client) stands behind every function that sets a role, and no test
-- wrote another role as the table owner. Passes on main; it is here to fail when the check goes.
begin;
select plan(2);

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-0000000000b1', 'role-owner@example.test', now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-0000000000b1', 'Role check', '00000000-0000-4000-a000-0000000000b1');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-0000000000b1', '00000000-0000-4000-a000-0000000000b1', 'owner');

select throws_ok(
  $$ update public.workspace_members set role = 'admin'
      where user_id = '00000000-0000-4000-a000-0000000000b1' $$,
  '23514', null, 'a membership can''t take a role other than owner or client (update, as the table owner)');
select throws_ok(
  $$ update public.workspace_members set role = null
      where user_id = '00000000-0000-4000-a000-0000000000b1' $$,
  '23502', null, 'a membership can''t have no role');

select * from finish();
rollback;
