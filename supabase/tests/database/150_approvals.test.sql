-- Issue #63, spec #48 D6, US6-US8, US16-US19, ADR 0036 decision 5: approvals. The table, its one
-- select policy and grants, set_approval (clients of the file's workspace only, stored
-- deliverables only, active projects only, one current decision per client per file, the comment
-- under the text rule), and the cascade when a deliverable is deleted. Locked (ADR 0049): merged
-- before the code; #63's PR moves it to supabase/tests/database/ unchanged. Race rows:
-- supabase/tests/locked/race/063_set_approval.sh.
-- Covers: public.approvals
begin;
select plan(38);

-- A owns X; C and G are clients of X; R was a client of X and is removed later; B owns Y; D is a
-- client of Y; E belongs to nothing. PX is active in X, PY in Y.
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
insert into public.projects (id, workspace_id, name, status) values
  ('00000000-0000-4000-d000-0000000000f1', '00000000-0000-4000-c000-0000000000f1', 'PX', 'active'),
  ('00000000-0000-4000-d000-0000000000f2', '00000000-0000-4000-c000-0000000000f2', 'PY', 'active');
-- F1: A's stored deliverable in X; F2: C's stored upload in X; F3: B's stored deliverable in Y;
-- F4: A's deliverable in X still storing. Rows made directly (add_file is 120_files' subject).
insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by) values
  ('00000000-0000-4000-f000-0000000000f1', '00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1',
   'deliverable', 'design.pdf', 'application/pdf', 1, 'stored', '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-f000-0000000000f2', '00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1',
   'upload', 'brief.pdf', 'application/pdf', 1, 'stored', '00000000-0000-4000-a000-00000000000c'),
  ('00000000-0000-4000-f000-0000000000f3', '00000000-0000-4000-c000-0000000000f2', '00000000-0000-4000-d000-0000000000f2',
   'deliverable', 'y.pdf', 'application/pdf', 1, 'stored', '00000000-0000-4000-a000-00000000000b'),
  ('00000000-0000-4000-f000-0000000000f4', '00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1',
   'deliverable', 'draft.pdf', 'application/pdf', 1, 'storing', '00000000-0000-4000-a000-00000000000a');

create function pg_temp.as_user(p_uid text) returns void language sql as $$
  select set_config('request.jwt.claims',
    case when p_uid is null then '{"role":"authenticated"}'
         else json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', 'aal2')::text end, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;

-- 1-9. Shape: columns, key, decision values, the cascade from files, RLS, one select policy, grants,
-- and set_approval's definer settings (D6, D8; ADR 0006: writes only through the RPC).
select has_table('public', 'approvals', 'public.approvals exists');
select columns_are('public', 'approvals', array['file_id', 'client_id', 'decision', 'comment', 'updated_at'],
  'public.approvals has exactly the expected columns');
-- Since #115 (ADR 0052) client_id is nullable, so the key is a unique constraint, not a primary key.
select case when exists (select 1 from pg_constraint c where c.conrelid = 'public.approvals'::regclass and c.contype = 'p')
            then col_is_pk('public', 'approvals', array['file_id', 'client_id'], 'one row per client per file')
            else col_is_unique('public', 'approvals', array['file_id', 'client_id'], 'one row per client per file')
       end;
select is(
  (select pg_get_constraintdef(c.oid) from pg_constraint c
    where c.conrelid = 'public.approvals'::regclass and c.contype = 'f' and c.confrelid = 'public.files'::regclass),
  'FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE',
  'approvals reference their file with on delete cascade (ADR 0036 decision 5)');
select ok((select relrowsecurity from pg_class where oid = 'public.approvals'::regclass), 'RLS is on for approvals');
select results_eq(
  $$ select p.polcmd::text collate "default", p.polpermissive,
            array_to_string(array(select r::regrole::text from unnest(p.polroles) r), ',') collate "default"
       from pg_policy p where p.polrelid = 'public.approvals'::regclass and p.polpermissive $$,
  $$ values ('r'::text, true, 'authenticated'::text) $$,
  'approvals has exactly one policy: a permissive select for authenticated');
select results_eq(
  $$ select p.priv collate "default" from (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                                       ('REFERENCES'), ('TRIGGER')) p (priv)
      where has_table_privilege('authenticated', 'public.approvals', p.priv) order by 1 $$,
  $$ values ('SELECT'::text) $$, 'authenticated has table-level SELECT on approvals only');
select ok(not has_any_column_privilege('anon', 'public.approvals', 'select,insert,update,references'),
  'anon has no privileges on approvals');
select results_eq(
  $$ select p.prosecdef, coalesce(array_to_string(p.proconfig, ','), '') = 'search_path=""',
            has_function_privilege('anon', p.oid, 'execute'), has_function_privilege('authenticated', p.oid, 'execute')
       from pg_proc p where p.oid = 'public.set_approval(uuid,text,text)'::regprocedure $$,
  $$ values (true, true, false, true) $$,
  'set_approval: security definer, empty search_path, authenticated only');

-- 10-15. A client records a decision and changes it; only the current one is kept (US6, US7).
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000c');
select lives_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'changes_requested', 'Bigger logo') $$,
  'client C requests changes on deliverable F1');
