"""Calendar studies (P3 seasonality, 2026-12-04): `calendar_events`, a held-only EVENT SOURCE that turns one calendar
rule from a CLOSED set into dated events on the NYSE calendar (`session_calendar`: its sessions, its named holidays and
its 1 pm half-days), never weekday arithmetic. The events feed the existing `stats` / `forward` / `stats.split`: there
is no statistics code here.

calendar_events  {s: one price CLOSE series}  ->  events
  args {rule, month?, quarter?, weekday?, n?, of?, holiday?, years?}
    rule  month           every <month>, all of its sessions                       month 1-12
          quarter         every Q<k>, all of its sessions                          quarter 1-4
          first_sessions  the first n sessions of every month / quarter / year      n 1-10, of
          last_sessions   the last n sessions of every month / quarter / year       n 1-10, of
          before_holiday  the n sessions right before a named NYSE holiday          n 1-10, holiday
          after_holiday   the n sessions right after it                             n 1-10, holiday
          holiday_week    the sessions of the Monday-to-Friday week holding it      holiday
          weekday         every <weekday> that is an NYSE session (one session)     weekday mon..fri
    years all (default) | election | midterm. FIXED RULE, stated in the answer: an election year is a US presidential
          election year, every year divisible by 4; a midterm year is an even year not divisible by 4.
    holiday one of HOLIDAYS (or `any`: every scheduled one). A holiday the NYSE calendar does not hold is REFUSED BY
          NAME (the market is open that day, so there is no closure to count from).

WINDOW rules (all but weekday): one row per window, measured CLOSE TO CLOSE from the last session before the window
(`entry`) to the window's last session (`exit`), as `close.window` (percent). A window still running (its last session
after the latest stored close) is TOO RECENT, one whose entry is before the stored history BEFORE HISTORY, one with no
stored close on its entry or exit MISSING: each counted (`meta.coverage`), its outcome left blank, never filled. A window
belongs to the year of its month, quarter or holiday. Windows of one rule are checked for shared sessions (`overlapping`):
month / quarter / first / last / week windows never share one; only `any` holiday with a large n can.
WEEKDAY: one-session events with no outcome of their own; `forward` measures them, with its overlap counting
(`non_overlapping` skips the overlapping ones).
DATES (study/bounds.py): a window counts only when it lies WHOLLY inside the plan's dates; one cut by them is counted
(`cut_by_dates`), never measured over part of its sessions.
HALF-DAYS are real (short) sessions: they count as sessions of a window, and how many windows hold one is stated.
"""
from __future__ import annotations

import math
import re
from bisect import bisect_left, bisect_right
from datetime import date, timedelta
from typing import Optional

from api.services.uct_agent.study import bounds as B
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.ops import (AFTER_EVENT, SERIES_REF1, OpRefused, OpSpec, Result, Table, read_source,
                                              reads_nothing, register_op)
from api.services.uct_agent.study.ops import series_ops as SO

RULES = ("month", "quarter", "first_sessions", "last_sessions", "before_holiday", "after_holiday", "holiday_week",
         "weekday")
WINDOW_RULES = frozenset(RULES) - {"weekday"}
HOLIDAY_RULES = frozenset({"before_holiday", "after_holiday", "holiday_week"})
OF = ("month", "quarter", "year")
YEARS = ("all", "election", "midterm")
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri")
WEEKDAY_WORDS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday")
MONTH_WORDS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
               "November", "December")
MAX_N = 10
#: the outcome column of a window rule
WINDOW_KEY = "close.window"

