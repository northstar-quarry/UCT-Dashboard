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

def abs_parts(v: Any) -> Optional[tuple]:
    m = ABS_RE.match(v) if isinstance(v, str) else None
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


# ── EVENT ANCHORS (2026-12-04): a side may name an event instead of a date; study/anchors.py resolves it from data ──
#   {"anchor": "low" | "high", "in": "YYYY" | "YYYY-MM", "symbol"?: T}
#       the lowest / highest close in that window (a tie is the FIRST session at it: owner 2026-12-04, never asked)
#   {"anchor": "correction", "depth": N, "point"?: "peak" | "low", "symbol"?: T}  the last decline of N% or more
ANCHORS = ("low", "high", "correction")
POINTS = ("peak", "low")
DEPTH_MIN, DEPTH_MAX = 5, 50
TICKER_RE = re.compile(r"^[A-Za-z][A-Za-z0-9.]{0,9}$")
ANCHOR_FORM = ('an anchor is {"anchor": "low" or "high", "in": YYYY or YYYY-MM, "symbol"?} or '
               '{"anchor": "correction", "depth": N, "point"?: "peak" or "low", "symbol"?}')


def is_anchor(v: Any) -> bool:
    return isinstance(v, dict)


def _check_anchor(v: dict) -> Optional[str]:
    kind = v.get("anchor")
    if kind not in ANCHORS:
        return ANCHOR_FORM
    if "symbol" in v and not (isinstance(v["symbol"], str) and TICKER_RE.match(v["symbol"].strip())):
        return "an anchor's symbol is a ticker"
    if kind == "correction":
        if not set(v) <= {"anchor", "depth", "point", "symbol"} or "depth" not in v:
            return ANCHOR_FORM
        d = v["depth"]
        # (a bool is an int of 0 or 1, below DEPTH_MIN: refused by the range, so no separate bool check)
        if not isinstance(d, int) or not DEPTH_MIN <= d <= DEPTH_MAX:
            return f"a correction's depth is a whole percent from {DEPTH_MIN} to {DEPTH_MAX}"
        return None if v.get("point", "peak") in POINTS else "a correction's point is peak or low"
    if not set(v) <= {"anchor", "in", "symbol"} or "in" not in v:
        return ANCHOR_FORM
    p = abs_parts(v["in"])
    return None if p and p[2] is None else "an anchor's window (in) is YYYY or YYYY-MM"


def _check_value(v: Any, end: bool) -> Optional[str]:
    if is_anchor(v):
        return _check_anchor(v)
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
#
# A CHECK, never a router: `stated_in` reads only explicit phrasings, and `plan_problem` only checks that the plan the
# model wrote carries them. EVENT-ANCHORED bounds (2026-12-04): "since the 2020 low", "after the March 2020 bottom",
# "since the last 10% correction" need the plan to carry the matching ANCHOR on that side (resolved from data by
# study/anchors.py); an event with no stated extreme ("after the 2008 crash") still names nothing, so nothing is checked.

_MONTHS = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "oct": 10,
           "nov": 11, "dec": 12}
_MONTH = (r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|"
          r"oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)")
_YEAR = r"(?:19[5-9]\d|20\d\d)"
_DATE = rf"(?:{_YEAR}-\d{{2}}(?:-\d{{2}})?|(?:{_MONTH}\.?\s+(?:\d{{1,2}}(?:st|nd|rd|th)?,?\s+)?)?{_YEAR})"
_PREP = (r"(?:since|from|after|before|until|till|through|thru|prior\s+to|starting(?:\s+(?:in|from))?|"
         r"beginning(?:\s+in)?|during|in|back\s+to|up\s+to|ending(?:\s+in)?)")
