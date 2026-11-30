-- Approvals: the table, its policy and grants, and set_approval (clients only, deliverables only,
-- one current decision per client per file).
-- Covers: public.approvals
begin;
select plan(42);

-- A owns X; C and G are clients of X; B owns Y; D is a client of Y; E belongs to nothing.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-00000000000a', 'a@example.test', now()),
  ('00000000-0000-4000-a000-00000000000b', 'b@example.test', now()),
  ('00000000-0000-4000-a000-00000000000c', 'c@example.test', now()),
  ('00000000-0000-4000-a000-00000000000d', 'd@example.test', now()),
  ('00000000-0000-4000-a000-00000000000e', 'e@example.test', now()),
  ('00000000-0000-4000-a000-0000000000c2', 'g@example.test', now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-0000000000f1', 'X', '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-c000-0000000000f2', 'Y', '00000000-0000-4000-a000-00000000000b');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-00000000000a', 'owner'),
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-00000000000c', 'client'),
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-0000000000c2', 'client'),
  ('00000000-0000-4000-c000-0000000000f2', '00000000-0000-4000-a000-00000000000b', 'owner'),
  ('00000000-0000-4000-c000-0000000000f2', '00000000-0000-4000-a000-00000000000d', 'client');
insert into public.projects (id, workspace_id, name) values
  ('00000000-0000-4000-d000-0000000000f1', '00000000-0000-4000-c000-0000000000f1', 'PX'),
  ('00000000-0000-4000-d000-0000000000f2', '00000000-0000-4000-c000-0000000000f2', 'PY');
-- F1: A's deliverable in X; F2: C's own upload in X; F3: B's deliverable in Y. Rows are made
-- directly here (register_file is tested in 100_files.test.sql).
insert into public.files (id, workspace_id, project_id, object_path, object_id, file_name, size_bytes, kind, uploaded_by) values
  ('00000000-0000-4000-e000-0000000000f1', '00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1',
   '00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f1/00000000-0000-4000-e000-0000000000f1',
   gen_random_uuid(), 'design.pdf', 1, 'deliverable', '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-e000-0000000000f2', '00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1',
   '00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f1/00000000-0000-4000-e000-0000000000f2',
   gen_random_uuid(), 'brief.pdf', 1, 'client_upload', '00000000-0000-4000-a000-00000000000c'),
  ('00000000-0000-4000-e000-0000000000f3', '00000000-0000-4000-c000-0000000000f2', '00000000-0000-4000-d000-0000000000f2',
   '00000000-0000-4000-c000-0000000000f2/00000000-0000-4000-d000-0000000000f2/00000000-0000-4000-e000-0000000000f3',
   gen_random_uuid(), 'y.pdf', 1, 'deliverable', '00000000-0000-4000-a000-00000000000b');

create function pg_temp.login(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
    case when p is null then '{"role":"authenticated"}'
         else json_build_object('sub', p, 'role', 'authenticated')::text end, true);
$$;
grant execute on function pg_temp.login(uuid) to authenticated;

-- Shape, policies, grants ---------------------------------------------------------------------------
select has_table('public', 'approvals', 'public.approvals exists');
select col_is_pk('public', 'approvals', array['file_id', 'user_id'], 'approvals is keyed by (file_id, user_id)');
select ok((select relrowsecurity from pg_class where oid = 'public.approvals'::regclass), 'RLS is on for approvals');
select results_eq(
  $$ select p.polname::text || ':' || p.polcmd::text || ':' || p.polpermissive::text || ':'
            || array_to_string(array(select r::regrole::text from unnest(p.polroles) r), ',') collate "default"
       from pg_policy p where p.polrelid = 'public.approvals'::regclass order by 1 $$,
  $$ values ('approvals_select_member:r:true:authenticated') $$,
  'approvals has exactly one policy: select for authenticated');
select results_eq(
  $$ select p.priv collate "default" from (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                                       ('REFERENCES'), ('TRIGGER')) p (priv)
      where has_table_privilege('authenticated', 'public.approvals', p.priv) order by 1 $$,
  $$ values ('SELECT') $$, 'authenticated has table-level SELECT on approvals only');
select ok(not has_any_column_privilege('authenticated', 'public.approvals', 'insert,update,references'),
  'authenticated may insert or update no approvals column');
select ok(not has_any_column_privilege('anon', 'public.approvals', 'select,insert,update,references'),
  'anon has no privileges on approvals');

-- set_approval ----------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select lives_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'changes_requested', '  Bigger logo  ') $$,
  'client C requests changes on A''s deliverable');
select lives_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'approved', '') $$,
  'C then approves it');
reset role;
select results_eq(
  $$ select user_id, decision, comment from public.approvals where file_id = '00000000-0000-4000-e000-0000000000f1' $$,
  $$ values ('00000000-0000-4000-a000-00000000000c'::uuid, 'approved'::text, null::text) $$,
  'one row for C, holding the latest decision; an empty comment is stored as none');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select lives_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'changes_requested', '  Bigger logo  ') $$,
  'client G records their own decision on the same file');
