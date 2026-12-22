"""⛔⛔ (2026-12-12) THE ORACLE OF A SCRIPT'S READY-MADE PARTS: ``bar.day``, ``bar.ta.support(n)`` / ``resistance(n)``,
``bar.size`` and ``bar.pct``, worked out from their written definitions by brute force, never by either lane's code, and the
generator of ``tests/fixtures/js_parts_parity.json`` (``python -m tests._js_parts_oracle`` from the repo root).

* ``bar.day`` is the latest regular session that has begun by this bar: 09:30 New York to the close, 13:00 on a half day
  (``market_calendar.json``), made of the bars that START in it, up to this bar. ``prev*`` is the latest session before this
  bar's own date. On a daily chart the day is the bar. On a chart of weeks there is none. A session whose opening these bars do
  not hold on their own (the chart starts inside it, or one bar spans 09:30) has no value.
* ``support(n)``: a low no lower than the n before it and lower than the n after it, known n bars later, that no later bar has
  closed below; the highest of them. ``resistance(n)`` the same the other way up.
"""
from __future__ import annotations

import json
import pathlib
import random
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_FLOOR
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
ROOT = pathlib.Path(__file__).resolve().parents[1]
FIXTURE_PATH = ROOT / "tests" / "fixtures" / "js_parts_parity.json"
CALENDAR = json.loads((ROOT / "app/src/lib/marketClock/market_calendar.json").read_text(encoding="utf-8"))
HALF = {e["date"] for e in CALENDAR["early_closes"]}
HOLIDAYS = {h["date"] for h in CALENDAR["holidays"]}

KEYS = ["dO", "dH", "dL", "dC", "pO", "pH", "pL", "pC", "dDate", "pDate", "today", "s1", "s3", "r1", "r3", "long", "short", "share"]
SOURCE = (
    "indicator({ outputs: { " + ", ".join(f"{k}: {{}}" for k in KEYS) + " }, compute(bar) { var d = bar.day, t = bar.ta;"
    " function n(s) { return s === null ? null : Number(s.replace(/-/g, '')); }"
    " return { dO: d.open, dH: d.high, dL: d.low, dC: d.close, pO: d.prevOpen, pH: d.prevHigh, pL: d.prevLow, pC: d.prevClose,"
    " dDate: n(d.date), pDate: n(d.prevDate), today: d.isToday, s1: t.support(1), s3: t.support(3), r1: t.resistance(1),"
    " r3: t.resistance(3), long: bar.size({ account: 25000, riskPct: 0.5, stop: d.low }),"
    " short: bar.size({ account: 25000, riskPct: 0.5, stop: d.high, side: 'short' }), share: bar.pct(bar.high - bar.low, bar.close) } } })")
PLOTS = [{"key": k, "label": k, "style": "line"} for k in KEYS]


def _sessions(bars, kind, step):
    """Per bar: ``(the bar's date, is it in a regular session)`` and, per date, whether its opening is held whole."""
    when, whole = [], {}
    for i, b in enumerate(bars):
        if kind != "intraday":
            when.append((b["t"], True))
            whole[b["t"]] = True
            continue
        ny = datetime.fromtimestamp(b["t"], tz=timezone.utc).astimezone(ET)
        day, minute = ny.date().isoformat(), ny.hour * 60 + ny.minute
        regular = ny.weekday() < 5 and 570 <= minute < (780 if day in HALF else 960)
        if regular and day not in whole:
            spans = any(datetime.fromtimestamp(x["t"], tz=timezone.utc).astimezone(ET).date().isoformat() == day
                        and 570 - step < (lambda z: z.hour * 60 + z.minute)(datetime.fromtimestamp(x["t"], tz=timezone.utc).astimezone(ET)) < 570
                        for x in bars[:i])
            whole[day] = minute == 570 or not (i == 0 or spans)
        when.append((day, regular))
    return when, whole


def _session_row(bars, when, whole, i, day):
    if day is None:
        return [None] * 4
    if not whole[day]:
        return [None] * 4
    own = [bars[j] for j in range(i + 1) if when[j] == (day, True)]
    return [own[0]["o"], max(b["h"] for b in own), min(b["l"] for b in own), own[-1]["c"]]


def _level(bars, i, n, up):
    side = "h" if up else "l"
    sign = 1 if up else -1
    best = None
    for j in range(n, i - n + 1):
        x = sign * bars[j][side]
        left = [sign * bars[k][side] for k in range(j - n, j)]
        right = [sign * bars[k][side] for k in range(j + 1, j + n + 1)]
        if max(left) > x or max(right) >= x or any(sign * bars[k]["c"] > x for k in range(j + 1, i + 1)):
            continue
        best = x if best is None else min(best, x)
    return None if best is None else sign * best


