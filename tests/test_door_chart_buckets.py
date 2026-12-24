"""A custom minutes chart's bars, built on the server as the browser builds them (api/services/door_chart_buckets.py).

Parity, three ways, on own synthetic rows (tests/fixtures/door_chart_buckets_parity.json: a session open, a 13:00
half-day close, a weekend and a holiday between days, a developing newest bar, for the extended and the regular view):
  1. the client's rule is READ from its JS source (timeframes.js, resampleBars.js) and the server copy's constants and
     arithmetic are held to what it says;
  2. the server copy gives the fixture's hand-computed bars;
  3. the chart's own functions give the same bars (app/src/utils/resampleBars.doorParity.test.js, vitest).
Then the door's read: a 4-hour (and a 45-minute) chart is checked on those bars, and what stays unchecked is said.
"""
from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite, door_chart_buckets as dcb, door_chart_view as view, door_self_verify as dsv

ROOT = Path(__file__).resolve().parents[1]
DOC = json.loads((ROOT / "tests/fixtures/door_chart_buckets_parity.json").read_text(encoding="utf-8"))
ET = ZoneInfo("America/New_York")
TIMEFRAMES_JS = (ROOT / "app/src/components/chart/timeframes.js").read_text(encoding="utf-8")
RESAMPLE_JS = (ROOT / "app/src/utils/resampleBars.js").read_text(encoding="utf-8")


def _strip(rows):
    return [{k: r[k] for k in ("t", "o", "h", "l", "c", "v")} for r in rows]


def _hm(rows):
    return [datetime.fromtimestamp(r["t"], ET).strftime("%m-%d %H:%M") for r in rows]


# ── 1. the client's rule, read from its source ────────────────────────────────────────────────────────────────────


def test_the_anchors_are_the_clients():
    m = re.search(r"INTRADAY_ANCHOR_MIN = Object\.freeze\(\{ rth: (\d+), extended: (\d+) \}\)", TIMEFRAMES_JS)
    assert m, "timeframes.INTRADAY_ANCHOR_MIN moved: read it again"
    assert dcb.ANCHOR_MIN == {"regular": int(m.group(1)), "extended": int(m.group(2))} == {"regular": 570, "extended": 240}
    # the view picks the anchor: extended -> 'extended', else the regular session's
    assert "anchorMin: INTRADAY_ANCHOR_MIN[extended ? 'extended' : 'rth']" in TIMEFRAMES_JS


def test_the_base_and_the_native_codes_are_the_clients():
    m = re.search(r"const base = \[([\d, ]+)\]\.find\(b => minutes % b === 0 && minutes > b\)", TIMEFRAMES_JS)
    assert m, "timeframes.resampleSpec's base rule moved: read it again"
    assert dcb.BASES == tuple(int(x) for x in m.group(1).split(","))
    assert "return { base: String(base ?? 1), kind: 'intradaySession'" in TIMEFRAMES_JS      # no base: 1m
    native = re.search(r"export const NATIVE_TFS = \[([^\]]+)\]", TIMEFRAMES_JS).group(1)
    assert dcb.NATIVE_INTRADAY == tuple(x.strip(" '") for x in native.split(",") if x.strip(" '").isdigit())
    assert dcb.NATIVE_INTRADAY == view.NATIVE_INTRADAY
    m = re.search(r"customBaseBarsOf\(base\) \{\s*return \['1', '5', '15', '30', '60'\]\.includes\(String\(base\)\) \? (\d+)",
                  TIMEFRAMES_JS)
    assert m and dcb.CHART_BASE_ROWS == int(m.group(1))
    # the extended view's base is read on the extended grid (60m: the clock hours), the regular view's as served
    assert "The extended view's base must be on the extended grid too (60m: the clock grid" in TIMEFRAMES_JS


def test_the_bucket_key_and_the_bar_are_the_clients():
    # the key: the row's time less its offset into the bucket, counted from the anchor in ET minutes of the day
    for line in ("const minsSinceOpen = _etHM(t) - A", "const off = ((minsSinceOpen % B) + B) % B", "return t - off * 60"):
        assert line in RESAMPLE_JS, line
    # the bar: first open, max high, min low, last close, summed volume; the buckets in time order
    for line in ("buckets.set(key, { t: key, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 })",
                 "cur.h = Math.max(cur.h, b.h)", "cur.l = Math.min(cur.l, b.l)", "cur.c = b.c", "cur.v += (b.v || 0)"):
        assert line in RESAMPLE_JS, line
    # a regular-session spec takes regular-session rows only; an extended spec every row
    assert "isRegularSessionSpec(spec) ? _isRegularUnixT : isUnixT" in RESAMPLE_JS
    assert "const _isRegularUnixT = (t) => isUnixT(t) && isRthBar(Number(t))" in RESAMPLE_JS
    # the one engine-dependent reading the server refuses to guess (the 00:xx hour read as 24 by some engines)
    assert "return m < 60 && _MIDNIGHT_HOUR === 24 ? m + 1440 : m" in RESAMPLE_JS


