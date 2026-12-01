-- Edge cases for the lock lint prototype (issue #53). Not a migration: test.py runs lint.py on this
-- file and compares its findings with the expectation written above each function.
-- Every function here is security definer and writes, unless its comment says otherwise.

-- e01 expect: unlocked-read public.t (the lock clause is only in a block comment)
create function public.e01() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t /* for share */ where t.id = 1;
  insert into public.log (x) values (v);
end;
$$;

-- e02 expect: unlocked-read public.t (the lock clause is only in a line comment)
create function public.e02() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t -- for share
   where t.id = 1;
  insert into public.log (x) values (v);
end;
$$;

-- e03 expect: unlocked-read public.t (the lock clause is only inside a string literal)
create function public.e03() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.name = 'a for share';
  insert into public.log (x) values (v);
end;
$$;

-- e04 expect: none ("is distinct from" and "extract(... from ...)" read no table)
create function public.e04(p_a int, p_b int) returns void language plpgsql security definer set search_path = '' as $$
declare v numeric;
begin
  v := (select extract(epoch from now()));
  if p_a is distinct from p_b then
    insert into public.log (x) values (1);
  end if;
end;
$$;

-- e05 expect: dynamic-sql (an EXECUTE string can't be checked)
create function public.e05() returns void language plpgsql security definer set search_path = '' as $$
begin
  execute 'insert into public.log (x) select x from public.t';
end;
$$;

-- e06 expect: lock-of (a lock clause naming tables, here missing the joined one, isn't analysed)
create function public.e06() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select a.x into v from public.a a join public.b b on b.id = a.id for share of a;
  insert into public.log (x) values (v);
end;
$$;

-- e07 expect: nolock-reason (an escape without a reason doesn't count)
create function public.e07() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.id = 1; -- nolock:
  insert into public.log (x) values (v);
end;
$$;

-- e08 expect: none (an escape with a reason)
create function public.e08() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.id = 1; -- nolock: t is append-only
  insert into public.log (x) values (v);
end;
$$;

-- e09 expect: none (security definer but writes nothing; "for update" and "updated_at" aren't writes)
create function public.e09() returns int language plpgsql security definer set search_path = '' as $$
begin
  return (select t.updated_at from public.t t where t.id = 1);
end;
$$;

-- e10 expect: none (writes, but security invoker and called by no checked function)
create function public.e10() returns void language plpgsql set search_path = '' as $$
begin
  insert into public.log (x) select t.x from public.t t;
end;
$$;

-- e11 expect: unlocked-read public.u (UPDATE ... FROM reads public.u without a lock)
create function public.e11() returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.t set x = u.x from public.u u where u.id = public.t.id;
end;
$$;

-- e12 expect: unlocked-read public.u (DELETE ... USING reads public.u without a lock)
create function public.e12() returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.t using public.u u where u.id = public.t.id;
end;
$$;

-- e13 expect: unlocked-read public.t (a FOR ... IN query ends at LOOP)
create function public.e13() returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in select t.x from public.t t loop
    insert into public.log (x) values (r.x);
  end loop;
end;
$$;

-- e14 expect: none (the same loop, locked)
create function public.e14() returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in select t.x from public.t t for update loop
    insert into public.log (x) values (r.x);
  end loop;
end;
$$;

-- e15 expect: missing-callee private.not_here (a callee of a checked function must be in the inputs)
create function public.e15() returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.not_here();
  insert into public.log (x) values (1);
end;
$$;

-- e16 expect: unlocked-read public.t (an invoker helper called by a checked function is checked too)
create function private.e16_helper() returns int language sql stable set search_path = '' as $$
  select t.x from public.t t where t.id = 1;
$$;
create function public.e16() returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.log (x) values (private.e16_helper());
end;
$$;

-- e17 expect: unlocked-read public.t (a CTE's inner query; the outer read of the CTE name is no table)
create function public.e17() returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.log (x)
  with c as (select t.x from public.t t)
  select c.x from c;
end;
$$;

-- e18 expect: unlocked-read public.t (a dollar-quoted string in the body doesn't end it early)
create function public.e18() returns void language plpgsql security definer set search_path = '' as $fn$
declare v int;
begin
  raise notice $q$ $$ for share $$ $q$;
  select t.x into v from public.t t where t.id = 1;
  insert into public.log (x) values (v);
end;
$fn$;

-- Added after /code-review (the first 18 cases are unchanged).

-- e19 expect: unlocked-read public.t (a definer that writes only through a helper still writes)
create function private.e19_helper(p int) returns void language plpgsql set search_path = '' as $$
begin
  insert into public.log (x) values (p);
end;
$$;
create function public.e19() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.id = 1;
  perform private.e19_helper(v);
end;
$$;

-- e20 expect: unlocked-read public.t (FROM ONLY still reads the table)
create function public.e20() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from only public.t t where t.id = 1;
  insert into public.log (x) values (v);
end;
$$;

-- e21 expect: unlocked-read public.t (a nolock comment excuses only the reads on its own line)
create function public.e21() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t
   where t.k = (select c.k from public.cfg c limit 1); -- nolock: cfg is static
  insert into public.log (x) values (v);
end;
$$;

-- e22 expect: unlocked-read public.u (MERGE ... USING reads public.u without a lock)
create function public.e22() returns void language plpgsql security definer set search_path = '' as $$
begin
  merge into public.t t using public.u u on u.id = t.id
   when matched then update set x = u.x;
end;
$$;

-- e23 expect: unlocked-read public.t (a call with a quoted schema name is followed too)
create function private.e23_helper() returns int language sql stable set search_path = '' as $$
  select t.x from public.t t where t.id = 1;
$$;
create function public.e23() returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.log (x) values ("private".e23_helper());
end;
$$;

-- e24 expect: unlocked-read public.t (made security definer by a later ALTER FUNCTION)
create function public.e24() returns void language plpgsql set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.id = 1;
  insert into public.log (x) values (v);
end;
$$;
alter function public.e24() security definer;

-- e25 expect: unlocked-read public.t (a body in single quotes: its doubled quotes are a string)
create function public.e25() returns void language plpgsql security definer set search_path = '' as '
begin
  insert into public.log (x) select t.x from public.t t where t.n = ''a for share'';
end;
';

-- e26 expect: none (a lock clause on a query locks the tables of its FROM subquery too)
create function public.e26() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select s.x into v from (select t.x from public.t t where t.id = 1) s for update;
  insert into public.log (x) values (v);
end;
$$;

-- Added after the second /code-review round. The lint checks each function as it stands after
-- every statement has run (create or replace, alter, drop), not every version of it.

-- e27 expect: none (a later create or replace with the lock supersedes the unlocked version)
create function public.e27() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.id = 1;
  insert into public.log (x) values (v);
end;
$$;
create or replace function public.e27() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.id = 1 for share;
  insert into public.log (x) values (v);
end;
$$;

-- e28 expect: unlocked-read public.t (made security definer by ALTER ROUTINE)
create function public.e28() returns void language plpgsql set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.id = 1;
  insert into public.log (x) values (v);
end;
$$;
alter routine public.e28() security definer;

-- e29 expect: nolock-reason (an empty reason is reported on any line, even a locked read's)
create function public.e29() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.id = 1 for share; -- nolock:
  insert into public.log (x) values (v);
end;
$$;

-- e30 expect: nolock-unused (a nolock comment that excuses nothing)
create function public.e30() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t
   where t.id = 1 for share; -- nolock: stale
  insert into public.log (x) values (v);
end;
$$;

-- e31 expect: none (the lock reaches a FROM subquery that starts with WITH or extra parentheses)
create function public.e31() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select s.x into v from (with w as (select 1) select t.x from public.t t) s for update;
  select s.x into v from ((select t.x from public.t t)) s for update;
  insert into public.log (x) values (v);
end;
$$;

-- e32 expect: unlocked-read public.t (moved by SET SCHEMA, then made security definer)
create function private.e32() returns void language plpgsql set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.id = 1;
  insert into public.log (x) values (v);
end;
$$;
alter function private.e32() set schema public;
alter function public.e32() security definer;

-- e33 expect: unlocked-read public.t (renamed, then made security definer)
create function public.e33_old() returns void language plpgsql set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.id = 1;
  insert into public.log (x) values (v);
end;
$$;
alter function public.e33_old() rename to e33;
alter function public.e33() security definer;

-- e34 expect: none (dropped)
create function public.e34() returns void language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  select t.x into v from public.t t where t.id = 1;
  insert into public.log (x) values (v);
end;
$$;
drop function public.e34();

-- An ALTER that changes nothing the lint reads, on a function it doesn't define, is fine.
alter function extensions.not_here() owner to postgres;
