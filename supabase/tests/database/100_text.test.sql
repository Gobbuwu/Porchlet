-- The one rule for text people type (ADR 0039): private.valid_text(text, min, max, multiline).
-- The names from M1 and M2 and the invitation email use it (ADR 0046, 110_name_text_rule); later
-- migrations add it to file names and approval comments. The expected refused code points come from scripts/dev/file-name-chars.py
-- (Unicode 15.1), so a change to any class in the function changes a range below.
begin;
select plan(39);

-- 1-7. Shape, settings and grants.
select has_function('private', 'valid_text', array['text', 'integer', 'integer', 'boolean'],
  'private.valid_text(text, integer, integer, boolean) exists');
select is(
  (select format('%s %s %s %s', p.prorettype::regtype, p.provolatile, p.prosecdef, p.proconfig)
     from pg_proc p where p.oid = 'private.valid_text(text,integer,integer,boolean)'::regprocedure),
  'boolean i f {"search_path=\"\""}',
  'valid_text returns boolean, is immutable, runs as the caller (it reads no data) with search_path pinned to empty');
select results_eq(
  $$ select r.rolname::text collate "default" from pg_roles r
      where r.rolname in ('anon', 'authenticated', 'service_role')
        and has_function_privilege(r.rolname, 'private.valid_text(text,integer,integer,boolean)', 'execute')
      order by 1 $$,
  $$ values ('authenticated'), ('service_role') $$,
  'of the API roles authenticated (it writes checked tables, ADR 0046) and service_role may execute valid_text (anon has no PUBLIC grant either)');

-- A check constraint runs its function as the writing role, on every insert and every update of
-- the row, whichever columns change. The probe table is rolled back.
create table public.zz_text_probe (t text check (private.valid_text(t, 1, 10, false)), n integer);
insert into public.zz_text_probe values ('row', 0);
grant insert, update on public.zz_text_probe to authenticated, service_role;
set local role service_role;
select lives_ok($$ insert into public.zz_text_probe values ('ok') $$,
  'a secret-key (service_role) write to a column checked by valid_text works');
select throws_ok($$ insert into public.zz_text_probe values (' ok') $$, '23514', null,
  'the same write with a leading space is refused by the check');
reset role;
set local role authenticated;
select lives_ok($$ update public.zz_text_probe set n = 1 $$,
  'an authenticated write to a table with the check works, even to a column the check does not read');
select throws_ok($$ update public.zz_text_probe set t = ' ok' $$, '23514', null,
  'an authenticated write that breaks the rule is refused by the check');
reset role;

-- 8-20. Every code point from U+0001 to U+10FFFF (U+0000 can't be stored; surrogates aren't
-- characters): inside one-line and multi-line text, at the start, at the end (also before U+FE0F,
-- which is set aside at the end) and alone, each but the U+FE0F case also under the C collation.
-- One pass, read by the tests after it.
create temp table sweep as
select c,
       private.valid_text('a' || chr(c) || 'b', 1, 200, false) as inside_one,
       private.valid_text('a' || chr(c) || 'b', 1, 200, true) as inside_multi,
       private.valid_text(chr(c) || 'a', 1, 200, false) as at_start,
       private.valid_text('a' || chr(c), 1, 200, false) as at_end,
       private.valid_text('a' || chr(c) || e'\uFE0F', 1, 200, false) as at_end_fe0f,
       private.valid_text(chr(c), 1, 200, false) as alone,
       private.valid_text(('a' || chr(c) || 'b') collate "C", 1, 200, false) as inside_one_c,
       private.valid_text(('a' || chr(c) || 'b') collate "C", 1, 200, true) as inside_multi_c,
       private.valid_text(chr(c) collate "C", 1, 200, false) as alone_c,
       private.valid_text((chr(c) || 'a') collate "C", 1, 200, false) as at_start_c,
       private.valid_text(('a' || chr(c)) collate "C", 1, 200, false) as at_end_c
  from generate_series(1, 1114111) c
 where c not between 55296 and 57343;

-- Code points as ranges in hex ("0001-001F 061C"), as the generator prints them.
-- (lpad cuts longer text, so the width is at least 4, not exactly 4.)
create function pg_temp.hex(c integer) returns text language sql as $$
  select upper(lpad(to_hex(c), greatest(4, length(to_hex(c))), '0'));
$$;
create function pg_temp.ranges(cs integer[]) returns text language sql as $$
  select coalesce(string_agg(case when lo = hi then pg_temp.hex(lo) else pg_temp.hex(lo) || '-' || pg_temp.hex(hi) end,
                             ' ' order by lo), '')
    from (select min(c) lo, max(c) hi
            from (select c, c - row_number() over (order by c) g from unnest(cs) c) x group by g) r;
