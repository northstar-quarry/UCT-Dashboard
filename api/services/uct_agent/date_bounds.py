"""The DATE-BOUND grammar of a study plan and the member's stated time bounds (live 2026-12-03: "... since 2015?"
reported 2007 and 2008 events). PURE, value-free, stdlib only.

  plan["dates"] = {"from" | "after": D, "to" | "before": D}      (at least one side; at most one key per side)
  D = "YYYY" | "YYYY-MM" | "YYYY-MM-DD" | "-NY" | "-NM" | "-NW" | "-NS" (back from the latest completed session)
      | "today" (an end only)

`from` / `to` INCLUDE the whole year or month named ("from 2015" = 2015-01-01, "to 2020" = 2020-12-31); `after` /
`before` EXCLUDE it ("after March 2020" = 2020-04-01 on, "before 2010" = up to 2009-12-31).

Kept OUTSIDE study/ on purpose: the planner turns (turn.py, turn_v2.py) check a study.run plan against the member's
words here (`plan_problem`, a CHECK, never a router), and nothing outside study/ may import the study engine
(tests/test_uct_agent_study_catalog.py). study/bounds.py builds the executor's enforcement on this grammar.
"""
from __future__ import annotations

import calendar
import json
import re
from datetime import date, timedelta
from typing import Any, Optional

START_KEYS, END_KEYS = ("from", "after"), ("to", "before")
MAX_N = {"Y": 50, "M": 600, "W": 600, "S": 600}
ABS_RE = re.compile(r"^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$")
REL_RE = re.compile(r"^-(\d{1,3})([YMWS])$")


# ── the plan form ─────────────────────────────────────────────────────────────────────────────────────────────

def abs_parts(v: str) -> Optional[tuple]:
    m = ABS_RE.match(v)
    if not m:
        return None
    y, mo, d = int(m.group(1)), m.group(2), m.group(3)
    if not 1900 <= y <= 2100:
        return None
    try:
        if d:
            date(y, int(mo), int(d))
        elif mo and not 1 <= int(mo) <= 12:
            return None
    except ValueError:
        return None
    return y, int(mo) if mo else None, int(d) if d else None


def _check_value(v: Any, end: bool) -> Optional[str]:
    if not isinstance(v, str):
        return "a date is YYYY, YYYY-MM, YYYY-MM-DD or -NY / -NM / -NW / -NS"
    if v == "today":
        return None if end else "a start date can't be today"
    m = REL_RE.match(v)
    if m:
        return None if int(m.group(1)) <= MAX_N[m.group(2)] else f"at most {MAX_N[m.group(2)]} back"
    return None if abs_parts(v) else "a date is YYYY, YYYY-MM, YYYY-MM-DD or -NY / -NM / -NW / -NS"


def first_day(y, mo, d) -> date:
    return date(y, mo or 1, d or 1)


def last_day(y, mo, d) -> date:
    if d:
        return date(y, mo, d)
    if mo:
        return date(y, mo, calendar.monthrange(y, mo)[1])
    return date(y, 12, 31)


def static(dates: dict) -> tuple:
    """(lo, hi) for the ABSOLUTE sides (None for a relative or missing side)."""
    lo = hi = None
    for k in START_KEYS:
        if k in dates and abs_parts(dates[k]):
            p = abs_parts(dates[k])
            lo = first_day(*p) if k == "from" else last_day(*p) + timedelta(days=1)
    for k in END_KEYS:
        if k in dates and abs_parts(dates[k]):
            p = abs_parts(dates[k])
            hi = last_day(*p) if k == "to" else first_day(*p) - timedelta(days=1)
    return lo, hi


def check(dates: Any) -> Optional[str]:
    """None when `plan.dates` is well formed, else why not. Pure."""
    if not isinstance(dates, dict) or not dates or not set(dates) <= set(START_KEYS + END_KEYS):
        return "dates is {from or after, to or before}"
    if all(k in dates for k in START_KEYS) or all(k in dates for k in END_KEYS):
        return "dates takes one start (from or after) and one end (to or before)"
    for k, v in dates.items():
        why = _check_value(v, k in END_KEYS)
        if why:
            return why
    lo, hi = static(dates)
    if lo and hi and lo > hi:
        return "those dates are empty: the start is after the end"
    return None


