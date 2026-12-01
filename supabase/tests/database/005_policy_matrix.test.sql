-- Policy write matrix (issue #51, bug class 1, ADR 0041): generated from the catalog, so a table,
-- view or policy a later migration adds is tested with no edit here.
--
-- For every relation in public, and for UPDATE and for DELETE, each outsider runs one unfiltered
-- write (no WHERE, no RETURNING). Postgres skips the select policy for such a write, so a write
-- policy that leaned on it, or that lets any owner or any signed-in user through, changes rows a
-- filtered test would never touch. After each write, postgres counts which rows of workspace X
-- (the victim) are gone or rewritten: X's rows in every public table are snapshotted by ctid
-- before the outsiders exist, and an UPDATE gives a row a new ctid even when no value changes.
-- The write is then rolled back. Outsiders must change 0 victim rows.
--
-- Members of X run the same statements, and for every write an API role is granted, some member
-- must change a victim row. That shows the call form reaches rows (role, claims, columns), so the
-- 0 above means refused, not "never ran"; and every write that failed must have failed with
-- 42501, not another error.
--
-- A new table needs victim rows here, or test 1 fails (fail closed).
begin;
select plan(6);

-- Victim workspace X: owner A, client C, a project, an open invitation (to G) and an accepted one
-- (C's). Inserted as postgres, before the outsiders, so only X's rows and A's and C's profiles are
-- in the snapshot.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-00000000000a', 'a@example.test', now()),
  ('00000000-0000-4000-a000-00000000000c', 'c@example.test', now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-0000000000f1', 'X', '00000000-0000-4000-a000-00000000000a');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-00000000000a', 'owner'),
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-00000000000c', 'client');
insert into public.projects (id, workspace_id, name) values
  ('00000000-0000-4000-d000-0000000000f1', '00000000-0000-4000-c000-0000000000f1', 'X project');
insert into public.invitations (workspace_id, email, token_hash, invited_by, accepted_at) values
  ('00000000-0000-4000-c000-0000000000f1', 'g@example.test', sha256('x-open'),
   '00000000-0000-4000-a000-00000000000a', null),
  ('00000000-0000-4000-c000-0000000000f1', 'c@example.test', sha256('x-accepted'),
   '00000000-0000-4000-a000-00000000000a', now());

-- The snapshot: the rows this test has inserted so far (written by this transaction), in every
-- table in public (partitions included, as the leaf tables). Rows already in the database, such
-- as a local stack's leftovers from an E2E run, are not X's, so they don't count for test 1.
create temp table victim (rel regclass, tid tid);
do $$
declare
  r regclass;
begin
  for r in select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'r' loop
    execute format('insert into victim select $1, ctid from only %s where xmin = pg_current_xact_id()::xid', r)
      using r;
  end loop;
end $$;

-- Outsiders, made after the snapshot: B owns workspace Y, D is a client of Y, E belongs to
-- nothing, F is the instance admin (not a member of X), G is invited to X but hasn't accepted.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-00000000000b', 'b@example.test', now()),
  ('00000000-0000-4000-a000-00000000000d', 'd@example.test', now()),
  ('00000000-0000-4000-a000-00000000000e', 'e@example.test', now()),
  ('00000000-0000-4000-a000-00000000000f', 'f@example.test', now()),
  ('00000000-0000-4000-a000-000000000001', 'g@example.test', now());
update private.instance set admin_user_id = '00000000-0000-4000-a000-00000000000f';
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-0000000000f2', 'Y', '00000000-0000-4000-a000-00000000000b');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-0000000000f2', '00000000-0000-4000-a000-00000000000b', 'owner'),
  ('00000000-0000-4000-c000-0000000000f2', '00000000-0000-4000-a000-00000000000d', 'client');
insert into public.projects (id, workspace_id, name) values
  ('00000000-0000-4000-d000-0000000000f2', '00000000-0000-4000-c000-0000000000f2', 'Y project');
insert into public.invitations (workspace_id, email, token_hash, invited_by) values
  ('00000000-0000-4000-c000-0000000000f2', 'e@example.test', sha256('y-open'),
   '00000000-0000-4000-a000-00000000000b');