#: "as of 2020" is NOT a bound: it names a point in time (a snapshot), and either range reading would push a plan to
#: carry a limit the member may not mean, ending in a misleading STUDY_DATES_NOT_DONE. A missed check is the safer
#: miss: exec still enforces whatever the plan carries, and the answer states the dates it used.
_NUM = r"(?:\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty)"
_NOT_EVENT = r"(?!\s*(?:crash|low|high|peak|bottom|top))"
_ANCHOR_PREP = r"(?:since|from|starting\s+from|after|before|prior\s+to|until|till|up\s+to|through|thru)"
_EXT = r"(?:lows?|bottom|highs?|peak|top)"
#: (kind, pattern). kind says how the phrase's date(s) become required plan edges (`_expect`).
_PATTERNS = (
    # EVENT ANCHORS: "since the 2020 low", "after the March 2020 bottom", "since the low in March 2020"
    ("anchor", re.compile(rf"\b(?P<prep>{_ANCHOR_PREP})\s+the\s+(?:(?P<mon>{_MONTH})\.?\s+)?(?P<y>{_YEAR})\s+(?:market\s+)?"
                          rf"(?P<ext>{_EXT})\b", re.I)),
    ("anchor", re.compile(rf"\b(?P<prep>{_ANCHOR_PREP})\s+the\s+(?:market\s+)?(?P<ext>{_EXT})\s+(?:in|of)\s+"
                          rf"(?:(?P<mon>{_MONTH})\.?\s+)?(?P<y>{_YEAR})\b", re.I)),
    # "since the last 10% correction", "since the low of the last 10% correction" (a named point)
    ("correction", re.compile(rf"\b(?P<prep>{_ANCHOR_PREP})\s+the\s+(?:(?P<point>{_EXT})\s+of\s+the\s+)?"
                              rf"(?:last|latest|most\s+recent)\s+(?P<n>\d{{1,2}})\s?%\s+"
                              r"(?:correction|decline|drawdown|pullback|sell-?off)\b", re.I)),
    ("between", re.compile(rf"\bbetween\s+(?P<a>{_DATE})\s+and\s+(?P<b>{_DATE})\b{_NOT_EVENT}", re.I)),
    # two named periods compared ("2008 with 2022", "2008 and in 2022"): a PERIOD each, checked as one outer span
    ("pair", re.compile(rf"\b(?P<a>{_YEAR})\s+(?:and|with|vs\.?|versus|against)\s+(?:in\s+|during\s+)?(?P<b>{_YEAR})\b",
                        re.I)),
    ("range", re.compile(rf"\b(?P<a>{_YEAR})\s*(?:-|–|to|through|thru)\s*(?P<b>{_YEAR})\b", re.I)),
    ("decade", re.compile(r"\b(?:in|during|over)\s+the\s+(?P<a>(?:19[5-9]|20\d)0)'?s\b", re.I)),
    ("prefix", re.compile(rf"\b(?P<prep>pre|post)[- ]?(?P<a>{_YEAR})\b", re.I)),
    ("prep", re.compile(rf"\b(?P<prep>{_PREP})\s+(?:the\s+(?:start|end|beginning)\s+of\s+)?(?P<a>{_DATE})\b{_NOT_EVENT}",
                        re.I)),
    ("relative", re.compile(rf"\b(?:in|over|during|for|within|across)\s+the\s+(?:last|past|previous|prior)\s+"
                            rf"(?:{_NUM}\s+)?(?:years?|months?|weeks?|sessions?|trading\s+days|days|decades?|quarters?)\b",
                            re.I)),
    ("relative", re.compile(r"\b(?:year[- ]to[- ]date|ytd)\b", re.I)),
)


def _found(text: Any) -> list:
    """[(phrase lower-cased, kind, match)] in order; a phrase inside a longer one found at the same place is dropped."""
    if not isinstance(text, str) or not text:
        return []
    hits = [(m.start(), -len(m.group(0)), m.group(0).strip().lower(), kind, m)
            for kind, rx in _PATTERNS for m in rx.finditer(text)]
    # a prep whose DATE lies inside a between / range span defers to that span ("from 2022 to 2015" is the range
    # 2015..2022, sorted; never a start of 2022): the range names both edges, the prep only re-reads one of them
    spans = [(m.start(), m.end()) for _s, _n, _p, kind, m in hits if kind in ("between", "range")]
    hits = [h for h in hits if not (h[3] == "prep" and any(a <= h[4].start("a") < b for a, b in spans))]
    out: list = []
    for _s, _n, p, kind, m in sorted(hits, key=lambda h: (h[0], h[1])):
        if not any(p in q for q, _k, _m in out):
            out.append((p, kind, m))
    return out