#: THE named holidays (key -> (member name, the NYSE calendar's own names for its closures)). Built from the names the
#: calendar dataset holds (app/src/lib/marketClock/market_calendar.json); a test holds every SCHEDULED name it carries
#: to exactly one key here, and every name left over to an unscheduled closure (UNSCHEDULED).
HOLIDAYS = {
    "new_year": ("New Year's Day", ("New Year's Day", "New Year's Day (observed)")),
    "mlk": ("Martin Luther King, Jr. Day", ("Martin Luther King, Jr. Day",)),
    "presidents": ("Presidents' Day (Washington's Birthday)", ("Washington's Birthday",)),
    "good_friday": ("Good Friday", ("Good Friday",)),
    "memorial": ("Memorial Day", ("Memorial Day",)),
    "juneteenth": ("Juneteenth", ("Juneteenth National Independence Day",
                                  "Juneteenth National Independence Day (observed)")),
    "independence": ("Independence Day", ("Independence Day", "Independence Day (observed)")),
    "labor": ("Labor Day", ("Labor Day",)),
    "thanksgiving": ("Thanksgiving Day", ("Thanksgiving Day",)),
    "christmas": ("Christmas Day", ("Christmas Day", "Christmas Day (observed)")),
}
ANY_HOLIDAY = "any"
#: closures the calendar holds that are NOT a recurring holiday (never a `holiday`, never part of `any`)
UNSCHEDULED = re.compile(r"^(Closed after the September 11 attacks|Hurricane Sandy|National Day of Mourning .*)$")
_HOLIDAY_ARG = re.compile(r"^[a-z][a-z_]{1,29}$")


# ── args ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _int_in(v, lo: int, hi: int) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi


def _args(a: dict) -> Optional[str]:
    if not set(a) <= {"rule", "month", "quarter", "weekday", "n", "of", "holiday", "years"}:
        return "calendar_events takes rule, month, quarter, weekday, n, of, holiday and years"
    r = a.get("rule")
    if r not in RULES:
        return "rule is " + ", ".join(RULES)
    need = {"month": {"month"}, "quarter": {"quarter"}, "first_sessions": {"n", "of"}, "last_sessions": {"n", "of"},
            "before_holiday": {"n", "holiday"}, "after_holiday": {"n", "holiday"}, "holiday_week": {"holiday"},
            "weekday": {"weekday"}}[r]
    extra = set(a) - need - {"rule", "years"}
    if extra or not need <= set(a):
        return f"rule {r} takes {', '.join(sorted(need))} (and years)"
    if "month" in a and not _int_in(a["month"], 1, 12):
        return "month is 1 to 12"
    if "quarter" in a and not _int_in(a["quarter"], 1, 4):
        return "quarter is 1 to 4"
    if "n" in a and not _int_in(a["n"], 1, MAX_N):
        return f"n is 1 to {MAX_N} sessions"
    if "of" in a and a["of"] not in OF:
        return "of is month, quarter or year"
    if "weekday" in a and a["weekday"] not in WEEKDAYS:
        return "weekday is " + ", ".join(WEEKDAYS)
    if "holiday" in a and (not isinstance(a["holiday"], str) or not _HOLIDAY_ARG.match(a["holiday"])):
        return "holiday is a holiday key: " + ", ".join(list(HOLIDAYS) + [ANY_HOLIDAY])
    if a.get("years", "all") not in YEARS:
        return "years is all, election or midterm"
    return None


def year_ok(y: int, years: str) -> bool:
    """THE year-type rule (stated in the answer): election = divisible by 4; midterm = even, not divisible by 4."""
    if years == "election":
        return y % 4 == 0
    if years == "midterm":
        return y % 2 == 0 and y % 4 != 0
    return True


# ── the calendar ───────────────────────────────────────────────────────────────────────────────────────────────

def _cal():
    from api.services import session_calendar as sc
    return sc.calendar()


def sessions_through_horizon() -> tuple:
    """Every NYSE session the shared calendar holds (through its horizon): windows are cut from THIS, so a period's
    last sessions are known before they trade."""
    from api.services import session_calendar as sc
    return T.calendar_through(sc.horizon().isoformat())