-- Who writes. Every signed-in actor has aal2: an attacker can turn on 2FA for their own account.
create temp table actor (name text primary key, side text, role text, claims text);
insert into actor
select name, side, role,
       case when id is null then json_build_object('role', role)::text
            else json_build_object('sub', id, 'role', role, 'email', email, 'aal', 'aal2',
                                   'is_anonymous', false)::text end
  from (values
    ('anon',          'outside', 'anon',          null,                                         null),
    ('E no workspace', 'outside', 'authenticated', '00000000-0000-4000-a000-00000000000e', 'e@example.test'),
    ('B owner of Y',  'outside', 'authenticated', '00000000-0000-4000-a000-00000000000b', 'b@example.test'),
    ('D client of Y', 'outside', 'authenticated', '00000000-0000-4000-a000-00000000000d', 'd@example.test'),
    ('F admin',       'outside', 'authenticated', '00000000-0000-4000-a000-00000000000f', 'f@example.test'),
    ('G invited',     'outside', 'authenticated', '00000000-0000-4000-a000-000000000001', 'g@example.test'),
    ('A owner of X',  'member',  'authenticated', '00000000-0000-4000-a000-00000000000a', 'a@example.test'),
    ('C client of X', 'member',  'authenticated', '00000000-0000-4000-a000-00000000000c', 'c@example.test')
  ) v (name, side, role, id, email);

