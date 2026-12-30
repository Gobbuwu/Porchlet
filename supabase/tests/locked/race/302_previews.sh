# shellcheck shell=bash
# M7 issue #302, ADR 0074: the race matrix row of add_file for pictures, and its races with a second
# add and with start_delete. Sourced by scripts/ci/db-race-check.sh once moved to supabase/tests/race/
# (locked: merged before the code, ADR 0049).
picture_of=00000000-0000-4000-f000-000000000302
rpc='public.add_file(uuid,text,bigint,text,uuid,text)'
matrix_fixture_extra[$rpc]="insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
    values ('$picture_of', '$ws', '$proj', 'deliverable', 'race.pdf', 'application/pdf', 1, 'stored', '$owner');"

add_preview="select 'added' from public.add_file('$proj', 'p.webp', 1, 'image/webp', '$picture_of', 'preview');"
caller[$rpc]=$owner2
call[$rpc]=$add_preview
expect[$rpc,member-removal]=not_allowed
expect[$rpc,archive]=project_archived
expect[$rpc,row-delete]="n/a: the API roles can't delete a file row (no delete grant); a delete starts with start_delete, raced in preview_vs_start_delete"
holds[$rpc,row-delete]="select not has_table_privilege('anon', 'public.files', 'delete')
                          and not has_table_privilege('authenticated', 'public.files', 'delete')"

picture_rows() { sql "select count(*) from public.files where preview_of = '$picture_of'"; }
picture_fixture() {
  current_rpc='public.add_file(uuid,text,bigint,text,uuid,text)'
  matrix_fixture
}
picture_log() { echo "session 1: $(tr '\n' ' ' <"$work/p1"); session 2: $(tr '\n' ' ' <"$work/p2")"; }

# Two owners add a preview to one file: one row.
preview_vs_preview() {
  picture_fixture
  local waited
  waited=$(race "$owner" "$add_preview" "$owner2" "$add_preview" "$work/p1" "$work/p2")
  check "two previews of one file at once: the second waits, then gets preview_not_allowed" \
    "$([ "$waited" = waited ] && grep -qx added "$work/p1" && grep -q preview_not_allowed "$work/p2" \
         && [ "$(picture_rows)" = 1 ] && echo true)" "$waited rows=$(picture_rows); $(picture_log)"
}
# A delete starts first: no picture may land on a file that is going.
preview_vs_start_delete() {
  picture_fixture
  local waited
  waited=$(race "$owner" "select 'started' from public.start_delete('$picture_of');" \
    "$owner2" "$add_preview" "$work/p1" "$work/p2")
  check "a preview during start_delete: it waits, then gets preview_not_allowed" \
    "$([ "$waited" = waited ] && grep -qx started "$work/p1" && grep -q preview_not_allowed "$work/p2" \
         && [ "$(picture_rows)" = 0 ] && echo true)" "$waited rows=$(picture_rows); $(picture_log)"
}
# A picture lands first: the file must stay until the picture is gone.
start_delete_vs_preview() {
  picture_fixture
  local waited state
  waited=$(race "$owner" "$add_preview" \
    "$owner2" "select 'started' from public.start_delete('$picture_of');" "$work/p1" "$work/p2")
  state=$(sql "select state from public.files where id = '$picture_of'")
  check "start_delete while a preview is added: it waits, then gets file_has_pictures" \
    "$([ "$waited" = waited ] && grep -qx added "$work/p1" && grep -q file_has_pictures "$work/p2" \
         && [ "$state" = stored ] && echo true)" "$waited state=$state; $(picture_log)"
}
extra_checks+=(preview_vs_preview preview_vs_start_delete start_delete_vs_preview)