def stated_in(text: Any) -> list:
    """The explicit time bounds in the member's words, as they wrote them (lower-cased), in order. [] when none."""
    return [p for p, _k, _m in _found(text)]


def _parse(v: str) -> Optional[tuple]:
    """A stated date -> (year, month or None, day or None)."""
    v = v.strip().lower()
    p = abs_parts(v)
    if p:
        return p
    m = re.match(rf"^(?P<mon>{_MONTH})\.?\s+(?:(?P<d>\d{{1,2}})(?:st|nd|rd|th)?,?\s+)?(?P<y>{_YEAR})$", v)
    if not m:
        return None
    y, mo = int(m.group("y")), _MONTHS[m.group("mon")[:3]]
    try:
        d = int(m.group("d")) if m.group("d") else None
        if d:
            date(y, mo, d)
    except ValueError:
        return None
    return y, mo, d


_START = {"since", "from", "starting", "starting in", "starting from", "beginning", "beginning in", "back to"}
_END_INCL = {"through", "thru", "ending", "ending in"}
_END_EITHER = {"until", "till", "up to"}          # inclusive or not: the member's words don't say


def _expect(kind: str, m) -> Optional[list]:
    """The plan edges a stated phrase requires: [(side "lo" | "hi", {acceptable ISO dates})], [] for a relative phrase
    (any bound will do), or None when its date cannot be read (then nothing is required beyond a bound)."""
    if kind == "relative":
        return []
    if kind == "pair":
        a, b = sorted((int(m.group("a")), int(m.group("b"))))
        return [("lo", {f"{a}-01-01"}), ("hi", {f"{b}-12-31"})]
    if kind == "decade":
        y = int(m.group("a"))
        return [("lo", {f"{y}-01-01"}), ("hi", {f"{y + 9}-12-31"})]
    a = _parse(m.group("a"))
    if a is None:
        return None
    first, last = first_day(*a), last_day(*a)
    if kind in ("between", "range"):
        b = _parse(m.group("b"))
        if b is None:
            return None
        # either order ("between 2022 and 2015"): sorted by DATE, so month and day forms sort too
        lo_p, hi_p = sorted((a, b), key=lambda p: first_day(*p))
        return [("lo", {first_day(*lo_p).isoformat()}), ("hi", {last_day(*hi_p).isoformat()})]
    prep = re.sub(r"\s+", " ", m.group("prep").lower())
    if prep == "post" or prep == "after":
        return [("lo", {(last + timedelta(days=1)).isoformat()})]
    if prep in ("pre", "before", "prior to"):
        return [("hi", {(first - timedelta(days=1)).isoformat()})]
    if prep in ("in", "during"):
        return [("lo", {first.isoformat()}), ("hi", {last.isoformat()})]
    if prep in _END_INCL:
        return [("hi", {last.isoformat()})]
    if prep in _END_EITHER:
        return [("hi", {last.isoformat(), (first - timedelta(days=1)).isoformat()})]
    return [("lo", {first.isoformat()})]          # since / from / starting / beginning / back to / as of


#: an anchored phrase's preposition -> the plan keys that carry it (since includes the anchor's session; after excludes it)
_ANCHOR_KEYS = {"since": ("from",), "from": ("from",), "starting from": ("from",), "after": ("after",),
                "before": ("before",), "prior to": ("before",), "through": ("to",), "thru": ("to",),
                "until": ("to", "before"), "till": ("to", "before"), "up to": ("to", "before")}
_LOW_WORDS = ("low", "lows", "bottom")


def _anchor_expect(kind: str, m) -> tuple:
    """(plan keys that may carry it, the anchor fields the plan must hold) for an anchored phrase."""
    keys = _ANCHOR_KEYS[re.sub(r"\s+", " ", m.group("prep").lower())]
    if kind == "correction":
        want = {"anchor": "correction", "depth": int(m.group("n"))}
        if m.group("point"):                     # the member named it: the plan must carry that point
            want["point"] = "low" if m.group("point").lower() in _LOW_WORDS else "peak"
        return keys, want
    y = m.group("y")
    window = f"{y}-{_MONTHS[m.group('mon').lower()[:3]]:02d}" if m.group("mon") else y
    return keys, {"anchor": "low" if m.group("ext").lower() in _LOW_WORDS else "high", "in": window}


