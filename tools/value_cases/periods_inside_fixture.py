"""Writes ``tests/fixtures/deepvue/periods_inside.json``: daily rows, and for each case (a weekly or monthly read) the value
each row shows, computed HERE by hand (group the rows into ISO weeks / calendar months, the period's final values, the read
over the periods, each day its own period's). Both lanes are held to it: ``jsLaneWeeksOnDays.test.js`` (the chart's
``scriptColumns.js::periodsInside``) and ``tests/test_deepvue_periods_inside.py`` (``script_server_lane.periods_on_rows``).
The rows begin on a Wednesday (a partial first week) and cross a month and a year end; one row has a time no day can be read
from (milliseconds), which is in no period.

    py -3.12 -I tools/value_cases/periods_inside_fixture.py
"""
import datetime as dt
import json
import math
import pathlib

OUT = pathlib.Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "deepvue" / "periods_inside.json"


def rows():
    out, d, j = [], dt.date(2026, 10, 7), 0                       # a Wednesday
    while len(out) < 70:
        if d.weekday() < 5:
            c = round(50 + j * 0.7 + 4 * math.sin(j / 3), 4)
            out.append({"t": d.isoformat(), "o": round(c - 0.4, 4), "h": round(c + 1.5 + (j % 3), 4),
                        "l": round(c - 1.2, 4), "c": c, "v": 1000 + 10 * j})
            j += 1
        d += dt.timedelta(days=1)
    out[33] = dict(out[33], t=int(dt.datetime.fromisoformat(out[33]["t"]).replace(tzinfo=dt.timezone.utc).timestamp() * 1000))
    return out


def key(t, code):
    if not isinstance(t, str):
        return None
    d = dt.date.fromisoformat(t)
    return d.isocalendar()[:2] if code == "W" else (d.year, d.month)


def periods(rs, code):
    ps, of, last = [], [], object()
    for r in rs:
        k = key(r["t"], code)
        if k is None:
            of.append(None)
            continue
        if not ps or k != last:
            ps.append(dict(o=r["o"], h=r["h"], l=r["l"], c=r["c"], v=0))
            last = k
        p = ps[-1]
        p["h"], p["l"], p["c"], p["v"] = max(p["h"], r["h"]), min(p["l"], r["l"]), r["c"], p["v"] + r["v"]
        of.append(len(ps) - 1)
    return ps, of


def ema(xs, n):
    out, e = [], None
    for i, x in enumerate(xs):
        if i == n - 1:
            e = sum(xs[:n]) / n
        elif i >= n:
            e = (2 / (n + 1)) * x + (1 - 2 / (n + 1)) * e
        out.append(e)
    return out


def sma(xs, n):
    return [sum(xs[i - n + 1:i + 1]) / n if i >= n - 1 else None for i in range(len(xs))]


CASES = [("W", "close"), ("W", "high"), ("W", "ema(close,3)"), ("W", "sma(close,2)"),
         ("M", "close"), ("M", "low"), ("M", "sma(close,2)")]


def value(ps, field):
    col = {"close": "c", "high": "h", "low": "l"}.get(field)
    if col:
        return [p[col] for p in ps]
    if field == "ema(close,3)":
        return ema([p["c"] for p in ps], 3)
    if field == "sma(close,2)":
        return sma([p["c"] for p in ps], 2)
    raise ValueError(field)


def main():
    rs = rows()
    cases = []
    for code, field in CASES:
        ps, of = periods(rs, code)
        per = value(ps, field)
        cases.append({"tf": code, "field": field, "want": [None if k is None else per[k] for k in of]})
    OUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text(json.dumps({"generated_by": "tools/value_cases/periods_inside_fixture.py", "rows": rs, "cases": cases},
                              indent=1) + "\n", encoding="utf-8", newline="\n")
    tmp.replace(OUT)
    print(OUT, len(rs), "rows", len(cases), "cases")


if __name__ == "__main__":
    main()