def test_python_modulo_is_the_clients_offset():
    # JS `((x % B) + B) % B` is Python's `x % B` for every sign of x
    for x in range(-2000, 2000, 7):
        for b in (2, 45, 195, 240):
            js = ((abs(x) % b) * (1 if x >= 0 else -1) + b) % b     # JS remainder keeps the dividend's sign
            assert x % b == js


@pytest.mark.parametrize("code,v,base,anchor", DOC["specs"])
def test_the_spec_is_resample_specs(code, v, base, anchor):
    assert dcb.spec(code, v) == (int(code), int(base), anchor)


def test_native_and_other_codes_have_no_spec():
    for code in ("1", "5", "15", "30", "60", "D", "W", "M", "2D", "3M", "0", "", None, "x"):
        assert dcb.spec(code, "extended") is None and dcb.spec(code, "regular") is None
    assert dcb.spec("240", "overnight") is None


# ── 2. the server copy gives the hand-computed bars ──────────────────────────────────────────────────────────────


@pytest.mark.parametrize("case", DOC["cases"], ids=[c["name"] for c in DOC["cases"]])
def test_the_bucketer_gives_the_hand_computed_bars(case):
    minutes, _base, anchor = dcb.spec(case["tf"], case["view"])
    got = dcb.bucket(_strip(case["rows"]), minutes, anchor, regular=case["view"] == "regular")
    assert got == _strip(case["expected"])
    assert _hm(got) == [e["et"][5:] for e in case["expected"]]          # the fixture's labels are the times


def test_the_regular_cases_need_the_regular_rule():
    # (control) the regular rows bucketed as an extended spec, or on the extended anchor, are other bars
    case = next(c for c in DOC["cases"] if c["view"] == "regular" and c["tf"] == "240")
    rows = _strip(case["rows"])
    assert dcb.bucket(rows, 240, 570, regular=False) != _strip(case["expected"])
    assert dcb.bucket(rows, 240, 240, regular=True) != _strip(case["expected"])


def test_unordered_rows_are_put_in_time_order_first():
    case = DOC["cases"][0]
    rows = _strip(case["rows"])
    assert dcb.bucket(list(reversed(rows)), 240, 240, regular=False) == _strip(case["expected"])