def _anchor_problem(p: str, keys: tuple, want: dict, dates: Any) -> Optional[str]:
    have = [dates.get(k) for k in keys] if isinstance(dates, dict) else []
    if any(is_anchor(v) and all(v.get(f) == x for f, x in want.items()) for v in have):
        return None
    shape = json.dumps({keys[0]: want}, separators=(", ", ": "))
    return (f"The member's request anchors the dates to an event (\"{p}\"): carry it as the plan's top-level "
            f"\"dates\": {shape} (\"anchor\" resolved by UCT from the data; add \"symbol\" for another series than SPY"
            + (', and "point": "peak" or "low" only when the member names one' if want["anchor"] == "correction" else "")
            + "); never a guessed date. UCT states the date it resolves.")


def plan_problem(plan: Any, text: Any) -> Optional[str]:
    """Why a study plan does not carry the bound the member stated (a sentence the model can act on), else None.

    Each stated date is compared with the plan's RESOLVED edge in its own direction, exactly (AUDIT-2 on #3819):
    "since 2015" needs a start of 2015-01-01 ({"from": "2015"} or {"after": "2014"}), "before 2010" an end of
    2009-12-31 ({"before": "2010"} or {"to": "2009"}), "during 2022" both edges, "after March 2020" a start of
    2020-04-01. A RELATIVE side (-NY ...) never stands in for a stated date: it moves with today. A relative phrase
    ("in the last 5 years") needs only some bound."""
    found = _found(text)
    if not found:
        return None
    dates = plan.get("dates") if isinstance(plan, dict) else None
    # EVENT ANCHORS first: each needs its anchor on its own side (the date is the data's, so it is never compared)
    for p, kind, m in found:
        if kind in ("anchor", "correction"):
            keys, want = _anchor_expect(kind, m)
            why = _anchor_problem(p, keys, want, dates if isinstance(dates, dict) and not check(dates) else None)
            if why:
                return why
    found = [f for f in found if f[1] not in ("anchor", "correction")]
    if not found:
        return None
    quoted = ", ".join(f'"{p}"' for p, _k, _m in found[:3])
    fix = ('Carry it as the plan\'s top-level "dates": {"from"|"after": D, "to"|"before": D} '
           '(D = YYYY, YYYY-MM, YYYY-MM-DD or -NY/-NM/-NW/-NS; a date the member named is written as that date, never '
           'as -NY), e.g. since 2015 = {"from": "2015"}; UCT then enforces it on every step.')
    if not dates or check(dates):
        return f"The member's request limits the dates ({quoted}) but the study plan has no valid dates bound. {fix}"
    lo, hi = static(dates)
    have = {"lo": lo.isoformat() if lo else None, "hi": hi.isoformat() if hi else None}
    words = {"lo": "start", "hi": "end"}
    checks, periods = [], []
    for p, kind, m in found:
        exp = _expect(kind, m) or []
        # a PERIOD names both edges (in / during Y, a decade, a compared pair); two or more periods are disjoint
        # (compared) and checked as ONE outer span: the earliest start to the latest end (AUDIT-2 follow-up)
        if kind in ("pair", "decade") or (len(exp) == 2 and kind == "prep"):
            periods.append((p, exp))
        else:
            checks += [(p, side, ok) for side, ok in exp]
    if len(periods) >= 2:
        los = [next(iter(ok)) for _p, e in periods for side, ok in e if side == "lo"]
        his = [next(iter(ok)) for _p, e in periods for side, ok in e if side == "hi"]
        span = ", ".join(p for p, _e in periods)
        checks += [(span, "lo", {min(los)}), (span, "hi", {max(his)})]
    else:
        checks += [(p, side, ok) for p, e in periods for side, ok in e]
    for p, side, ok in checks:
        if have[side] not in ok:
            return (f"The member's request limits the dates (\"{p}\"): the plan's {words[side]} must be "
                    f"{' or '.join(sorted(ok))}, but it is {have[side] or 'not a stated date'}. {fix}")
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