reset role;
select is((select comment from public.approvals where user_id = '00000000-0000-4000-a000-0000000000c2'), 'Bigger logo',
  'the comment is stored trimmed');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select lives_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'changes_requested', repeat('x', 2000) || '   ') $$,
  'a 2000-character comment with trailing spaces fits (the length is checked after trimming)');
reset role;
select is((select count(*)::int from public.approvals), 2, 'two clients, two rows');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'approved', null) $$,
  '42501', 'not_allowed', 'owner A cannot approve for a client');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f2', 'approved', null) $$,
  'P0001', 'not_a_deliverable', 'a client upload cannot be approved');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f3', 'approved', null) $$,
  '42501', 'not_allowed', 'C cannot approve Y''s deliverable');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'maybe', null) $$,
  'P0001', 'invalid_decision', 'an unknown decision is refused');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', null, null) $$,
  'P0001', 'invalid_decision', 'a missing decision is refused');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'approved', repeat('x', 2001)) $$,
  'P0001', 'comment_too_long', 'a comment over 2000 characters is refused');
reset role;
-- Comments go through the shared text rule (ADR 0033 decision 9): clean_text, then valid_text.
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select lives_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'changes_requested',
  e'　\r\n Line one\r\nLine two\r\rLine four \n⠀') $$, 'a comment with CRLF and CR line ends and blank ends is accepted');
reset role;
select is((select comment from public.approvals where user_id = '00000000-0000-4000-a000-0000000000c2'),
  e'Line one\nLine two\n\nLine four',
  'it is stored with LF line ends and every kind of blank trimmed at both ends (not only spaces)');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select lives_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'approved', e'\n\t　⠀ \r\n') $$,
  'a comment of only blank characters is accepted');
reset role;
select is((select comment from public.approvals where user_id = '00000000-0000-4000-a000-0000000000c2'), null,
  'and stored as no comment');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'approved', e'Looks\tgood') $$,
  'P0001', 'invalid_comment', 'a tab inside a comment is refused (only line feeds between lines)');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'approved', e'ok ‮dcba') $$,
  'P0001', 'invalid_comment', 'a right-to-left override in a comment is refused');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'approved', e'ok\u2028ok') $$,
  'P0001', 'invalid_comment', 'a line separator in a comment is refused (lines are split by line feeds only)');
select lives_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'approved',
                                              e'Love it \u2764\uFE0F\nShip it \U0001F469\u200D\U0001F4BB') $$,
  'a comment with emoji (a variation selector, a zero-width joiner) is accepted');
reset role;
select throws_ok($$ insert into public.approvals (file_id, user_id, decision, comment)
  values ('00000000-0000-4000-e000-0000000000f1', '00000000-0000-4000-a000-00000000000d', 'approved', e' padded') $$,
  '23514', null, 'the approvals table itself refuses a comment the text rule refuses (even as postgres)');
update public.projects set status = 'archived' where id = '00000000-0000-4000-d000-0000000000f1';
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'changes_requested', null) $$,
  'P0001', 'project_archived', 'no decisions on a deliverable in an archived project');
reset role;
update public.projects set status = 'active' where id = '00000000-0000-4000-d000-0000000000f1';
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000d');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'approved', null) $$,
  '42501', 'not_allowed', 'D, client of Y, cannot approve X''s deliverable');
select pg_temp.login('00000000-0000-4000-a000-00000000000e');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'approved', null) $$,
  '42501', 'not_allowed', 'outsider E cannot approve');
select pg_temp.login(null);
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'approved', null) $$,
  '42501', 'not_allowed', 'a JWT with no sub cannot approve');

-- Reads and direct writes -----------------------------------------------------------------------------
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select is((select count(*)::int from public.approvals), 2, 'owner A sees both clients'' decisions');
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select is((select count(*)::int from public.approvals), 2, 'client G of X sees both decisions in X');
select pg_temp.login('00000000-0000-4000-a000-00000000000b');
select is_empty($$ select 1 from public.approvals $$, 'B, owner of Y, sees no decision in X');
select pg_temp.login('00000000-0000-4000-a000-00000000000e');
select is_empty($$ select 1 from public.approvals $$, 'outsider E sees no decision');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok(
  $$ insert into public.approvals (file_id, user_id, decision)
     values ('00000000-0000-4000-e000-0000000000f1', '00000000-0000-4000-a000-0000000000c2', 'approved') $$,
  '42501', null, 'approvals cannot be inserted directly (no forging another client''s decision)');
select throws_ok($$ update public.approvals set decision = 'approved' $$, '42501', null,
  'approvals cannot be updated directly');
select throws_ok($$ delete from public.approvals $$, '42501', null, 'approvals cannot be deleted directly');
reset role;

-- A client who leaves can no longer decide; their decision stays visible to the owner.
delete from public.workspace_members where user_id = '00000000-0000-4000-a000-00000000000c';
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.set_approval('00000000-0000-4000-e000-0000000000f1', 'changes_requested', null) $$,
  '42501', 'not_allowed', 'C, removed from X, cannot change their decision');
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select is((select decision from public.approvals where user_id = '00000000-0000-4000-a000-00000000000c'), 'approved',
  'owner A still sees the decision of a client who left');
reset role;

select * from finish();
rollback;
