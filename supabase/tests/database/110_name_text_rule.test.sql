-- Issue #79, ADR 0046: the text rule (private.valid_text, ADR 0039) on the names people type and
-- on the invitation email. 006_text_columns checks the constraints' shape; this file checks their
-- bounds, that the old length-only checks are gone, and that each writer can still write: the
-- check runs as the writing role, so authenticated (profiles, workspaces and projects by grant)
-- needs execute on the rule, and the definer RPCs run it as their owner.
-- Covers: public.profiles, public.workspaces, public.projects, public.invitations
begin;
select plan(17);

-- A is the instance admin.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-00000000000a', 'a@example.test', now());
update private.instance set admin_user_id = '00000000-0000-4000-a000-00000000000a';

create temp table ids (name text primary key, id uuid);
grant select, insert on ids to authenticated;

-- The check constraints on one column, as Postgres writes them back, one per line in order.
create function pg_temp.checks_on(p_table regclass, p_column name) returns text
language sql as $$
  select string_agg(pg_get_constraintdef(c.oid), E'\n' order by pg_get_constraintdef(c.oid))
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
   where c.conrelid = p_table and c.contype = 'c' and a.attname = p_column
$$;

-- 1-4. Each column has the rule with its bounds, single line; the old length-only checks are gone
-- (the rule counts the same characters), and the invitation email keeps its lower-case check.
select is(pg_temp.checks_on('public.profiles', 'display_name'),
  'CHECK (private.valid_text(display_name, 0, 80, false))',
  'profiles.display_name: the rule, 0 to 80 characters (it starts empty), single line');
select is(pg_temp.checks_on('public.workspaces', 'name'),
  'CHECK (private.valid_text(name, 1, 80, false))',
  'workspaces.name: the rule, 1 to 80 characters, single line');
select is(pg_temp.checks_on('public.projects', 'name'),
  'CHECK (private.valid_text(name, 1, 120, false))',
  'projects.name: the rule, 1 to 120 characters, single line');
select is(pg_temp.checks_on('public.invitations', 'email'),
  'CHECK (((email = lower(email)) AND ((char_length(email) >= 3) AND (char_length(email) <= 254))))' || E'\n'
    || 'CHECK (private.valid_text(email, 3, 254, false))',
  'invitations.email: the rule, 3 to 254 characters, single line, beside the lower-case check');

-- 5-17. As A (authenticated): what passes the rule is written, what breaks it is refused with
-- 23514 (a check violation), never 42501 (a missing grant). U+202E is a bidi control.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000000a","role":"authenticated","aal":"aal2"}', true);

select lives_ok($$ update public.profiles set display_name = 'Ann' where id = (select auth.uid()) $$,
  'a member sets their own display name');
select is((select display_name from public.profiles where id = (select auth.uid())), 'Ann',
  'the display name was written');
select lives_ok($$ update public.profiles set display_name = '' where id = (select auth.uid()) $$,
  'a member clears their display name (it may be empty)');
select throws_ok($$ update public.profiles set display_name = 'A' || chr(8238) || 'nn' where id = (select auth.uid()) $$,
  '23514', null, 'a display name with a bidi control is refused');

select lives_ok($$ insert into ids select 'x', public.create_workspace('Studio') $$,
  'create_workspace writes a workspace name');
select throws_ok($$ select public.create_workspace('Stu' || chr(8238) || 'dio') $$,
  '23514', null, 'create_workspace refuses a name with a bidi control');
select lives_ok($$ update public.workspaces set name = 'Studio 2' where id = (select id from ids where name = 'x') $$,
  'the owner renames the workspace directly');
select throws_ok($$ update public.workspaces set name = ' Studio' where id = (select id from ids where name = 'x') $$,
  '23514', null, 'a workspace name that starts with a blank is refused');

select lives_ok($$ insert into public.projects (workspace_id, name) values ((select id from ids where name = 'x'), 'Website') $$,
  'the owner creates a project');
select throws_ok($$ insert into public.projects (workspace_id, name) values ((select id from ids where name = 'x'), 'Web' || E'\n' || 'site') $$,
  '23514', null, 'a project name with a line feed is refused (single line)');
select throws_ok($$ update public.projects set name = repeat('a', 121) where workspace_id = (select id from ids where name = 'x') $$,
  '23514', null, 'a project name of 121 characters is refused');

select lives_ok($$ select public.create_invitation((select id from ids where name = 'x'), 'c@example.test') $$,
  'create_invitation writes an email address');
select throws_ok($$ select public.create_invitation((select id from ids where name = 'x'), 'd' || chr(8238) || '@example.test') $$,
  '23514', null, 'create_invitation refuses an address with a bidi control');

reset role;
select * from finish();
rollback;
