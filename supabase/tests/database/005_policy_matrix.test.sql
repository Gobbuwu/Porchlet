-- Policy write matrix (issue #51, bug class 1, ADR 0041): generated from the catalog, so a table,
-- view or policy a later migration adds is tested with no edit here (only X's rows, below).
--
-- For every table and writable view in public, and for UPDATE and for DELETE, each outsider of
-- workspace X runs one unfiltered write (no WHERE, no RETURNING). Postgres skips the select policy
-- for such a write, so a write policy that leaned on it, or that lets any owner or any signed-in
-- user through, changes rows a filtered test would never touch. After each write, postgres counts
--   - X's rows that are gone or rewritten: the rows the X fixture added, in public, private, auth
--     and storage (an UPDATE gives a row a new ctid even when no value changes), and
--   - new row versions in those schemas that hold one of X's ids: an outsider's own row moved into
--     X, or a trigger writing into X.
-- The write is then rolled back. Outsiders must touch 0 rows of X.
--
-- Members of X run the same statements, and for every write authenticated is granted, some member
-- must change a victim row: the call form reaches rows (role, claims, columns), so a 0 above means
-- refused, not "never ran". (anon holds no table privilege in public: 000_baseline test 2.) Every
-- write that failed must have failed with 42501, not another error.
begin;
select plan(6);

-- Every row (table, ctid) in the schemas that hold app data and accounts.
create function pg_temp.rows_now() returns table (rel regclass, tid tid)
language plpgsql as $f$
declare
  r regclass;
begin
  for r in select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname in ('public', 'private', 'auth', 'storage') and c.relkind = 'r' loop
    return query execute format('select $1, ctid from only %s', r) using r;
  end loop;
end $f$;

-- Rows already in the database (a local stack's E2E leftovers, the instance row) are not X's.
create temp table before_x as select * from pg_temp.rows_now();

-- Victim workspace X: owner A, client C, a project, an open invitation (to G) and an accepted one
-- (C's). Inserted as postgres, before the outsiders, so the victim rows are X's rows and A's and
-- C's accounts and profiles. A migration that adds a table adds X's rows for it here.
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
-- A stored file in X's project (issue #60), as add_file and finish_upload leave it.
insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by) values
  ('00000000-0000-4000-f000-0000000000f1', '00000000-0000-4000-c000-0000000000f1',
   '00000000-0000-4000-d000-0000000000f1', 'deliverable', 'x.pdf', 'application/pdf', 1, 'stored',
   '00000000-0000-4000-a000-00000000000a');
-- C's decision on that file (issue #63). Added only when the table exists, so this file also
-- passes on a main that doesn't have it yet (the tests merge before the code, ADR 0049).
do $approvals$
begin
  if to_regclass('public.approvals') is not null then
    execute $q$ insert into public.approvals (file_id, client_id, decision, comment) values
      ('00000000-0000-4000-f000-0000000000f1', '00000000-0000-4000-a000-00000000000c', 'approved', 'Looks right') $q$;
  end if;
end
$approvals$;

-- The victim rows: what the X fixture added (a set difference, so rows a trigger wrote in a
-- subtransaction count too). X's ids: every uuid in the text of X's rows in public (arrays, json
-- and composite values included).
create temp table victim as select * from pg_temp.rows_now() except select * from before_x;
create temp table x_id (id text primary key);
do $$
declare
  r regclass;
begin
  for r in select distinct v.rel from victim v join pg_class c on c.oid = v.rel
            join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' loop
    execute format(
      $q$insert into x_id
         select distinct m[1]
           from only %s t
                cross join lateral regexp_matches(
                  t::text, '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', 'g') m
          where t.ctid in (select v.tid from victim v where v.rel = $1)
            and m[1] <> '00000000-0000-0000-0000-000000000000'
         on conflict do nothing$q$, r) using r;
  end loop;
end $$;

-- Outsiders, made after the victim rows are taken: B owns workspace Y, D is a client of Y, E belongs to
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

-- Every row once everything is set up; each write is rolled back to this. scanned: every table
-- the counts look in, empty ones included (a trigger may write into an empty table).
create temp table settled as select * from pg_temp.rows_now();
create index on settled (rel, tid);
create temp table scanned as
select c.oid::regclass as rel from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname in ('public', 'private', 'auth', 'storage') and c.relkind = 'r';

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

-- What the matrix writes: every table in public, and every view Postgres can write (itself or
-- through an INSTEAD OF trigger), for UPDATE and DELETE. A view it can't write is refused before
-- any grant or policy is looked at, so it has nothing to test. Likewise an UPDATE of a relation
-- with no writable column (all generated or identity always).
create temp table target as
select c.oid::regclass as rel, m.cmd
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
       cross join (values ('update', 4), ('delete', 16)) m (cmd, bit)
 where n.nspname = 'public'
   and (c.relkind in ('r', 'p') or (c.relkind = 'v' and pg_relation_is_updatable(c.oid, true) & m.bit <> 0))
   and (m.cmd = 'delete' or exists (
         select 1 from pg_attribute a
          where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
            and a.attidentity <> 'a' and pg_column_is_updatable(c.oid, a.attnum, true)));
grant select on victim to anon, authenticated;

-- One write as one actor. Returns the victim rows it changed, the new row versions holding one of
-- X's ids, and the SQLSTATE if it failed. An UPDATE sets every column the role may update (or, if
-- it may update none, the first writable column, so the refusal is Postgres's own) to constants,
-- from one of two rows (p_values):
--   'x'   X's first row of that table (for a view, its first row as text), read as postgres: a
--         row moved into X shows up, and every run writes the same values;
--   'own' the first row the actor can see that isn't X's, read as the actor: the values the
--         actor's own rows hold, so a with-check policy that refuses X's values can't hide a
--         using clause that reaches X's rows (another workspace's owner moving X's row into Y).
--         Skipped (no result row) when the actor sees no such row.
-- Constants, because "set c = c" reads the row, and a read makes Postgres apply the select policy
-- too (measured: a planted any-owner update policy went unseen with "set c = c"). The write runs
-- in a subtransaction that is always rolled back; an error while counting is raised, never
-- recorded as "0 changed".
create function pg_temp.write_once(p_rel regclass, p_cmd text, p_values text, p_role text, p_claims text)
returns table (changed bigint, moved_in bigint, err text)
language plpgsql as $f$
declare
  v_is_view boolean := (select relkind = 'v' from pg_class where oid = p_rel);
  v_sql text;
  v_cols text[];
  v_types text[];
  v_vals text[];
  v_set text;
  v_pick text;
  v_ids text := (select string_agg(id, '|') from x_id);
  v_counting boolean := false;
  v_changed bigint := 0;
  v_moved bigint := 0;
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
       and a.attgenerated = '' and a.attidentity <> 'a'
       and pg_column_is_updatable(p_rel, a.attnum, true);
    if v_cols is null then
      raise exception 'no writable column in % (the target list should have left it out)', p_rel;
    end if;
    v_pick := format('select array[%s] from %s t ',
                     (select string_agg(format('t.%I::text', c), ', ') from unnest(v_cols) c), p_rel);
    if p_values = 'x' then
      execute v_pick || case when v_is_view then 'order by t::text limit 1'
                             else 'where exists (select 1 from victim v where v.rel = t.tableoid and v.tid = t.ctid)
                                   order by t.tableoid::oid, t.ctid limit 1' end
        into v_vals;
    end if;
  end if;
  begin
    perform set_config('request.jwt.claims', p_claims, true);
    execute format('set local role %I', p_role);
    if p_cmd = 'update' then
      if p_values = 'own' then
        begin
          execute v_pick || case when v_is_view then 'order by t::text limit 1'
                                 else 'where not exists (select 1 from victim v where v.rel = t.tableoid and v.tid = t.ctid)
                                       order by t.tableoid::oid, t.ctid limit 1' end
            into v_vals;
        exception when insufficient_privilege then
          v_vals := null;  -- the actor can't read the relation: no row of its own to take values from
        end;
        if v_vals is null then
          raise exception 'no row of the actor''s own' using errcode = 'PTMSK';
        end if;
      end if;
      select string_agg(format('%I = %L::%s', c, v_vals[i], v_types[i]), ', ' order by i)
        into v_set
        from unnest(v_cols) with ordinality u (c, i);
      v_sql := format('update %s set %s', p_rel, v_set);
    end if;
    execute v_sql;
    execute 'reset role';
    v_counting := true;
    for v_rel in select rel from scanned loop
      execute format('select count(*) from victim v where v.rel = $1
                        and not exists (select 1 from only %s t where t.ctid = v.tid)', v_rel)
        using v_rel into v_n;
      v_changed := v_changed + v_n;
      execute format('select count(*) from only %s t
                       where not exists (select 1 from settled s where s.rel = $1 and s.tid = t.ctid)
                         and t::text ~ $2', v_rel)
        using v_rel, v_ids into v_n;
      v_moved := v_moved + v_n;
    end loop;
    raise exception 'roll back this write' using errcode = 'PTMRB';
  exception
    when sqlstate 'PTMRB' then
      return query select v_changed, v_moved, null::text;
      return;
    when sqlstate 'PTMSK' then
      return;  -- skipped: no row of the actor's own
    when others then
      if v_counting then
        raise;
      end if;
      return query select 0::bigint, 0::bigint, sqlstate::text;
      return;
  end;
end $f$;

create temp table result as
select t.rel, t.cmd, v.vals, a.name as actor, a.side, w.changed, w.moved_in, w.err
  from target t cross join (values ('x'), ('own')) v (vals) cross join actor a
       cross join lateral pg_temp.write_once(t.rel, t.cmd, v.vals, a.role, a.claims) w
 where t.cmd = 'update' or v.vals = 'x';

-- 1. The fixture reaches every table: a table with no rows of X can't show a write.
select is_empty(
  $$ select c.oid::regclass::text
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and not exists (select 1 from victim v where v.rel = c.oid) $$,
  'every table in public has rows in workspace X for the matrix to hit (add them above for a new table)');

-- 2. Cross-check against information_schema (a separate catalog view): every table, and every
-- view it calls updatable, ran UPDATE (where a column is writable) and DELETE as every actor.
select is_empty(
  $$ select format('%s %s as %s', t.table_name, m.cmd, a.name)
       from information_schema.tables t
            left join information_schema.views v using (table_schema, table_name)
            cross join (values ('update'), ('delete')) m (cmd)
            cross join actor a
      where t.table_schema = 'public'
        and (t.table_type = 'BASE TABLE'
             or (t.table_type = 'VIEW' and 'YES' in (v.is_updatable, case m.cmd when 'update'
                   then v.is_trigger_updatable else v.is_trigger_deletable end)))
        and (m.cmd = 'delete' or exists (
              select 1 from information_schema.columns k
               where k.table_schema = t.table_schema and k.table_name = t.table_name
                 and k.is_updatable = 'YES' and k.is_generated = 'NEVER'
                 and k.identity_generation is distinct from 'ALWAYS'))
        and not exists (select 1 from result r
                         where r.rel = format('%I.%I', t.table_schema, t.table_name)::regclass
                           and r.cmd = m.cmd and r.actor = a.name)
      order by 1 $$,
  'the matrix ran every table and writable view in public, for UPDATE and DELETE, as every actor');

-- 3. The gate: no unfiltered write by an outsider changes a row of workspace X or moves a row in.
select is_empty(
  $$ select format('%s %s (%s values) as %s changed %s row(s) of X and wrote %s new row(s) with an id of X',
                   rel, cmd, vals, actor, changed, moved_in)
       from result where side = 'outside' and (changed > 0 or moved_in > 0) order by 1 $$,
  'no unfiltered UPDATE or DELETE by anon, a non-member, another workspace''s owner or client, the instance admin or an invitee touches a row of workspace X');

-- 4. The control: every write authenticated is granted changes a victim row for some member of X.
-- A member's DELETE stopped by a restricting foreign key (23503) reached a row too: the error is
-- raised only for a row the policy let through. Since issue #60, X's project holds a file, and
-- files reference projects on delete restrict (ADR 0036 decision 8), so the owner's unfiltered
-- delete of X's projects ends that way. Outsiders get no such allowance (tests 3 and 6).
select is_empty(
  $$ select format('%s %s', t.rel, t.cmd)
       from target t
      where case t.cmd when 'update' then has_any_column_privilege('authenticated', t.rel, 'UPDATE')
                       else has_table_privilege('authenticated', t.rel, 'DELETE') end
        and not exists (select 1 from result r
                         where r.rel = t.rel and r.cmd = t.cmd and r.side = 'member'
                           and (r.changed > 0 or (r.cmd = 'delete' and r.err = '23503')))
      order by 1 $$,
  'every UPDATE or DELETE granted to authenticated in public changes a row of X for its owner or client (the statements reach rows)');

-- 5. Every UPDATE, DELETE or ALL policy in public is reached: its table grants that command (for
-- ALL: either command) to a role the policy applies to, so the matrix runs it.
select is_empty(
  $$ select format('%s.%s', p.polrelid::regclass, p.polname)
       from pg_policy p join pg_class c on c.oid = p.polrelid
            join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and p.polcmd in ('w', 'd', '*')
        and p.polpermissive -- a restrictive policy (ADR 0050's <table>_mfa_ok) only narrows; 175_aal_catalog.test.sql checks it
        and not exists (
          select 1 from (values ('anon'), ('authenticated')) r (rolname)
                        cross join (values ('w', 'UPDATE'), ('d', 'DELETE')) m (polcmd, priv)
           where p.polcmd in (m.polcmd, '*')
             and (0 = any (p.polroles) or r.rolname::regrole = any (p.polroles))
             and case m.priv when 'UPDATE' then has_any_column_privilege(r.rolname, c.oid, 'UPDATE')
                             else has_table_privilege(r.rolname, c.oid, 'DELETE') end)
      order by 1 $$,
  'every UPDATE, DELETE or ALL policy in public is on a table whose grant lets anon or authenticated reach it');

-- 6. A write that failed was refused (42501: no grant, or a with-check policy), not broken by
-- something else (a constraint, a trigger, a bad statement), so tests 3 and 4 can be trusted. The
-- one exception is a member's DELETE stopped by a restricting foreign key (test 4).
select is_empty(
  $$ select format('%s %s (%s values) as %s failed with %s', rel, cmd, vals, actor, err)
       from result where err is distinct from '42501' and err is not null
        and not (side = 'member' and cmd = 'delete' and err = '23503') order by 1 $$,
  'every write in the matrix that failed was refused with 42501, not stopped by another error');

select * from finish();
rollback;
