"""The metric lexer: a COPY of the screener grammar's lexer pieces, so the study layer imports no private screener name.

ORIGIN: api/services/screener/grammar.py, git blob 77c281e64e4b5d30eb208d0af0fc96d83738bdcf (its last change 9f8d8ff1fa).
Copied verbatim: `_TOKEN`, `Tok`, `SUFFIX`, `MAX_TEXT`, `_plain_number`. Only those; the grammar's `tokenize` gate (it
refuses `+ - * /` while the screener's alert-grammar flag is off) is deliberately NOT copied (AUDIT S6: approved),
because that flag is a screener switch, not a study one.
DRIFT: tests/test_uct_agent_study_metric.py compares each piece with the live module (the `_plain_number` source text,
the `_TOKEN` pattern and flags, SUFFIX, MAX_TEXT, and a token vector over a fixed string). If the screener changes its
lexer, that test fails and this copy is re-taken from the new blob, with this header updated.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

SUFFIX = {"k": 1e3, "m": 1e6, "b": 1e9, "t": 1e12}
MAX_TEXT = 2000

_TOKEN = re.compile(r"""
    (?P<ws>\s+)
  | (?P<num>-?(?:\d+\.?\d*|\.\d+)(?:[kKmMbBtT](?![A-Za-z_])|%)?)
  | (?P<str>"[^"]*"|'[^']*')
  | (?P<op>>=|<=|==|!=|>|<|=)
  | (?P<punct>[()\[\],])
  | (?P<scope>[$@#][A-Za-z0-9_.:\-]+)
  | (?P<arith>[*/+]|-(?=[\s(]))
  | (?P<word>[A-Za-z_][A-Za-z0-9_.\-]*)
""", re.VERBOSE)


@dataclass
class Tok:
    kind: str
    text: str
    pos: int


def _plain_number(tok: Tok) -> float:
    t = tok.text
    mult = 1.0
    if t[-1].lower() in SUFFIX:
        mult, t = SUFFIX[t[-1].lower()], t[:-1]
    v = float(t) * mult
    return int(v) if v.is_integer() and abs(v) < 1e15 else v