# ── the member's words: an explicit time bound ────────────────────────────────────────────────────────────────

_MONTH = (r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|"
          r"oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)")
_YEAR = r"(?:19[5-9]\d|20\d\d)"
_DATE = rf"(?:{_YEAR}-\d{{2}}(?:-\d{{2}})?|(?:{_MONTH}\.?\s+(?:\d{{1,2}}(?:st|nd|rd|th)?,?\s+)?)?{_YEAR})"
_PREP = (r"(?:since|from|after|before|until|till|through|thru|prior\s+to|starting(?:\s+(?:in|from))?|"
         r"beginning(?:\s+in)?|during|in|between|back\s+to|up\s+to|ending(?:\s+in)?|as\s+of)")
_NUM = r"(?:\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty)"
_PATTERNS = (
    re.compile(rf"\b{_PREP}\s+(?:the\s+(?:start|end|beginning)\s+of\s+)?{_DATE}\b(?!\s*(?:crash|low|high|peak|bottom|top))",
               re.I),
    re.compile(rf"\b(?:in|over|during|for|within|across)\s+the\s+(?:last|past|previous|prior)\s+(?:{_NUM}\s+)?"
               r"(?:years?|months?|weeks?|sessions?|trading\s+days|days|decades?|quarters?)\b", re.I),
    re.compile(rf"\b{_YEAR}\s*(?:-|–|to|through|thru)\s*{_YEAR}\b", re.I),
    re.compile(r"\b(?:year[- ]to[- ]date|ytd)\b", re.I),
)


def stated_in(text: Any) -> list:
    """The explicit time bounds in the member's words, as they wrote them (lower-cased), in order. [] when none."""
    if not isinstance(text, str) or not text:
        return []
    found = []
    for rx in _PATTERNS:
        for m in rx.finditer(text):
            found.append((m.start(), m.group(0).strip().lower()))
    out = []
    for _s, p in sorted(found):
        if not any(p in q or q in p for q in out):
            out.append(p)
    return out


def _years(phrase: str) -> list:
    return [int(y) for y in re.findall(_YEAR, phrase)]


def plan_problem(plan: Any, text: Any) -> Optional[str]:
    """Why a study plan does not carry the bound the member stated (a sentence the model can act on), else None.
    A stated absolute year must lie within a year of one of the plan's resolved edges (so "before 2010" = {"before":
    "2010"} or {"to": "2009"} both pass; {"from": "2005"} for "since 2015" does not)."""
    said = stated_in(text)
    if not said:
        return None
    quoted = ", ".join(f'"{p}"' for p in said[:3])
    dates = plan.get("dates") if isinstance(plan, dict) else None
    fix = ('Carry it as the plan\'s top-level "dates": {"from"|"after": D, "to"|"before": D} '
           '(D = YYYY, YYYY-MM, YYYY-MM-DD or -NY/-NM/-NW/-NS), e.g. since 2015 = {"from": "2015"}; '
           "UCT then enforces it on every step.")
    if not dates or check(dates):
        return f"The member's request limits the dates ({quoted}) but the study plan has no valid dates bound. {fix}"
    lo, hi = static(dates)
    edges = [d.year for d in (lo, hi) if d]
    rel = any(isinstance(v, str) and REL_RE.match(v) for v in dates.values())
    for p in said:
        for y in _years(p):
            if not rel and not any(abs(e - y) <= 1 for e in edges):
                return (f"The member's request limits the dates ({quoted}) but the plan's dates do not match "
                        f"{y}. {fix}")
    return None


def plan_of_op(op: Any) -> Optional[dict]:
    """The study plan a study.run op carries (args.plan / args_json's plan, JSON text), or None."""
    if not isinstance(op, dict):
        return None
    args = op.get("args")
    if not isinstance(args, dict) and isinstance(op.get("args_json"), str):
        try:
            args = json.loads(op["args_json"])
        except (TypeError, ValueError):
            return None
    raw = args.get("plan") if isinstance(args, dict) else None
    if isinstance(raw, dict):
        return raw
    try:
        p = json.loads(raw) if isinstance(raw, str) else None
    except (TypeError, ValueError):
        return None
    return p if isinstance(p, dict) else None
