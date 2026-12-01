#!/usr/bin/env python3
"""Generates the character classes of private.valid_text, the one rule for text people type
(ADR 0039), and the refused code points that supabase/tests/database/100_text.test.sql sweeps it
against. Paste the classes into the migration and the refused ranges into the test.

The rule refuses by threat, not by look:
- anywhere: controls (category Cc; line feeds are allowed between lines of multi-line text), the
  line and paragraph separators (Zl, Zp), and the bidi controls (Bidi_Control: they make text
  display in another order than it is stored, as in "invoice<RLO>fdp.exe");
- anywhere: tag characters (the Tags block, U+E0000 to U+E007F) outside a subdivision flag
  (U+1F3F4, 1 to 6 tags of lower-case letters and digits, U+E007F, as in the flag of Scotland),
  since they show nothing and could carry hidden text;
- at the start: a blank or invisible character (White_Space, U+2800, Default_Ignorable_Code_Point);
- at the end: the same, once a trailing run of variation selectors and tags is set aside (they
  belong to the character before them, as in an emoji with U+FE0F), so a name can't end in
  something that shows as nothing or as a space ("report.pdf" + U+3164 looks like "report.pdf ");
- text that holds nothing but blanks and invisible characters (it would look empty).
Everything else is accepted, including emoji sequences (variation selectors, joiners, tags in a
flag), the zero-width non-joiner of Persian, and code points newer than the database's Unicode
tables.

The classes are explicit code points, so the result doesn't depend on the collation or on the
database's Unicode version. They come from Unicode 15.1 data: if a later version adds a bidi
control or a default-ignorable code point, regenerate them (pgTAP's expected ranges come from
here, computed by applying the rule below to each code point). The Python standard library has no Default_Ignorable_Code_Point, so it comes from the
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
VARIATION_SELECTOR = regex.compile(r'\p{Variation_Selector}')
ALL = range(1, 0x110000)  # U+0000 can't be stored in Postgres text
# Refused anywhere: controls (Cc, a set Unicode never changes), the line and paragraph separators,
# and the bidi controls, which make text display in another order than it is stored.
REFUSED = sorted(c for c in ALL if u.category(chr(c)) in ('Cc', 'Zl', 'Zp') or BIDI_CONTROL.match(chr(c)))
# Blanks: White_Space and the blank Braille pattern U+2800.
BLANK = sorted(c for c in ALL if WHITE_SPACE.match(chr(c)) or c == 0x2800)
# Invisible: blanks and default-ignorable code points (which show nothing). Not at the start, not
# at the end (after setting aside trailing variation selectors and tags), and text needs one
# character outside this set.
INVISIBLE = sorted(set(BLANK) | {c for c in ALL if DEFAULT_IGNORABLE.match(chr(c))})
# Set aside at the end: variation selectors and the tags of an emoji tag sequence.
TAG_BLOCK = range(0xE0000, 0xE0080)
TAG_SPEC = range(0xE0020, 0xE007F)
TAG_END = 0xE007F
TRAILING = sorted({c for c in ALL if VARIATION_SELECTOR.match(chr(c))} | set(range(0xE0020, 0xE0080)))
if not set(TAG_BLOCK) <= set(INVISIBLE):
    sys.exit('expected every tag to be default-ignorable')

refused_s, invisible_s, trailing_s, tag_block_s = set(REFUSED), set(INVISIBLE), set(TRAILING), set(TAG_BLOCK)
# A subdivision flag: U+1F3F4, 1 to 6 tags of lower-case letters and digits (CLDR subdivision ids
# are at most 6), U+E007F. Longer or other tags would let one visible flag carry hidden text.
TAG_SEQUENCE = regex.compile('\U0001F3F4[\U000E0030-\U000E0039\U000E0061-\U000E007A]{1,6}\U000E007F')

def valid_text(p, lo, hi, multiline):
    """The rule as the migration states it, written from the sets above."""
    if not lo <= len(p) <= hi:
        return False
    if any(ord(ch) in refused_s and not (multiline and ch == '\n') for ch in p):
        return False
    if any(ord(ch) in tag_block_s for ch in TAG_SEQUENCE.sub('', p)):
        return False
    if p and ord(p[0]) in invisible_s:
        return False
    q = p
    while q and ord(q[-1]) in trailing_s:
        q = q[:-1]
    if q and ord(q[-1]) in invisible_s:
        return False
    return p == '' or any(ord(ch) not in invisible_s for ch in p)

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

def hexranges(cs):
    return ' '.join(f'{a:04X}' if a == b else f'{a:04X}-{b:04X}' for a, b in ranges(sorted(cs)))

def refused_at(make, multiline=False):
    return [c for c in codepoints if not valid_text(make(chr(c)), 1, 200, multiline)]

print('-- Classes for the migration')
print('refused class:   ', cls(REFUSED))
print('invisible class: ', cls(INVISIBLE))
print('visible class:   ', cls(INVISIBLE, negate=True))
print('trailing class:  ', cls(TRAILING))
print('tag block class: ', cls(TAG_BLOCK))
print('bidi controls:   ', ' '.join(f'{c:04X}' for c in REFUSED if BIDI_CONTROL.match(chr(c))))
print()
print('-- Refused code points for the pgTAP sweep (1 to 10FFFF, no surrogates)')
inside = refused_at(lambda x: 'a' + x + 'b')
alone = refused_at(lambda x: x)
print("inside one-line text ('a' || c || 'b'):", hexranges(inside))
print('inside multi-line text:                ', hexranges(refused_at(lambda x: 'a' + x + 'b', True)))
print("at the start (c || 'a'):               ", hexranges(refused_at(lambda x: x + 'a')))
print("at the end ('a' || c):                 ", hexranges(refused_at(lambda x: 'a' + x)))
print("at the end before U+FE0F ('a' || c || U+FE0F):", hexranges(refused_at(lambda x: 'a' + x + '️')))
print('as the whole text (c alone):           ', hexranges(alone))
print()
print('accepted inside one-line text:', len(codepoints) - len(inside))
print('accepted as one-character text:', len(codepoints) - len(alone))
