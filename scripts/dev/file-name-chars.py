#!/usr/bin/env python3
"""Generates the character class that private.valid_file_name refuses, and the counts that
supabase/tests/database/100_files.test.sql checks it against (ADR 0033, decision 7).

A file name may hold letters, marks, numbers, punctuation, symbols and space separators
(Unicode general categories L, M, N, P, S, Zs), except the characters below that show nothing
(fillers and variation selectors), and may not start or end with a space separator or the blank
Braille pattern. So the refused set is every Cc, Cf, Zl, Zp and Co character plus those blanks.
Unassigned code points (Cn) are refused by Postgres' unicode_assigned(), which uses the Unicode
version Postgres was built with; surrogates (Cs) can't occur in UTF-8 text.

The data must be Unicode 15.1, the version PostgreSQL 17 reports in unicode_version(); the pgTAP
test pins both. Run with Python 3.13 (unicodedata 15.1.0):  python3 -I scripts/dev/file-name-chars.py
"""
import sys
import unicodedata as u

if u.unidata_version != '15.1.0':
    sys.exit(f'need Unicode 15.1.0 data, this Python has {u.unidata_version}')

REFUSED_CATEGORIES = {'Cc', 'Cf', 'Zl', 'Zp', 'Co'}
# Assigned characters outside those categories that show nothing on their own: the combining
# grapheme joiner, Hangul and halfwidth fillers, and the variation selectors.
BLANKS = {0x034F, 0x115F, 0x1160, 0x3164, 0xFFA0, *range(0x180B, 0x1810), *range(0xFE00, 0xFE10),
          *range(0xE0100, 0xE01F0)}
EDGE = {c for c in range(0x110000) if u.category(chr(c)) == 'Zs'} | {0x2800}

def assigned(c):
    return u.category(chr(c)) not in ('Cn', 'Cs')

refused = sorted(c for c in range(1, 0x110000) if assigned(c)
                 and (u.category(chr(c)) in REFUSED_CATEGORIES or c in BLANKS))

def ranges(cs):
    out, start, prev = [], None, None
    for c in cs:
        if start is None:
            start = prev = c
        elif c == prev + 1:
            prev = c
        else:
            out.append((start, prev)); start = prev = c
    if start is not None:
        out.append((start, prev))
    return out

def esc(c):
    return f'\\u{c:04X}' if c <= 0xFFFF else f'\\U{c:08X}'

def cls(cs):
    return '[' + ''.join(esc(a) if a == b else f'{esc(a)}-{esc(b)}' for a, b in ranges(cs)) + ']'

# U+0000 can't be stored in Postgres text, so the sweep in the test starts at 1.
codepoints = [c for c in range(1, 0x110000) if not 0xD800 <= c <= 0xDFFF]
refused_set = set(refused)
inner_ok = sum(1 for c in codepoints if assigned(c) and c not in refused_set)
single_ok = sum(1 for c in codepoints if assigned(c) and c not in refused_set and c not in EDGE)
print('refused class:', cls(refused))
print('edge class:   ', cls(sorted(EDGE)))
print('accepted inside a name (code points 1 to 10FFFF, no surrogates):', inner_ok)
print('accepted as a one-character name:', single_ok)
print('refused assigned code points:', len(refused), 'in', len(ranges(refused)), 'ranges')
