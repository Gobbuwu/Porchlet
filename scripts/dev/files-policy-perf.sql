-- Measures the M3 file and storage policies on seeded data (M3.md, full project check 1 F8: the
-- storage helpers in the set-based form, against the design's per-row form). Local stack only;
-- everything is rolled back. Run: psql "$DB_URL" -X -q -f scripts/dev/files-policy-perf.sql
-- Seed: 1,000 workspaces, each with an owner, one project and 20 registered files with their
-- storage objects (20,000 files). The measured user owns workspace 1 and is a client of
-- workspaces 2 to 5 (100 files visible). Each case runs 5 times; the lines print each run's
-- Execution Time.
begin;
insert into auth.users (id, email)
  select ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid, 'u' || g || '@example.test'
    from generate_series(1, 1000) g;
insert into public.workspaces (id, name, created_by)
  select ('00000000-0000-4000-c000-' || lpad(g::text, 12, '0'))::uuid, 'w' || g,
         ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid
    from generate_series(1, 1000) g;
insert into public.workspace_members (workspace_id, user_id, role)
  select ('00000000-0000-4000-c000-' || lpad(g::text, 12, '0'))::uuid,
         ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid, 'owner'
    from generate_series(1, 1000) g;
insert into public.workspace_members (workspace_id, user_id, role)
  select ('00000000-0000-4000-c000-' || lpad(g::text, 12, '0'))::uuid,
         '00000000-0000-4000-b000-000000000001', 'client'
    from generate_series(2, 5) g;
insert into public.projects (id, workspace_id, name)
  select ('00000000-0000-4000-d000-' || lpad(g::text, 12, '0'))::uuid,
         ('00000000-0000-4000-c000-' || lpad(g::text, 12, '0'))::uuid, 'p'
    from generate_series(1, 1000) g;
insert into storage.objects (id, bucket_id, name, owner_id, metadata)
  select f.object_id, 'deliverables', f.workspace_id || '/' || f.project_id || '/' || f.id, f.created_by::text, '{"size": 1}'
    from (select gen_random_uuid() id, gen_random_uuid() object_id, p.workspace_id, p.id project_id, w.created_by
            from public.projects p join public.workspaces w on w.id = p.workspace_id, generate_series(1, 20)) f;
insert into public.files (id, workspace_id, project_id, object_path, object_id, file_name, size_bytes, kind, uploaded_by)
  select split_part(o.name, '/', 3)::uuid, split_part(o.name, '/', 1)::uuid, split_part(o.name, '/', 2)::uuid,
         o.name, o.id, 'f.pdf', 1, 'deliverable', o.owner_id::uuid
    from storage.objects o where o.bucket_id = 'deliverables';
insert into public.approvals (file_id, user_id, decision)
  select f.id, '00000000-0000-4000-b000-000000000001', 'approved'
    from public.files f where f.workspace_id <> '00000000-0000-4000-c000-000000000001';
analyze public.files, public.approvals, public.workspace_members, public.projects, storage.objects;

create temp table results (case_name text, rows_seen bigint, runs text);
grant select, insert on results to authenticated;
create temp table probe (path text);
insert into probe select object_path from public.files where workspace_id = '00000000-0000-4000-c000-000000000003' limit 1;
grant select on probe to authenticated;

create function pg_temp.exec_ms(q text) returns text language plpgsql as $$
declare line text; out text := ''; n int;
begin
  for n in 1..5 loop
    for line in execute 'explain (analyze, costs off, summary on) ' || q loop
      if line like 'Execution Time%' then out := out || ' ' || regexp_replace(line, '[^0-9.]', '', 'g'); end if;
    end loop;
  end loop;
  return btrim(out) || ' ms';
end $$;
grant execute on function pg_temp.exec_ms(text) to authenticated;

create function pg_temp.measure(label text) returns void language plpgsql as $$
declare p text := (select path from probe);
begin
  insert into results select 'objects, all in bucket (' || label || ')',
    (select count(*) from storage.objects where bucket_id = 'deliverables'),
    pg_temp.exec_ms($q$select * from storage.objects where bucket_id = 'deliverables'$q$);
  insert into results select 'objects, one by name, as Storage signs a link (' || label || ')',
    (select count(*) from storage.objects where bucket_id = 'deliverables' and name = p),
    pg_temp.exec_ms(format('select * from storage.objects where bucket_id = %L and name = %L', 'deliverables', p));
end $$;
grant execute on function pg_temp.measure(text) to authenticated;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-b000-000000000001","role":"authenticated"}', true);
select pg_temp.measure('set-based policy, as migrated');
insert into results select 'files, all (as migrated)',
  (select count(*) from public.files), pg_temp.exec_ms('select * from public.files');
insert into results select 'approvals, all (as migrated)',
  (select count(*) from public.approvals), pg_temp.exec_ms('select * from public.approvals');
reset role;

-- The alternative: the design's per-row helper on the path (design section 4, is_member_path),
-- plus the registered-row check done per row.
create function private.perf_is_member_path(p text) returns boolean language sql stable security definer
  set search_path = '' as $$
  select exists (select 1 from public.workspace_members m join public.files f on f.object_path = p
                  where m.workspace_id::text = (storage.foldername(p))[1] and m.user_id = (select auth.uid())); $$;
-- (Measured on the path; the migration matches on the object id, which costs the same per row.)
grant execute on function private.perf_is_member_path(text) to authenticated;
alter policy deliverables_select_registered on storage.objects
  using (bucket_id = 'deliverables' and private.perf_is_member_path(name));
set local role authenticated;
select pg_temp.measure('per-row is_member_path policy');
reset role;

select case_name, rows_seen, runs from results;
rollback;