select lives_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'approved', null) $$,
  'client C then approves it');
select results_eq(
  $$ select client_id, decision, comment from public.approvals where file_id = '00000000-0000-4000-f000-0000000000f1' $$,
  $$ values ('00000000-0000-4000-a000-00000000000c'::uuid, 'approved'::text, null::text) $$,
  'one row for C, holding only the current decision');
select pg_temp.as_user('00000000-0000-4000-a000-0000000000c2');
select lives_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'changes_requested', e'Line one\nLine two') $$,
  'client G records their own decision, with a two-line comment');
select is((select count(*)::int from public.approvals), 2, 'two clients, two rows');
select is((select comment from public.approvals where client_id = '00000000-0000-4000-a000-0000000000c2'), e'Line one\nLine two',
  'G''s comment is stored as sent');

-- 16-27. Refusals, each by its exact key (US17, US16, US19, D6, D10, D11).
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'approved', null) $$,
  '42501', 'not_allowed', 'owner A cannot approve (clients only)');
select pg_temp.as_user('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f2', 'approved', null) $$,
  'P0001', 'not_a_deliverable', 'a client upload cannot be approved');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f3', 'approved', null) $$,
  '42501', 'not_allowed', 'C cannot approve another workspace''s deliverable');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f4', 'approved', null) $$,
  'P0001', 'file_not_stored', 'a deliverable still storing cannot be approved');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000ff', 'approved', null) $$,
  '42501', 'not_allowed', 'a file that doesn''t exist gets the same answer as one C can''t see');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'maybe', null) $$,
  'P0001', 'invalid_decision', 'an unknown decision is refused');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', null, null) $$,
  'P0001', 'invalid_decision', 'a missing decision is refused');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'approved', e'ok ‮dcba') $$,
  '23514', 'new row for relation "approvals" violates check constraint "approvals_comment_text"',
  'a comment with a bidi control is refused by the text rule');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'approved', repeat('x', 2001)) $$,
  '23514', 'new row for relation "approvals" violates check constraint "approvals_comment_text"',
  'a comment over 2000 characters is refused by the text rule');
select pg_temp.as_user('00000000-0000-4000-a000-00000000000d');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'approved', null) $$,
  '42501', 'not_allowed', 'D, client of Y, cannot approve X''s deliverable');
select pg_temp.as_user('00000000-0000-4000-a000-00000000000e');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'approved', null) $$,
  '42501', 'not_allowed', 'outsider E cannot approve');
select pg_temp.as_user(null);
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'approved', null) $$,
  '42501', 'not_allowed', 'a JWT with no sub cannot approve');

-- 28-32. Reads by membership (US8, US16), and no direct writes (ADR 0006).
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select is((select count(*)::int from public.approvals), 2, 'owner A sees both clients'' decisions');
select pg_temp.as_user('00000000-0000-4000-a000-0000000000c2');
select is((select count(*)::int from public.approvals), 2, 'client G of X sees both decisions in X');
select pg_temp.as_user('00000000-0000-4000-a000-00000000000b');
select is_empty($$ select 1 from public.approvals $$, 'B, owner of Y, sees no decision in X');
select pg_temp.as_user('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ insert into public.approvals (file_id, client_id, decision)
    values ('00000000-0000-4000-f000-0000000000f1', '00000000-0000-4000-a000-0000000000c2', 'approved') $$,
  '42501', null, 'approvals cannot be inserted directly (no forging another client''s decision)');
select throws_ok($$ update public.approvals set decision = 'approved' $$, '42501', null,
  'approvals cannot be updated directly');
reset role;

-- 33-35. Archived projects keep decisions readable and take no new ones (US19); a removed client
-- can't decide any more (US18).
update public.projects set status = 'archived' where id = '00000000-0000-4000-d000-0000000000f1';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'changes_requested', null) $$,
  'P0001', 'project_archived', 'no decisions on a deliverable in an archived project');
select is((select count(*)::int from public.approvals), 2, 'decisions in an archived project stay readable');
reset role;
update public.projects set status = 'active' where id = '00000000-0000-4000-d000-0000000000f1';
delete from public.workspace_members
 where workspace_id = '00000000-0000-4000-c000-0000000000f1' and user_id = '00000000-0000-4000-a000-00000000000c';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'changes_requested', null) $$,
  '42501', 'not_allowed', 'C, removed from X, can no longer decide');
reset role;

-- 36-38. A deliverable on its way out takes no decision, and deleting it deletes its decisions
-- (ADR 0036 decision 5: set_approval needs a stored file; approvals cascade).
update public.files set state = 'deleting' where id = '00000000-0000-4000-f000-0000000000f1';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-0000000000c2');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-0000000000f1', 'approved', null) $$,
  'P0001', 'file_not_stored', 'a deliverable being deleted cannot be approved');
reset role;
select is((select count(*)::int from public.approvals where file_id = '00000000-0000-4000-f000-0000000000f1'), 2,
  'its decisions are still there until the row goes');
delete from public.files where id = '00000000-0000-4000-f000-0000000000f1';
select is((select count(*)::int from public.approvals), 0, 'deleting the file row deleted its decisions');

select * from finish();
rollback;
