#!/usr/bin/env python3
"""Generates the character classes of private.valid_text, the one rule for text people type
(ADR 0039), and the refused code points that supabase/tests/database/100_text.test.sql sweeps it
against. Paste the classes into the migration and the refused ranges into the test.

The rule refuses by threat, not by look:
- anywhere: controls (category Cc; line feeds are allowed between lines of multi-line text), the
  line and paragraph separators (Zl, Zp), and the bidi controls (Bidi_Control: they make text
  display in another order than it is stored, as in "invoice<RLO>fdp.exe");
- at either end: White_Space and the blank Braille pattern U+2800;
- text that holds nothing but those and default-ignorable code points (which show nothing).
Everything else is accepted, including emoji sequences (variation selectors, joiners, tags), the
zero-width non-joiner of Persian, and code points newer than the database's Unicode tables.

The classes are explicit code points, so the result doesn't depend on the collation or on the
database's Unicode version. They come from Unicode 15.1 data: if a later version adds a bidi
control or a default-ignorable code point, regenerate them (pgTAP's expected ranges come from
here). The Python standard library has no Default_Ignorable_Code_Point, so it comes from the
`regex` package, pinned to 2023.12.25 (Unicode 15.1 data, checked below):
  python3 -m venv /tmp/fnc && /tmp/fnc/bin/pip install regex==2023.12.25
  /tmp/fnc/bin/python -I scripts/dev/file-name-chars.py      (Python 3.13: unicodedata 15.1.0)
"""
import sys
import unicodedata as u

import regex

if u.unidata_version != '15.1.0':
    sys.exit(f'need Unicode 15.1.0 data, this Python has {u.unidata_version}')
# regex has no version attribute for its data: U+2EBF0 is new in 15.1, U+1FAE9 in 16.0.
if not regex.match(r'\p{Assigned}', chr(0x2EBF0)) or regex.match(r'\p{Assigned}', chr(0x1FAE9)):
    sys.exit('need the regex package with Unicode 15.1 data (regex==2023.12.25)')

WHITE_SPACE = regex.compile(r'\p{White_Space}')
DEFAULT_IGNORABLE = regex.compile(r'\p{Default_Ignorable_Code_Point}')
BIDI_CONTROL = regex.compile(r'\p{Bidi_Control}')
ALL = range(1, 0x110000)  # U+0000 can't be stored in Postgres text
# Refused anywhere: controls (Cc, a set Unicode never changes), the line and paragraph separators,
# and the bidi controls, which make text display in another order than it is stored.
REFUSED = sorted(c for c in ALL if u.category(chr(c)) in ('Cc', 'Zl', 'Zp') or BIDI_CONTROL.match(chr(c)))
# Not at either end: White_Space and the blank Braille pattern U+2800.
BLANK = sorted(c for c in ALL if WHITE_SPACE.match(chr(c)) or c == 0x2800)
# Text must hold at least one character outside this set: blanks and default-ignorable code
# points (which show nothing), so it can't look empty.
INVISIBLE = sorted(set(BLANK) | {c for c in ALL if DEFAULT_IGNORABLE.match(chr(c))})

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

def cls(cs, negate=False):
    return '[' + ('^' if negate else '') + ''.join(esc(a) if a == b else f'{esc(a)}-{esc(b)}' for a, b in ranges(cs)) + ']'

codepoints = [c for c in ALL if not 0xD800 <= c <= 0xDFFF]
refused, blank, invisible = set(REFUSED), set(BLANK), set(INVISIBLE)

def hexranges(cs):
    return ' '.join(f'{a:04X}' if a == b else f'{a:04X}-{b:04X}' for a, b in ranges(sorted(cs)))

print('-- Classes for the migration')
print('refused class:  ', cls(REFUSED))
print('blank class:    ', cls(BLANK))
print('visible class:  ', cls(INVISIBLE, negate=True))
print('bidi controls:  ', ' '.join(f'{c:04X}' for c in REFUSED if BIDI_CONTROL.match(chr(c))))
print()
print('-- Refused code points for the pgTAP sweep (1 to 10FFFF, no surrogates)')
print("inside one-line text ('a' || c || 'b'):", hexranges(refused))
print("inside multi-line text:                ", hexranges(refused - {0x0A}))
print("at the start or the end (c || 'a', 'a' || c):", hexranges(refused | blank))
print('as the whole text (c alone):           ', hexranges(refused | invisible))
print()
print('accepted inside one-line text:', sum(1 for c in codepoints if c not in refused))
print('accepted inside multi-line text:', sum(1 for c in codepoints if c not in refused or c == 0x0A))
print('accepted at the start or the end:', sum(1 for c in codepoints if c not in refused and c not in blank))
print('accepted as one-character text:', sum(1 for c in codepoints if c not in refused and c not in invisible))
