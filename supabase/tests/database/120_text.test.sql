-- Text people type (ADR 0033 decision 9): the one rule, private.valid_text, on the M1 and
-- M2 names (written by the user, so the check runs as authenticated), its multi-line mode for
-- comments, private.clean_text and private.clean_name. File names and comments through the RPCs
-- are in 100_files and 110_approvals.
-- Covers: public.workspaces, public.projects, public.profiles
begin;
select plan(28);

-- A is the instance admin and owns X; C is a client of X.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-00000000000a', 'a@example.test', now()),
  ('00000000-0000-4000-a000-00000000000c', 'c@example.test', now());
update private.instance set admin_user_id = '00000000-0000-4000-a000-00000000000a';
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-0000000000f1', 'X', '00000000-0000-4000-a000-00000000000a');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-00000000000a', 'owner'),
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-00000000000c', 'client');
insert into public.projects (id, workspace_id, name) values
  ('00000000-0000-4000-d000-0000000000f1', '00000000-0000-4000-c000-0000000000f1', 'PX');

create function pg_temp.login(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.login(uuid) to authenticated;

-- 1-4. Workspace names, through create_workspace (it inserts as postgres: the check runs anyway).
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select lives_ok($$ select public.create_workspace('Studio Nørth – 2026 ✓') $$,
  'a workspace name of letters, numbers, punctuation and symbols is accepted');
select throws_ok($$ select public.create_workspace(' Studio') $$, '23514', null,
  'a workspace name starting with a space is refused');
select throws_ok($$ select public.create_workspace(e'Invoice‮fdp') $$, '23514', null,
  'a workspace name with a bidi override is refused');
select throws_ok($$ select public.create_workspace(e'Studio　') $$, '23514', null,
  'a workspace name ending in an ideographic space is refused');

-- 5-11. Project names, written by the owner through the API grants.
select lives_ok($$ insert into public.projects (workspace_id, name)
                   values ('00000000-0000-4000-c000-0000000000f1', 'Logo – v2') $$,
  'the owner adds a project with an ordinary name');
select throws_ok($$ insert into public.projects (workspace_id, name)
                    values ('00000000-0000-4000-c000-0000000000f1', e'Tab\tname') $$, '23514', null,
  'a project name with a tab is refused');
select throws_ok($$ insert into public.projects (workspace_id, name)
                    values ('00000000-0000-4000-c000-0000000000f1', e'Name\u061Cmark') $$, '23514', null,
  'a project name with a bidi control (the Arabic letter mark) is refused');
select lives_ok($$ insert into public.projects (workspace_id, name)
                   values ('00000000-0000-4000-c000-0000000000f1', e'Launch \u2764\uFE0F \U0001F469\u200D\U0001F3A8') $$,
  'a project name with emoji (a variation selector, a zero-width joiner) is accepted');
select throws_ok($$ insert into public.projects (workspace_id, name)
                    values ('00000000-0000-4000-c000-0000000000f1', e'\u200B\u200D\uFE0F') $$, '23514', null,
  'a project name of only invisible characters is refused');
select throws_ok($$ update public.projects set name = e'Renamed⠀'
                     where id = '00000000-0000-4000-d000-0000000000f1' $$, '23514', null,
  'renaming a project to a name ending in a blank Braille pattern is refused');
select lives_ok($$ update public.projects set name = 'Renamed'
                    where id = '00000000-0000-4000-d000-0000000000f1' $$,
  'renaming a project to an ordinary name works');

-- 12-16. Display names: empty (the default) is allowed, the rest follows the rule.
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select lives_ok($$ update public.profiles set display_name = 'Dung Lê'
                    where id = '00000000-0000-4000-a000-00000000000c' $$,
  'a user sets an ordinary display name');
select lives_ok($$ update public.profiles set display_name = ''
                    where id = '00000000-0000-4000-a000-00000000000c' $$,
  'a user clears their display name (empty is the default)');
select throws_ok($$ update public.profiles set display_name = e'Name\n'
                     where id = '00000000-0000-4000-a000-00000000000c' $$, '23514', null,
  'a display name with a line break is refused');
select throws_ok($$ update public.profiles set display_name = e' '
                     where id = '00000000-0000-4000-a000-00000000000c' $$, '23514', null,
  'a display name of only a no-break space is refused');
reset role;
set local role service_role;
select lives_ok($$ update public.profiles set display_name = 'Set by the server'
                    where id = '00000000-0000-4000-a000-00000000000c' $$,
  'the secret-key role can write a checked column too (the check runs as the writing role)');
reset role;

-- 17-18. A new account's profile starts valid (display_name '' from handle_new_user), and the name
-- constraints are validated (added to tables that already had rows, not as NOT VALID).
insert into auth.users (id, email, email_confirmed_at)
values ('00000000-0000-4000-a000-0000000000e1', 'e1@example.test', now());
select is((select display_name from public.profiles where id = '00000000-0000-4000-a000-0000000000e1'), '',
  'a new account gets an empty display name, which the rule accepts');
select is(
  (select string_agg(conrelid::regclass::text || '.' || conname, ' ' order by conname) from pg_constraint
    where conname in ('workspaces_name_text', 'projects_name_text', 'profiles_display_name_text') and convalidated),
  'profiles.profiles_display_name_text projects.projects_name_text workspaces.workspaces_name_text',
  'the three name constraints exist and were checked against the rows already there');

-- 19-23. Multi-line mode: the same characters as one-line text, plus line feeds between lines.
select is_empty(
  $$ select c from generate_series(1, 1114111) c
      where c not between 55296 and 57343 and c <> 10
        and private.valid_text('a' || chr(c) || 'b', 1, 200, false)
            is distinct from private.valid_text('a' || chr(c) || 'b', 1, 200, true) $$,
  'multi-line text accepts and refuses every code point but U+000A exactly as one-line text does');
select ok(private.valid_text(e'Line one\n\nLine three', 1, 2000, true) and not private.valid_text(e'a\nb', 1, 2000, false),
  'a line feed is allowed inside multi-line text only');
select ok(not private.valid_text(e'\nLine', 1, 2000, true) and not private.valid_text(e'Line\n', 1, 2000, true),
  'multi-line text may not start or end with a line feed');
select ok(not private.valid_text(e'a\rb', 1, 2000, true) and not private.valid_text(e'a b', 1, 2000, true),
  'a carriage return or line separator is refused even in multi-line text');
select ok(private.valid_text(e'a\n b', 1, 2000, true),
  'a line may start with a space inside multi-line text');

-- 24-28. clean_text: line ends become LF, blanks trimmed at both ends only; clean_name.
select is(private.clean_text(e'\r\n\t 　Line one\r\nLine two\rLine three ⠀ \u0085'),
  e'Line one\nLine two\nLine three', 'clean_text turns CRLF and CR into LF and trims blanks at both ends');
select is(private.clean_text(e'a  \t b'), e'a  \t b', 'clean_text leaves blanks inside the text alone');
select is(private.clean_text(e'  ⠀\n\r\t'), '', 'clean_text turns all-blank text into an empty string');
select ok(not private.valid_text(private.clean_text(e'ok\u202Eok '), 1, 2000, true),
  'clean_text does not remove a bidi control inside the text: the rule still refuses it');
select is(private.clean_name(e' \u202EInvoice\tfdp\u2066\u3000'), 'Invoice fdp',
  'clean_name (for names stored before the rule) turns a tab into a space, removes the other refused characters and trims blank ends');

select * from finish();
rollback;
