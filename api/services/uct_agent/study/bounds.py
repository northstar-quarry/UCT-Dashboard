"""The plan-level DATE BOUND of a study (live 2026-12-03: "... since 2015?" reported 2007 and 2008 events).

  plan["dates"] = {"from" | "after": D, "to" | "before": D}      (at least one side; at most one key per side)
  D = "YYYY" | "YYYY-MM" | "YYYY-MM-DD" | "-NY" | "-NM" | "-NW" | "-NS" (back from the latest completed session)
      | "today" (an end only)

`from` / `to` are INCLUSIVE of the whole year or month named ("from 2015" = 2015-01-01, "to 2020" = 2020-12-31);
`after` / `before` EXCLUDE it ("after March 2020" = 2020-04-01 on, "before 2010" = up to 2009-12-31). The model writes
the member's own words in that form; code resolves them (the model never computes a date).

THE RULE the executor enforces (exec.py), for every step:
* every REPORTED event, row or period is inside the bound: a step whose output would show one outside it fails closed
  (`outside_dates`), never silently wider;
* look-back and warm-up data may be READ before the bound (a moving average, a backward change, a year-over-year base,
  a series a step measures from), and a series a step measures is never cut;
* an event inside the bound is measured over its FULL forward horizon, even where that runs past the end bound; a
  horizon that runs past the series' latest session is too recent to measure (excluded and counted, as always);
* the answer states the dates asked and the dates actually used, from the data (`window_sentence`).

The grammar, and the check of a plan against the member's stated bound, are api/services/uct_agent/date_bounds.py
(re-exported here: check, stated_in, plan_problem, plan_of_op).
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Optional

from api.services.uct_agent import date_bounds as D
from api.services.uct_agent.date_bounds import check, plan_of_op, plan_problem, stated_in  # noqa: F401 — re-exported

#: date keys a reported row is dated by: a session's `date`, a company period's `period_end`
DATE_KEYS = ("date", "period_end")


# ── resolution (the executor's, once per plan) ────────────────────────────────────────────────────────────────

def _relative(v: str, anchor: str) -> str:
    from api.services import session_calendar as sc
    from api.services.uct_agent.study import today as T
    n, unit = int(v[1:-1]), v[-1]
    a = date.fromisoformat(anchor)
    if unit == "Y":
        try:
            return a.replace(year=a.year - n).isoformat()
        except ValueError:                       # 29 February
            return a.replace(year=a.year - n, day=28).isoformat()
    if unit == "M":
        return sc.add_months(a, -n).isoformat()
    if unit == "W":
        return (a - timedelta(days=7 * n)).isoformat()
    cal = list(T.calendar_through(anchor))
    return cal[max(0, len(cal) - 1 - n)]


def resolve(dates: Optional[dict], now=None) -> Optional[dict]:
    """{"from": ISO | None, "to": ISO | None} (inclusive calendar dates), or None when there is no bound. Relative
    values count back from the latest completed NYSE session (`today.latest_completed_session`)."""
    if not dates:
        return None
    from api.services.uct_agent.study import today as T
    anchor = T.latest_completed_session(now)
    lo, hi = D.static(dates)
    out = {"from": lo.isoformat() if lo else None, "to": hi.isoformat() if hi else None}
    for k in D.START_KEYS:
        if k in dates and D.REL_RE.match(dates[k]):
            d = _relative(dates[k], anchor)
            out["from"] = d if k == "from" else (date.fromisoformat(d) + timedelta(days=1)).isoformat()
    for k in D.END_KEYS:
        if k in dates and dates[k] == "today":
            out["to"] = None
        elif k in dates and D.REL_RE.match(dates[k]):
            d = _relative(dates[k], anchor)
            out["to"] = d if k == "to" else (date.fromisoformat(d) - timedelta(days=1)).isoformat()
    return out


def empty(b: Optional[dict]) -> bool:
    return bool(b and b["from"] and b["to"] and b["from"] > b["to"])


def inside(d: Any, b: Optional[dict]) -> bool:
    if not b:
        return True
    if not isinstance(d, str):
        return False
    d = d[:10]
    return (b["from"] is None or d >= b["from"]) and (b["to"] is None or d <= b["to"])


def date_key(t) -> Optional[str]:
    keys = [c["key"] for c in t.columns]
    return next((k for k in DATE_KEYS if k in keys), None)


def cut(t, b: Optional[dict]):
    """A copy of table `t` holding only its rows dated inside the bound (t itself when there is nothing to cut)."""
    k = date_key(t) if b else None
    if k is None:
        return t
    rows = [r for r in t.rows if inside(r.get(k), b)]
    if len(rows) == len(t.rows):
        return t
    import dataclasses
    return dataclasses.replace(t, rows=rows)


def outside(t, b: Optional[dict]) -> int:
    """How many of `t`'s rows are dated outside the bound (0 when it has no date key)."""
    k = date_key(t) if b else None
    return 0 if k is None else sum(1 for r in t.rows if not inside(r.get(k), b))


def calendar_span(cal, b: Optional[dict]) -> tuple:
    """(first, last) sessions of `cal` inside the bound, or (None, None)."""
    xs = [d for d in cal if inside(d, b)]
    return (xs[0], xs[-1]) if xs else (None, None)


# ── what was used (from the data) and the member's sentence ───────────────────────────────────────────────────

def used(nodes: list, tables: dict, shown: list) -> Optional[dict]:
    """The dates the study actually reported: the first events step's rows (find / event_study), else the first shown
    table with a date key. {"kind": events | rows | periods, "first", "last", "n"} or None."""
    pick = None
    for n in nodes:
        t = tables.get(n["id"])
        if n["status"] == "ok" and t is not None and t.type == "events":
            pick = t
            break
    if pick is None:
        for nid in shown:
            t = tables.get(nid)
            if t is not None and date_key(t):
                pick = t
                break
    if pick is None:
        return None
    k = date_key(pick)
    ds = sorted(str(r[k])[:10] for r in pick.rows if isinstance(r.get(k), str))
    kind = "events" if pick.type == "events" else "periods" if k == "period_end" else "rows"
    return {"kind": kind, "first": ds[0] if ds else None, "last": ds[-1] if ds else None, "n": len(pick.rows)}


def window_sentence(window: Optional[dict]) -> str:
    """The member-facing statement of the dates asked and used (UCT's fixed words; dates and counts only)."""
    if not window:
        return ""
    out = []
    a = window.get("asked")
    if a:
        if a["from"] and a["to"]:
            out.append(f"Dates asked: {a['from']} to {a['to']}.")
        elif a["from"]:
            out.append(f"Dates asked: {a['from']} onward.")
        else:
            out.append(f"Dates asked: up to {a['to']}.")
    u = window.get("used")
    if u:
        noun = {"events": ("Events", "event"), "periods": ("Periods ending", "period"), "rows": ("Rows dated", "row")}[u["kind"]]
        if u["n"] and u["first"]:
            out.append(f"{noun[0]} from {u['first']} to {u['last']}, {u['n']} {noun[1]}{'s' if u['n'] != 1 else ''}.")
        else:
            out.append(f"No {noun[1]}s in the dates studied.")
    if a and a.get("to"):
        out.append(f"Each event inside the dates is measured over its full horizon, even where that runs past {a['to']}; "
                   "a horizon past the latest session is too recent to measure.")
    return " ".join(out)