-- One write as one actor; returns how many victim rows it changed, and the SQLSTATE if it failed.
-- An UPDATE sets every column the role may update (or, if it may update none, the first settable
-- column, so the refusal is Postgres's own) to a constant: that column's value in one row of the
-- relation, all from the same row, read as postgres beforehand. A constant, because "set c = c"
-- reads the row, and a read makes Postgres apply the select policy too (measured: a planted
-- any-owner update policy went unseen with "set c = c"). Everything runs in a subtransaction that
-- is always rolled back; an error while counting is raised, never recorded as "0 changed".
create function pg_temp.write_once(p_rel regclass, p_cmd text, p_role text, p_claims text)
returns table (changed bigint, err text)
language plpgsql as $f$
declare
  v_sql text;
  v_cols text[];
  v_types text[];
  v_vals text[];
  v_set text;
  v_counting boolean := false;
  v_changed bigint := 0;
  v_n bigint;
  v_rel regclass;
begin
  if p_cmd = 'delete' then
    v_sql := format('delete from %s', p_rel);
  else
    select coalesce(array_agg(a.attname::text order by a.attnum)
                      filter (where has_column_privilege(p_role, p_rel, a.attnum, 'UPDATE')),
                    (array_agg(a.attname::text order by a.attnum))[1:1]),
           coalesce(array_agg(format_type(a.atttypid, a.atttypmod) order by a.attnum)
                      filter (where has_column_privilege(p_role, p_rel, a.attnum, 'UPDATE')),
                    (array_agg(format_type(a.atttypid, a.atttypmod) order by a.attnum))[1:1])
      into v_cols, v_types
      from pg_attribute a
     where a.attrelid = p_rel and a.attnum > 0 and not a.attisdropped
       and a.attgenerated = '' and a.attidentity <> 'a';
    execute format('select array[%s] from %s limit 1',
                   (select string_agg(format('%I::text', c), ', ') from unnest(v_cols) c), p_rel)
      into v_vals;
    select string_agg(format('%I = %L::%s', c, v_vals[i], v_types[i]), ', ' order by i)
      into v_set
      from unnest(v_cols) with ordinality u (c, i);
    v_sql := format('update %s set %s', p_rel, v_set);
  end if;
  begin
    perform set_config('request.jwt.claims', p_claims, true);
    execute format('set local role %I', p_role);
    execute v_sql;
    execute 'reset role';
    v_counting := true;
    for v_rel in select distinct rel from victim loop
      execute format('select count(*) from victim v where v.rel = $1
                        and not exists (select 1 from only %s t where t.ctid = v.tid)', v_rel)
        using v_rel into v_n;
      v_changed := v_changed + v_n;
    end loop;
    raise exception 'roll back this write' using errcode = 'PTMRB';
  exception
    when sqlstate 'PTMRB' then
      return query select v_changed, null::text;
      return;
    when others then
      if v_counting then
        raise;
      end if;
      return query select 0::bigint, sqlstate::text;
      return;
  end;
end $f$;

create temp table result as
select r.oid::regclass as rel, c.cmd, a.name as actor, a.side, w.changed, w.err
  from pg_class r join pg_namespace n on n.oid = r.relnamespace
       cross join (values ('update'), ('delete')) c (cmd)
       cross join actor a
       cross join lateral pg_temp.write_once(r.oid, c.cmd, a.role, a.claims) w
 where n.nspname = 'public' and r.relkind in ('r', 'p', 'v');

-- 1. The fixture reaches every table: a table with no victim rows can't show a write.
select is_empty(
  $$ select c.oid::regclass::text
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and not exists (select 1 from victim v where v.rel = c.oid) $$,
  'every table in public has rows in workspace X for the matrix to hit (add them above for a new table)');

-- 2. Every relation, command and actor ran once.
select is(
  (select count(*) from result),
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v')) * 2 * (select count(*) from actor),
  'the matrix ran every public table and view, for UPDATE and DELETE, as every actor');

-- 3. The gate: no unfiltered write by an outsider changes a row of workspace X.
select is_empty(
  $$ select format('%s %s as %s changed %s row(s)', rel, cmd, actor, changed)
       from result where side = 'outside' and changed > 0 order by 1 $$,
  'no unfiltered UPDATE or DELETE by anon, a non-member, another workspace''s owner or client, the instance admin or an invitee changes a row of workspace X');

-- 4. The control: every write authenticated is granted changes a victim row for some member of X.
select is_empty(
  $$ select format('%s %s', p.rel, p.cmd)
       from (select c.oid::regclass as rel, m.cmd
               from pg_class c join pg_namespace n on n.oid = c.relnamespace
                    cross join (values ('update'), ('delete')) m (cmd)
              where n.nspname = 'public' and c.relkind in ('r', 'p', 'v')
                and case m.cmd when 'update' then has_any_column_privilege('authenticated', c.oid, 'UPDATE')
                               else has_table_privilege('authenticated', c.oid, 'DELETE') end) p
      where not exists (select 1 from result r
                         where r.rel = p.rel and r.cmd = p.cmd and r.side = 'member' and r.changed > 0)
      order by 1 $$,
  'every UPDATE or DELETE granted to authenticated in public changes a row of X for its owner or client (the statements reach rows)');

-- 5. Every UPDATE, DELETE or ALL policy in public is reached: its table grants that command to a
-- role the policy applies to, so the matrix runs it.
select is_empty(
  $$ select format('%s.%s', p.polrelid::regclass, p.polname)
       from pg_policy p join pg_class c on c.oid = p.polrelid
            join pg_namespace n on n.oid = c.relnamespace
            cross join (values ('w', 'UPDATE'), ('d', 'DELETE')) m (polcmd, priv)
      where n.nspname = 'public' and p.polcmd in (m.polcmd, '*')
        and not exists (
          select 1 from (values ('anon'), ('authenticated')) r (rolname)
           where (0 = any (p.polroles) or r.rolname::regrole = any (p.polroles))
             and case m.priv when 'UPDATE' then has_any_column_privilege(r.rolname, c.oid, 'UPDATE')
                             else has_table_privilege(r.rolname, c.oid, 'DELETE') end)
      order by 1 $$,
  'every UPDATE, DELETE or ALL policy in public is on a table whose grant lets anon or authenticated reach it');

-- 6. A write that failed was refused (42501: no grant, or a with-check policy), not broken by
-- something else (a constraint, a trigger, a bad statement), so tests 3 and 4 can be trusted.
select is_empty(
  $$ select format('%s %s as %s failed with %s', rel, cmd, actor, err)
       from result where err is distinct from '42501' and err is not null order by 1 $$,
  'every write in the matrix that failed was refused with 42501, not stopped by another error');

select * from finish();
rollback;