def holiday_dates(key: str) -> list:
    """[(closure date ISO, the calendar's name)] for a holiday key (or `any`), ascending. Refused BY NAME when the NYSE
    calendar holds no such holiday."""
    if key == ANY_HOLIDAY:
        names = {n for _k, (_m, ns) in HOLIDAYS.items() for n in ns}
    elif key in HOLIDAYS:
        names = set(HOLIDAYS[key][1])
    else:
        said = key.replace("_", " ").strip().title()
        held = ", ".join(m for m, _ns in HOLIDAYS.values())
        raise OpRefused("unknown_holiday", f"the NYSE calendar has no {said} market holiday (the exchange trades that "
                        f"day), so there is no closure to count sessions from. The holidays it holds: {held}",
                        "refused", "rail")
    return sorted((d.isoformat(), n) for d, n in _cal().holidays.items() if n in names)


def _base_name(n: str) -> str:
    return n.replace(" (observed)", "")


def _quarter(d: str) -> int:
    return (int(d[5:7]) - 1) // 3 + 1


def _period_key(d: str, of: str) -> tuple:
    return (int(d[:4]),) if of == "year" else (int(d[:4]), int(d[5:7])) if of == "month" else (int(d[:4]), _quarter(d))


def _period_label(k: tuple, of: str) -> str:
    if of == "year":
        return str(k[0])
    if of == "month":
        return f"{MONTH_WORDS[k[1] - 1][:3]} {k[0]}"
    return f"Q{k[1]} {k[0]}"


def windows(a: dict, cal: tuple) -> list:
    """[{"year", "label", "sessions": [ISO...]}] for a rule, over the sessions `cal`, ascending by first session."""
    r, out = a["rule"], []
    if r in ("month", "quarter", "first_sessions", "last_sessions"):
        of = {"month": "month", "quarter": "quarter"}.get(r) or a["of"]
        groups: dict = {}
        for d in cal:
            groups.setdefault(_period_key(d, of), []).append(d)
        for k, ss in groups.items():
            if r == "month" and k[1] != a["month"] or r == "quarter" and k[1] != a["quarter"]:
                continue
            if r in ("first_sessions", "last_sessions"):
                if len(ss) < a["n"]:
                    continue
                ss = ss[: a["n"]] if r == "first_sessions" else ss[-a["n"]:]
            out.append({"year": k[0], "label": _period_label(k, of), "sessions": list(ss)})
    elif r in HOLIDAY_RULES:
        for hd, name in holiday_dates(a["holiday"]):
            y, nm = int(hd[:4]), _base_name(name)
            if r == "before_holiday":
                i = bisect_left(cal, hd)
                ss = list(cal[max(0, i - a["n"]): i]) if i >= a["n"] else []
            elif r == "after_holiday":
                i = bisect_right(cal, hd)
                ss = list(cal[i: i + a["n"]]) if i + a["n"] <= len(cal) else []
            else:
                day = date.fromisoformat(hd)
                mon = (day - timedelta(days=day.weekday())).isoformat()
                fri = (day + timedelta(days=4 - day.weekday())).isoformat()
                ss = list(cal[bisect_left(cal, mon): bisect_right(cal, fri)])
            if ss:
                out.append({"year": y, "label": f"{nm} {y}" + (" week" if r == "holiday_week" else ""), "sessions": ss})
    else:                                                       # weekday: one-session events
        wd = WEEKDAYS.index(a["weekday"])
        out = [{"year": int(d[:4]), "label": WEEKDAY_WORDS[wd], "sessions": [d]}
               for d in cal if date.fromisoformat(d).weekday() == wd]
    out.sort(key=lambda w: w["sessions"][0])
    return [w for w in out if year_ok(w["year"], a.get("years", "all"))]


# ── the member's words for a rule (the noun the answer counts, and the rule line) ─────────────────────────────────

def _holiday_words(a: dict) -> str:
    return "an NYSE market holiday" if a["holiday"] == ANY_HOLIDAY else HOLIDAYS[a["holiday"]][0]