$$;

select is((select count(*)::int from sweep), 1112063,
  'the sweep holds every code point but U+0000 and the surrogates (1,112,063)');
select is(pg_temp.ranges(array(select c from sweep where inside_one is not true)),
  '0001-001F 007F-009F 061C 200E-200F 2028-202E 2066-2069 E0000-E007F',
  'inside one-line text exactly the controls, the line and paragraph separators, the 12 bidi controls and tags outside a tag sequence are refused');
select is(pg_temp.ranges(array(select c from sweep where inside_multi is not true)),
  '0001-0009 000B-001F 007F-009F 061C 200E-200F 2028-202E 2066-2069 E0000-E007F',
  'inside multi-line text the same code points are refused but the line feed');
select is(pg_temp.ranges(array(select c from sweep where at_start is not true)),
  '0001-0020 007F-00A0 00AD 034F 061C 115F-1160 1680 17B4-17B5 180B-180F 2000-200F 2028-202F 205F-206F '
  '2800 3000 3164 FE00-FE0F FEFF FFA0 FFF0-FFF8 1BCA0-1BCA3 1D173-1D17A E0000-E0FFF',
  'at the start, the refused code points plus every blank and invisible code point are refused');
select is(pg_temp.ranges(array(select c from sweep where at_end is not true)),
  '0001-0020 007F-00A0 00AD 034F 061C 115F-1160 1680 17B4-17B5 180E 2000-200F 2028-202F 205F-206F '
  '2800 3000 3164 FEFF FFA0 FFF0-FFF8 1BCA0-1BCA3 1D173-1D17A E0000-E00FF E01F0-E0FFF',
  'at the end, the same but variation selectors are refused (tags too, outside a tag sequence)');
select is(pg_temp.ranges(array(select c from sweep where at_end_fe0f is not true)),
  '0001-0020 007F-00A0 00AD 034F 061C 115F-1160 1680 17B4-17B5 180E 2000-200F 2028-202F 205F-206F '
  '2800 3000 3164 FEFF FFA0 FFF0-FFF8 1BCA0-1BCA3 1D173-1D17A E0000-E00FF E01F0-E0FFF',
  'a trailing U+FE0F is set aside: before it, the same code points are refused as at the end');
select is(pg_temp.ranges(array(select c from sweep where alone is not true)),
  '0001-0020 007F-00A0 00AD 034F 061C 115F-1160 1680 17B4-17B5 180B-180F 2000-200F 2028-202F 205F-206F '
  '2800 3000 3164 FE00-FE0F FEFF FFA0 FFF0-FFF8 1BCA0-1BCA3 1D173-1D17A E0000-E0FFF',
  'alone, the refused code points plus every blank and default-ignorable code point are refused (text must show something)');
select is((select count(*)::int from sweep where inside_one), 1111857,
  '1,111,857 code points are accepted inside one-line text (the generator''s count)');
select is((select count(*)::int from sweep where alone), 1107805,
  '1,107,805 code points are accepted as a one-character text (the generator''s count)');
select is_empty(
  $$ select c from sweep
      where inside_one is distinct from inside_one_c or inside_multi is distinct from inside_multi_c
         or alone is distinct from alone_c
         or at_start is distinct from at_start_c or at_end is distinct from at_end_c $$,
  'every code point gets the same answer under the C collation (nothing depends on the locale)');
create collation public.zz_text_ci (provider = icu, locale = 'und-u-ks-level2', deterministic = false);
select ok(private.valid_text('Report' collate public.zz_text_ci, 1, 200, false)
          and not private.valid_text(' Report' collate public.zz_text_ci, 1, 200, false),
  'text under a nondeterministic collation is checked (regular expressions alone would refuse to run)');
select ok(private.valid_text(e'Tired \U0001FAE9.pdf', 1, 200, false),
  'a code point assigned after Unicode 15.1 (U+1FAE9, an emoji of Unicode 16) is accepted');
select ok(private.valid_text(e'Launch \u2764\uFE0F \U0001F469\u200D\U0001F4BB \U0001F3F4\U000E0067\U000E0062\U000E0073\U000E0063\U000E0074\U000E007F', 1, 200, false)
          and private.valid_text(e'\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645', 1, 200, false),
  'emoji with a variation selector, a ZWJ sequence and a tag flag, and Persian with a non-joiner, are accepted');

