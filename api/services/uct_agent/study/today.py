"""What "today" means per dataset, relative date tokens, and the freshness label (design §4).

* The model never computes a date. A plan writes tokens and code resolves them on the NYSE calendar
  (`session_calendar`):
    `today`  the dataset's own latest basis-eligible session (below)
    `-NM` / `-NW` / `-NS`  N calendar months / weeks / sessions back from that `today`, snapped to the session on or
                           before
    `YYYY-MM-DD`  absolute, snapped the same way
  Windows: `{"from": tok, "to": tok}` or `{"around": tok, "tol": "NS"}` (that many sessions either side).
* "today" per dataset (`final` basis, the default):
    price.daily    the latest COMPLETED session. A stored row dated after it (a developing bar) is dropped, never used.
    breadth.daily  the sealed watermark (`breadth_reads.sealed_series` already drops later sessions).
  The answer states the date, the basis, how many completed sessions it is behind, and STALE past the dataset's
  limit. Nothing is substituted: not another dataset, universe, basis or date.
* Eras: price history before the research floor (the pre-Massive graft, licensing T-71 X, owner O-5's default) is
  CUT from the range and the cut is stated.
`now_et()` is the one clock (patched by tests).
"""
from __future__ import annotations

import functools
import re
from datetime import date, datetime, timedelta
from typing import Any, Optional

try:
    from zoneinfo import ZoneInfo
    ET = ZoneInfo("America/New_York")
except Exception:  # pragma: no cover
    ET = None

CAL_FIRST = "2000-01-03"
#: completed sessions a dataset may trail the market by before it is labelled stale (as_of series use their own
#: max_staleness_days instead). Breadth finalizes the evening AFTER each session, so one behind is normal.
MAX_BEHIND_SESSIONS = {"price.daily": 1, "breadth.daily": 2,
                       # weekly, Tuesday data released Friday: up to 14 days old is current (COT_MAX_STALENESS_DAYS)
                       "cot.positioning": 10,
                       # per agency release; the coarsest cadence served is quarterly. The econ registry's per-series
                       # max_age_days (the adapter's staleness) is the finer rule inside the series itself.
                       "econ.series": 66}
#: O-5 default: research excludes price history before this session (the yfinance graft, T-71 X).
ERA_FLOOR = {"price.daily": "2003-09-10"}
MAX_TOKEN_N = 600

TOKEN_RE = re.compile(r"^(today|-(\d{1,3})([MWS])|\d{4}-\d{2}-\d{2})$")
TOL_RE = re.compile(r"^(\d{1,3})S$")


def now_et() -> datetime:
    return datetime.now(ET)


@functools.lru_cache(maxsize=4)
def _calendar(last: str) -> tuple:
    """NYSE sessions from CAL_FIRST through `last`, from the shared calendar (`session_calendar`), where it has
    coverage. Written here, not imported from event_study (another team's private helper)."""
    from api.services import session_calendar as sc
    d, end, out = date.fromisoformat(CAL_FIRST), date.fromisoformat(last), []
    while d <= end:
        if sc.covers(d) and sc.is_trading_day(d):
            out.append(d.isoformat())
        d += timedelta(days=1)
    return tuple(out)


def calendar_through(last: str) -> tuple:
    return _calendar(last)


def latest_completed_session(now: Optional[datetime] = None) -> str:
    """Today if it is a trading day whose regular session has closed, else the previous trading day."""
    from api.services import session_calendar as sc
    now = now or now_et()
    d = now.astimezone(ET).date() if ET else now.date()
    close = sc.close_time(d) if sc.covers(d) else None
    if close is not None and now >= close:
        return d.isoformat()
    cal = calendar_through(d.isoformat())
    prior = [x for x in cal if x < d.isoformat()]
    return prior[-1] if prior else CAL_FIRST


def on_or_before(cal, d: str) -> Optional[str]:
    lo, hi, ans = 0, len(cal) - 1, None
    while lo <= hi:
        mid = (lo + hi) // 2
        if cal[mid] <= d:
            ans, lo = cal[mid], mid + 1
        else:
            hi = mid - 1
    return ans


def first_on_or_after(cal, d: str) -> Optional[str]:
    lo, hi = 0, len(cal)
    while lo < hi:
        mid = (lo + hi) // 2
        if cal[mid] < d:
            lo = mid + 1
        else:
            hi = mid
    return cal[lo] if lo < len(cal) else None


def sessions_between(cal, a: str, b: str) -> int:
    """Completed sessions in (a, b]; 0 when b <= a."""
    return sum(1 for x in cal if a < x <= b)


# ── tokens (pure checks + resolution) ───────────────────────────────────────────────────────────────────────────