def noun(a: dict) -> str:
    """What one row is, plural, in the member's words: "Decembers", "election-year fourth quarters", "Mondays"."""
    r = a["rule"]
    pre = {"election": "election-year ", "midterm": "midterm-year "}.get(a.get("years", "all"), "")
    if r == "month":
        return f"{pre}{MONTH_WORDS[a['month'] - 1]}s"
    if r == "quarter":
        return f"{pre}{('first', 'second', 'third', 'fourth')[a['quarter'] - 1]} quarters"
    if r == "weekday":
        return f"{pre}{WEEKDAY_WORDS[WEEKDAYS.index(a['weekday'])]}s"
    if r == "holiday_week":
        return f"{pre}{_holiday_words(a)} weeks"
    sess = f"{a['n']} session{'s' if a['n'] != 1 else ''}"
    if r in ("first_sessions", "last_sessions"):
        return f"{pre}windows of the {r.split('_')[0]} {sess} of each {a['of']}"
    return f"{pre}windows of the {sess} {'before' if r == 'before_holiday' else 'after'} {_holiday_words(a)}"


def rule_words(a: dict) -> str:
    r = a["rule"]
    if r == "month":
        return f"every {MONTH_WORDS[a['month'] - 1]}, all of its sessions"
    if r == "quarter":
        q = a["quarter"]
        return f"every Q{q} ({MONTH_WORDS[3 * q - 3]} to {MONTH_WORDS[3 * q - 1]}), all of its sessions"
    if r == "weekday":
        return f"every {WEEKDAY_WORDS[WEEKDAYS.index(a['weekday'])]} that is an NYSE session"
    if r == "holiday_week":
        return f"the Monday-to-Friday week holding {_holiday_words(a)}, its sessions only"
    sess = f"{a['n']} session{'s' if a['n'] != 1 else ''}"
    if r in ("first_sessions", "last_sessions"):
        return f"the {r.split('_')[0]} {sess} of every {a['of']}"
    return f"the {sess} right {'before' if r == 'before_holiday' else 'after'} {_holiday_words(a)}"


# ── the operator ───────────────────────────────────────────────────────────────────────────────────────────────

def _meets(f0: str, f1: str, b: Optional[dict]) -> bool:
    """A window [f0, f1] sharing at least one day with the dates `b` (only called for one not wholly inside them)."""
    return bool(b) and (b["to"] is None or f0 <= b["to"]) and (b["from"] is None or f1 >= b["from"])


def _ret(p0, p1) -> Optional[float]:
    ok = all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in (p0, p1))
    return (p1 / p0 - 1.0) * 100.0 if ok and p0 > 0 else None


