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