def _shares(account, risk_pct, entry, stop, short):
    if stop is None:
        return None
    a, r, e, s = (Decimal(str(v)) for v in (account, risk_pct, entry, stop))
    per = s - e if short else e - s
    if per <= 0:
        return None
    floor = lambda v: int(v.to_integral_value(rounding=ROUND_FLOOR))  # noqa: E731
    return floor(a * r / 100 / per)                    # (2026-12-21) the risk count; the buying-power cap is `cap: true`


def expected(bars, kind, step):
    cols = {k: [] for k in KEYS}
    when, whole = _sessions(bars, kind, step)
    key = lambda d: int(d.replace("-", "")) if d else None  # noqa: E731
    for i, b in enumerate(bars):
        begun = [d for d, reg in when[: i + 1] if reg]
        if kind == "weekly":
            day = prev = None
        else:
            day = begun[-1] if begun else None
            prev = next((d for d in reversed(begun) if d < when[i][0]), None)
        d_row, p_row = _session_row(bars, when, whole, i, day), _session_row(bars, when, whole, i, prev)
        row = dict(zip(KEYS[:8], d_row + p_row))
        row.update({"dDate": key(day), "pDate": key(prev), "today": 1 if day is not None and day == when[i][0] else 0,
                    "s1": _level(bars, i, 1, False), "s3": _level(bars, i, 3, False),
                    "r1": _level(bars, i, 1, True), "r3": _level(bars, i, 3, True),
                    "long": _shares(25000, 0.5, b["c"], d_row[2], False), "short": _shares(25000, 0.5, b["c"], d_row[1], True),
                    "share": (b["h"] - b["l"]) / b["c"] * 100})
        for k in KEYS:
            cols[k].append(row[k])
    return cols


def _trading_days(start: date, n: int):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5 and d.isoformat() not in HOLIDAYS:
            out.append(d)
        d += timedelta(days=1)
    return out


def _walk(seed):
    rnd, c = random.Random(seed), 100.0
    while True:
        o = c
        c = round(c + rnd.choice([-0.6, -0.35, -0.1, 0, 0.1, 0.3, 0.55]), 2)
        yield {"o": round(o, 2), "h": round(max(o, c) + rnd.choice([0, 0.1, 0.25, 0.8]), 2),
               "l": round(min(o, c) - rnd.choice([0, 0.1, 0.25, 0.8]), 2), "c": c, "v": rnd.randrange(100, 9000)}


def _intraday(days, minutes, seed):
    w, out = _walk(seed), []
    for d in days:
        for m in minutes:
            t = int(datetime(d.year, d.month, d.day, m // 60, m % 60, tzinfo=ET).timestamp())
            out.append({"t": t, **next(w)})
    return out


def build_fixture():
    half = list(range(240, 1200, 30))
    rth60 = [240, 300, 360, 420, 480, 540, 570, 630, 690, 750, 810, 870, 930, 960, 1020, 1080, 1140]
    thanksgiving, spring = _trading_days(date(2026, 11, 24), 4), _trading_days(date(2026, 3, 5), 4)
    w1, w2 = _walk(5), _walk(6)
    daily = [{"t": d.isoformat(), **next(w1)} for d in _trading_days(date(2026, 1, 2), 45)]
    weekly = [{"t": (date(2026, 1, 5) + timedelta(days=7 * k)).isoformat(), **next(w2)} for k in range(16)]
    raw = {
        "30 minutes, extended hours, a half day": ("intraday", 30, "30", _intraday(thanksgiving, half, 1)),
        "30 minutes, extended hours, a clock change": ("intraday", 30, "30", _intraday(spring, half, 2)),
        "60 minutes cut at the open": ("intraday", 30, "60", _intraday(thanksgiving, rth60, 3)),
        "60 minutes, one bar across the open": ("intraday", 60, "60", _intraday(spring, range(240, 1200, 60), 4)),
        "a chart that starts inside a session": ("intraday", 30, "30", _intraday(thanksgiving, half, 7)[15:]),
        "regular hours only": ("intraday", 30, "30", _intraday(spring, range(570, 960, 30), 8)),
        "daily": ("daily", None, "D", daily),
        "weekly": ("weekly", None, "W", weekly),
    }
    cases = {}
    for name, (kind, step, tf, bars) in raw.items():
        store = bars if kind == "intraday" else [{**b, "t": int(b["t"].replace("-", ""))} for b in bars]
        cases[name] = {"tf": tf, "chart_bars": bars, "store_bars": store, "columns": expected(bars, kind, step)}
    return {"about": "Expected values by tests/_js_parts_oracle.py; regenerate with python -m tests._js_parts_oracle.",
            "source": SOURCE, "plots": PLOTS, "cases": cases}


if __name__ == "__main__":
    FIXTURE_PATH.write_text(json.dumps(build_fixture(), separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
    print(FIXTURE_PATH, FIXTURE_PATH.stat().st_size)