#: B1 (blind review of #4163): a research op's date window is DECLARED by its capability (`dateWindow: {lo, hi}`, the arg
#: names of its lower / upper date edge), never guessed from arg names: drawing.duplicateTo, chartSetup.copyLook and
#: indicatorCopy.copyTo have a NON-date string `from` (the source chart). The declaration is honoured only when each
#: named edge is a string-typed arg of that capability's own schema; anything else declares no window.
def window_of(cap: Any) -> tuple:
    """(lo arg name or None, hi arg name or None) from a manifest entry's `dateWindow`, checked against its args schema."""
    if not isinstance(cap, dict) or not isinstance(cap.get("dateWindow"), dict):
        return None, None
    props = ((cap.get("args") or {}).get("properties") or {}) if isinstance(cap.get("args"), dict) else {}

    def ok(k):
        t = props.get(k, {}).get("type") if isinstance(k, str) and isinstance(props.get(k), dict) else None
        return t == "string" or (isinstance(t, list) and "string" in t)
    lo, hi = cap["dateWindow"].get("lo"), cap["dateWindow"].get("hi")
    lo, hi = (lo if ok(lo) else None), (hi if ok(hi) else None)
    return (lo, hi) if (lo or hi) else (None, None)


def _edge(v: Any, side: str) -> Optional[str]:
    """An arg value read as a resolved edge (YYYY, YYYY-MM or YYYY-MM-DD -> the first / last day), else None."""
    m = ABS_RE.match(v.strip()) if isinstance(v, str) else None
    if not m:
        return None
    y, mo, d = int(m.group(1)), int(m.group(2)) if m.group(2) else None, int(m.group(3)) if m.group(3) else None
    try:
        return (first_day(y, mo, d) if side == "lo" else last_day(y, mo, d)).isoformat()
    except ValueError:
        return None


def op_window_problem(action: str, window: tuple, args: Any, text: Any) -> Optional[str]:
    """Why a research op whose args carry a date window does not carry the bound the member stated, else None (a sentence
    the model can act on; it quotes only the member's date phrase and the expected ISO dates, never a market value).
    Exactly plan_problem's comparison (each stated date against the op's resolved edge, in its own direction); a RELATIVE
    phrase needs no particular date; an EVENT-anchored phrase ("since the March 2020 low") is never forced onto a plain
    date arg (UCT resolves anchors, a guessed date would be worse), so the op is then not checked at all."""
    lo_k, hi_k = window if isinstance(window, tuple) and len(window) == 2 else (None, None)
    if not (lo_k or hi_k) or not isinstance(args, dict):
        return None
    found = _found(text)
    if not found or any(k in ("anchor", "correction") for _p, k, _m in found):
        return None
    have = {"lo": _edge(args.get(lo_k), "lo") if lo_k else None, "hi": _edge(args.get(hi_k), "hi") if hi_k else None}
    key = {"lo": lo_k, "hi": hi_k}
    checks, periods = [], []
    for p, kind, m in found:
        exp = _expect(kind, m) or []
        if kind in ("pair", "decade") or (len(exp) == 2 and kind == "prep"):
            periods.append((p, exp))
        else:
            checks += [(p, side, ok) for side, ok in exp]
    if len(periods) >= 2:
        los = [next(iter(ok)) for _p, e in periods for side, ok in e if side == "lo"]
        his = [next(iter(ok)) for _p, e in periods for side, ok in e if side == "hi"]
        span = ", ".join(p for p, _e in periods)
        checks += [(span, "lo", {min(los)}), (span, "hi", {max(his)})]
    else:
        checks += [(p, side, ok) for p, e in periods for side, ok in e]
    for p, side, ok in checks:
        if not key[side]:
            continue                                  # this tool has no such edge: nothing to carry it in
        if have[side] not in ok:
            return (f"The member's request limits the dates (\"{p}\"): {action}'s {key[side]} must be "
                    f"{' or '.join(sorted(ok))} (YYYY-MM-DD), but it is {have[side] or 'not set'}. "
                    "Write the date the member named, exactly; never a guessed or relative date.")
    return None