def test_what_cannot_be_proven_is_not_built():
    t = int(datetime(2026, 11, 25, 0, 30, tzinfo=ET).timestamp())
    night = [{"t": t, "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 1}]
    assert dcb.bucket(night, 195, 240, regular=False) is None          # 1440 % 195: the browser engine decides
    # (control) 1440 % 240 == 0: the hour read as 00 or 24 lands in the same bucket, 00:00 ET
    assert dcb.bucket(night, 240, 240, regular=False) == [{"t": t - 30 * 60, "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 1}]
    bad = [dict(night[0], o=float("nan"))]
    assert dcb.bucket(bad, 240, 240, regular=False) is None
    assert dcb.bucket([dict(night[0], t="2026-11-25")], 240, 240, regular=False) is None


# ── 3. the door reads those bars on a custom minutes chart ───────────────────────────────────────────────────────

DAYS = (25, 27, 30)                                        # 2026-11: Wed, Fri (13:00 close), Mon


def _store_rows(minutes: int):
    out = []
    for d in DAYS:
        t0 = int(datetime(2026, 11, d, 4, 0, tzinfo=ET).timestamp())
        for i in range(16 * 60 // minutes):
            p = 100.0 + d + i * 0.1
            out.append((t0 + i * minutes * 60, p, p + 0.5, p - 0.5, p + 0.25, 10))
    return out


R15 = _store_rows(15)
STORED60 = [(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"])
            for b in bars_fetch._session_resample_hourly([dict(zip("tohlcv", r)) for r in R15])]   # the stored grid


@pytest.fixture(autouse=True)
def store(monkeypatch):
    held = {"15": list(R15), "60": list(STORED60)}
    asked = []

    def get_bars(sym, tf, n):
        asked.append((tf, int(n)))
        return list(held.get(tf, []))[-int(n):]
    monkeypatch.setattr(bars_sqlite, "get_bars", get_bars)
    monkeypatch.delenv(view.ENV, raising=False)
    held["asked"] = asked
    yield held
    dsv.chart_of(None)


def _fmt(rows, tf):
    return bars_fetch._fmt_sqlite_bars(rows, tf, "AAPL")


def test_an_extended_4_hour_chart_is_checked_on_the_clock_hours_buckets():
    dsv.chart_of({"sym": "AAPL", "tf": "240", "session": "extended"})
    got = dsv.read_bars("AAPL", "240")
    clock = bars_fetch._session_resample_hourly(_fmt(R15, "15"), grid="eth")          # the route's extended 60m
    assert got == dcb.bucket(clock, 240, 240, regular=False)[1:]
    # 04:00 / 08:00 / 12:00 / 16:00 each day; the oldest (a cut read may start inside it) left out
    assert _hm(got) == ["11-25 08:00", "11-25 12:00", "11-25 16:00"] + [f"11-{d} {h}" for d in (27, 30)
                                                                       for h in ("04:00", "08:00", "12:00", "16:00")]
    assert dsv._few(dsv.Verdict(), "AAPL", "240", 3).skipped == view.SKIP_CUSTOM_TF       # still said when short


def test_an_old_client_is_checked_on_the_default_view():
    dsv.chart_of({"sym": "AAPL", "tf": "240"})
    dsv_default = dsv.read_bars("AAPL", "240")
    dsv.chart_of({"sym": "AAPL", "tf": "240", "session": "extended"})
    assert dsv_default == dsv.read_bars("AAPL", "240") != []


def test_a_regular_4_hour_chart_is_checked_on_the_regular_session_buckets():
    dsv.chart_of({"sym": "AAPL", "tf": "240", "session": "regular"})
    got = dsv.read_bars("AAPL", "240")
    assert got == dcb.bucket(_fmt(STORED60, "60"), 240, 570, regular=True)[1:]
    # 09:30 and 13:30 a full day; the half-day (13:00 close) has no 13:30 bar; the oldest left out
    assert _hm(got) == ["11-25 13:30", "11-27 09:30", "11-30 09:30", "11-30 13:30"]
    half = got[1]
    stored = [r for r in STORED60 if r[0] >= half["t"] and datetime.fromtimestamp(r[0], ET).strftime("%H:%M") < "13:00"
              and datetime.fromtimestamp(r[0], ET).day == 27]
    assert half["c"] == stored[-1][4] and half["v"] == sum(r[5] for r in stored)          # ends on the 12:30 row


def test_a_45_minute_chart_is_built_from_15m_on_each_view():
    dsv.chart_of({"sym": "AAPL", "tf": "45", "session": "extended"})
    ext = dsv.read_history("AAPL", "45", 1000)
    assert ext == dcb.bucket(_fmt(R15, "15"), 45, 240, regular=False)[1:]
    dsv.chart_of({"sym": "AAPL", "tf": "45", "session": "regular"})
    reg = dsv.read_history("AAPL", "45", 1000)
    assert reg == dcb.bucket(_fmt(R15, "15"), 45, 570, regular=True)[1:]
    assert _hm(reg)[:3] == ["11-25 10:15", "11-25 11:00", "11-25 11:45"] and _hm(reg)[-1] == "11-30 15:30"
    assert reg[-1]["v"] == 20                              # the close cuts the 15:30 bar to its two 15m rows


def test_the_read_is_no_deeper_than_the_charts_base(store):
    dsv.chart_of({"sym": "AAPL", "tf": "45", "session": "extended"})
    dsv.read_history("AAPL", "45", 5000)                   # the longer history a silence is confirmed on
    assert store["asked"] == [("15", dcb.CHART_BASE_ROWS)]
    store["asked"].clear()
    dsv.read_history("AAPL", "45", 10)
    assert store["asked"] == [("15", 33)]                  # (10 + 1) buckets of at most 3 rows


def test_a_name_no_regular_session_cuts_stays_unchecked_by_name():
    dsv.chart_of({"sym": "BTC-USD", "tf": "240", "session": "extended"})
    assert dsv.read_bars("BTC-USD", "240") == []
    v = dsv._few(dsv.Verdict(), "BTC-USD", "240", 0)
    assert v.skipped == view.SKIP_CUSTOM_TF and "4-hour chart" in dsv.line_for(v)


def test_another_symbol_and_the_kill_switch_read_as_master(monkeypatch):
    dsv.chart_of({"sym": "AAPL", "tf": "240", "session": "extended"})
    assert dsv.read_bars("MSFT", "240") == []              # not the chart's symbol: the stored read (no 240 series)
    monkeypatch.setenv(view.ENV, "0")
    dsv.chart_of({"sym": "AAPL", "tf": "240", "session": "extended"})
    assert dsv.read_bars("AAPL", "240") == [] and view.few_reason("AAPL", "240") is None