def check_token(t: Any) -> Optional[str]:
    if not isinstance(t, str) or not TOKEN_RE.match(t):
        return "a date is today, -NM, -NW, -NS or YYYY-MM-DD"
    m = TOKEN_RE.match(t)
    if m.group(2) and int(m.group(2)) > MAX_TOKEN_N:
        return f"at most {MAX_TOKEN_N} back"
    if len(t) == 10 and t[4] == "-":
        try:
            date.fromisoformat(t)
        except ValueError:
            return "not a real date"
    return None


def check_window(w: Any) -> Optional[str]:
    if not isinstance(w, dict):
        return "a window is {from, to} or {around, tol}"
    if set(w) == {"from", "to"}:
        return check_token(w["from"]) or check_token(w["to"])
    if set(w) == {"around", "tol"}:
        if not isinstance(w["tol"], str) or not TOL_RE.match(w["tol"]) or int(w["tol"][:-1]) > 60:
            return "tol is NS, at most 60 sessions"
        return check_token(w["around"])
    return "a window is {from, to} or {around, tol}"


def resolve(token: str, anchor: str, cal) -> Optional[str]:
    """A token to a session on the calendar `cal` (ascending), relative to `anchor` (the dataset's today)."""
    from api.services import session_calendar as sc
    if token == "today":
        return on_or_before(cal, anchor)
    m = TOKEN_RE.match(token)
    if m and m.group(2):
        n, unit = int(m.group(2)), m.group(3)
        a = date.fromisoformat(anchor)
        if unit == "M":
            return on_or_before(cal, sc.add_months(a, -n).isoformat())
        if unit == "W":
            return on_or_before(cal, (a - timedelta(days=7 * n)).isoformat())
        base = on_or_before(cal, anchor)
        idx = list(cal).index(base) if base else -1
        return cal[idx - n] if idx - n >= 0 else None
    return on_or_before(cal, token)


def resolve_start(token: str, anchor: str, cal) -> Optional[str]:
    """A window START: the first session ON OR AFTER the date (2026-12-03: `{"from": "2015-01-01"}`, a holiday, began on
    2014-12-31 and reported an event that day). `today` and `-NS` already name a session."""
    from api.services import session_calendar as sc
    m = TOKEN_RE.match(token)
    if token == "today" or (m and m.group(3) == "S"):
        return resolve(token, anchor, cal)
    if m and m.group(2):
        n, unit, a = int(m.group(2)), m.group(3), date.fromisoformat(anchor)
        d = sc.add_months(a, -n) if unit == "M" else a - timedelta(days=7 * n)
        token = d.isoformat()
    s = first_on_or_after(cal, token)
    return s if s is not None and s <= anchor else None


def resolve_window(w: dict, anchor: str, cal) -> Optional[tuple]:
    """(start, end) sessions: a `from` moves to the first session on or after its date, a `to` to the last on or before."""
    if "from" in w:
        a, b = resolve_start(w["from"], anchor, cal), resolve(w["to"], anchor, cal)
        return (a, b) if a and b and a <= b else None
    c = resolve(w["around"], anchor, cal)
    if c is None:
        return None
    tol = int(w["tol"][:-1])
    lst = list(cal)
    i = lst.index(c)
    return lst[max(0, i - tol)], lst[min(len(lst) - 1, i + tol)]


# ── today, per dataset ──────────────────────────────────────────────────────────────────────────────────────────

def finalize_rows(ds_id: str, rows: list, now: Optional[datetime] = None) -> tuple:
    """(rows usable as `final`, today info, notes). Drops a developing bar, cuts a closed era, labels staleness."""
    now = now or now_et()
    completed = latest_completed_session(now)
    notes = []
    dropped = [r for r in rows if r[0] > completed]
    rows = [r for r in rows if r[0] <= completed]
    if dropped:
        notes.append("the session in progress is not used; this is the last completed session")
    floor = ERA_FLOOR.get(ds_id)
    if floor and rows and rows[0][0] < floor:
        rows = [r for r in rows if r[0] >= floor]
        notes.append(f"history before {floor} is excluded from research")
    if not rows:
        return rows, None, notes
    through = rows[-1][0]
    cal = calendar_through(completed)
    behind = sessions_between(cal, through, completed)
    limit = MAX_BEHIND_SESSIONS.get(ds_id)
    stale = limit is not None and behind > limit
    info = {"today": through, "basis": "final", "behind": behind, "stale": stale, "today_et": now.date().isoformat(),
            "first": rows[0][0]}
    return rows, info, notes


def label(info: dict) -> str:
    """The member's freshness label for one dataset: "final · {date}", plus how far behind and STALE."""
    if info.get("period_type"):         # company results by fiscal period (study/periods.py)
        s = f"latest {'fiscal year' if info['period_type'] == 'annual' else 'quarter'} ended {info['today']}"
        if info.get("filed"):
            s += f", filed {info['filed']}"
        return s + (", stale" if info.get("stale") else "")
    s = f"final · {info['today']}"
    if info.get("behind"):
        s += f", {info['behind']} session{'s' if info['behind'] != 1 else ''} behind"
    if info.get("stale"):
        s += ", stale"
    return s