def _calendar_events(inputs: dict, a: dict, ctx: dict) -> Result:
    s = inputs["s"]
    fields = SO._field(s)
    if fields != ["close"]:
        raise OpRefused("calendar_needs_close", "a calendar study measures a price series' closes: read its close "
                        "field", "refused", "rail")
    info = SO._today(s)
    today, first = info["today"], info["first"]
    cal = sessions_through_horizon()
    wins = [w for w in windows(a, cal) if w["sessions"][-1] >= first and w["sessions"][0] <= today]
    b, cut, kept = ctx.get("bound"), 0, []
    for w in wins:
        f0, f1 = w["sessions"][0], w["sessions"][-1]
        if B.inside(f0, b) and B.inside(f1, b):
            kept.append(w)
        elif _meets(f0, f1, b):
            cut += 1
    point = a["rule"] == "weekday"
    from api.services.uct_agent.study import display as D
    half = {d.isoformat() for d in _cal().early_closes}
    src_col = next((c for c in s.columns if c["key"] == "close"), {"key": "close"})
    cols = [{"key": "date", "type": "date", "role": "event"}, {"key": "period", "type": "text", "label": "Occurrence"}]
    if not point:
        cols += [{"key": "entry", "type": "date", "label": "Close before the window"},
                 {"key": "exit", "type": "date", "role": "exit"},
                 {"key": "sessions", "type": "count", "label": "Sessions"}]
    cols.append({"key": "half_days", "type": "count", "label": "Half-day sessions"})
    if not point:
        d = D.derived(src_col, "return", direction="after")
        cols.append({"key": WINDOW_KEY, "type": "percent", "source": read_source(s, "close"), **d, **AFTER_EVENT,
                     "label": f"{d.get('of_label') or 'Close'}: return over the window"})
    rows, cov = [], {"too_recent": 0, "before_history": 0, "missing": 0, "overlapping": 0}
    if not point and b and b.get("from"):
        # R4 2026-12-05: a window the member's dates ask for that ends BEFORE the stored history is counted, never
        # dropped silently (it was filtered out above with no trace); an unbounded study names no years before history
        cov["before_history"] += sum(1 for w in windows(a, cal) if w["sessions"][-1] < first
                                     and B.inside(w["sessions"][0], b) and B.inside(w["sessions"][-1], b))
    known = SO._aligned(s, "close", [d for d in cal if first <= d <= today])[0] if not point else {}
    last = max((d for d, v in known.items() if v is not None), default="")
    idx = {d: i for i, d in enumerate(cal)}
    prev_end, half_windows = None, 0
    for w in kept:
        ss = w["sessions"]
        k = sum(1 for d in ss if d in half)
        half_windows += 1 if k else 0
        row = {"date": ss[0], "period": w["label"], "half_days": k}
        if point:
            rows.append(row)
            continue
        if prev_end is not None and ss[0] <= prev_end:
            cov["overlapping"] += 1
        prev_end = max(prev_end or ss[-1], ss[-1])
        entry = cal[idx[ss[0]] - 1] if idx[ss[0]] > 0 else None
        row.update(entry=entry, exit=ss[-1], sessions=len(ss))
        val = None
        if entry is None or entry < first:
            cov["before_history"] += 1
        elif ss[-1] > last:
            cov["too_recent"] += 1
        else:
            val = _ret(known.get(entry), known.get(ss[-1]))
            if val is None:
                cov["missing"] += 1
        row[WINDOW_KEY] = val
        rows.append(row)
    meta = SO._merge_meta(s)
    searched = [w["sessions"] for w in kept]
    meta["window_used"] = ({"from": searched[0][0], "to": searched[-1][-1]} if searched else {"from": None, "to": None})
    closed = 0
    if point:
        wd = WEEKDAYS.index(a["weekday"])
        closed = sum(1 for dd in _cal().holidays if dd.weekday() == wd and first <= dd.isoformat() <= today
                     and B.inside(dd.isoformat(), b) and year_ok(dd.year, a.get("years", "all")))
    no_closure = []
    if a["rule"] in HOLIDAY_RULES and a["holiday"] != ANY_HOLIDAY:
        held_years = {int(d[:4]) for d, _n in holiday_dates(a["holiday"])}
        y0, y1 = int(first[:4]), int(today[:4])
        no_closure = [y for y in range(y0, y1 + 1) if y not in held_years and year_ok(y, a.get("years", "all"))
                      and B.inside(f"{y}-12-31", b) and B.inside(f"{y}-01-01", b)]
    meta["calendar"] = {"args": dict(a), "noun": noun(a), "rule": rule_words(a), "point": point, "n": len(rows),
                        "half_day_windows": half_windows, "cut_by_dates": cut, "closed_weekdays": closed,
                        "no_closure_years": len(no_closure)}
    if not point:
        meta["coverage"] = dict(cov)
        # the measured series' dated start beside its before_history count (2026-12-05: never an undated count)
        meta["outcome_starts"] = [SO.outcome_start(s)]
    counts = {"events": len(rows), "half_day_windows": half_windows, "cut_by_dates": cut}
    if not point:
        counts.update(measured=sum(1 for r in rows if r.get(WINDOW_KEY) is not None), **cov)
    else:
        counts["closed_weekdays"] = closed
    if no_closure:
        counts["no_closure_years"] = len(no_closure)
    sources = s.sources | ({read_source(s, "close")} - {None} if not point else frozenset())
    return Result(Table(type="events", columns=cols, rows=rows, ordered=True, sources=frozenset(sources), meta=meta),
                  counts=counts, notes=list(meta["notes"]))


register_op(OpSpec("calendar_events", {"s": (SERIES_REF1, "series")}, "events", _calendar_events, _args,
                   reads=reads_nothing))