-- 21-26. Length: from min to max characters (code points), empty only when min is 0.
select ok(private.valid_text(repeat('x', 200), 1, 200, false) and not private.valid_text(repeat('x', 201), 1, 200, false),
  '200 characters fit a maximum of 200, 201 do not');
select ok(private.valid_text(repeat(e'\U0001F600', 200), 1, 200, false),
  'length counts characters, not bytes or UTF-16 units: 200 emoji fit a maximum of 200');
select ok(not private.valid_text('ab', 3, 200, false), 'text shorter than the minimum is refused');
select ok(private.valid_text('', 0, 80, false) and not private.valid_text('', 1, 80, false),
  'empty text is accepted only when the minimum is 0');
select is(private.valid_text(null, 0, 80, false), false, 'null text is refused (false, not null)');
select ok(private.valid_text('ok', null, 80, false) is false and private.valid_text('ok', 1, null, false) is false
          and private.valid_text('ok', 1, 80, null) is false,
  'a null bound or mode gives false, never null (a null would pass a check constraint)');

-- 27-31. Multi-line text: line feeds between lines only.
select ok(private.valid_text(e'Line one\n\nLine three', 1, 2000, true) and not private.valid_text(e'a\nb', 1, 2000, false),
  'a line feed is allowed inside multi-line text only');
select ok(not private.valid_text(e'\nLine', 1, 2000, true) and not private.valid_text(e'Line\n', 1, 2000, true),
  'multi-line text may not start or end with a line feed');
select ok(not private.valid_text(e'a\rb', 1, 2000, true) and not private.valid_text(e'a\r\nb', 1, 2000, true)
          and not private.valid_text(e'a\u2028b', 1, 2000, true),
  'a carriage return (also in CRLF) or a line separator is refused even in multi-line text');
select ok(private.valid_text(e'a\n b', 1, 2000, true), 'a line may start with a space inside multi-line text');
select ok(not private.valid_text(e'\n\n', 0, 2000, true) and not private.valid_text(e'\u200B\n\u200B', 1, 2000, true),
  'multi-line text of only line feeds or invisible characters is refused');

-- 32-39. Examples of what the rule is for.
select ok(not private.valid_text(e'invoice\u202Efdp.exe', 1, 200, false),
  'a name that would display as "invoiceexe.pdf" (right-to-left override) is refused');
select ok(not private.valid_text(e'a\u00A0', 1, 200, false) and not private.valid_text(e'\u3000a', 1, 200, false)
          and private.valid_text(e'a\u00A0b\u3000c', 1, 200, false),
  'a no-break or ideographic space is refused at an end and accepted inside');
select ok(not private.valid_text(e'\u200B\u2060\uFEFF', 1, 200, false) and not private.valid_text(e'\u3164', 1, 200, false),
  'text of only invisible characters is refused');
select ok(private.valid_text('Résumé – Q3 (v2) 日本語 ✓', 1, 200, false),
  'ordinary accented, CJK and symbol text is accepted');
select ok(not private.valid_text(e'report.pdf\u3164', 1, 200, false) and not private.valid_text(e'report.pdf\u200B', 1, 200, false)
          and not private.valid_text(e'\uFEFFreport.pdf', 1, 200, false) and not private.valid_text(e'report \uFE0F', 1, 200, false),
  'an invisible character or a filler that shows as a space is refused at either end, also hidden behind a variation selector');
select ok(not private.valid_text(e'Q3.pdf\U000E0069\U000E0067\U000E006E\U000E006F\U000E0072\U000E0065', 1, 200, false)
          and not private.valid_text(e'a\U000E0001b', 1, 200, false)
          and not private.valid_text(e'\U0001F3F4\U000E007F', 1, 200, false),
  'tag characters outside an emoji tag sequence (hidden text, a language tag, a sequence with no tags) are refused');
select ok(not private.valid_text(e'Logo \U0001F3F4\U000E0069\U000E0067\U000E006E\U000E006F\U000E0072\U000E0065\U000E0074\U000E0068\U000E0069\U000E0073\U000E007F', 1, 200, false)
          and not private.valid_text(e'Logo \U0001F3F4\U000E0047\U000E0042\U000E0053\U000E0043\U000E0054\U000E007F', 1, 200, false),
  'a tag sequence longer than a subdivision flag (6 tags) or with other than lower-case letters and digits is refused (hidden text behind a flag)');
select ok(private.valid_text(e'Done \u2764\uFE0F', 1, 200, false)
          and private.valid_text(e'Go \U0001F3F4\U000E0067\U000E0062\U000E0077\U000E006C\U000E0073\U000E007F', 1, 200, false),
  'text may end in an emoji with a variation selector or in a tag flag');

select * from finish();
rollback;
