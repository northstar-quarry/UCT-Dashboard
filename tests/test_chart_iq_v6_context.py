"""Chart IQ v6 context strip (api/services/chart_iq/v6/context.py, ROADMAP item 3) and its wiring through the pipeline.

SYNTHETIC bars only, built here (the repo is public: no real market data). Each fact is pinned against the authority it is
derived from: the stretch against the SAME Series the cycle area reads, the RS rating against the rating table's own row,
the strip text against the v6 text guard (no ATR, no odds, no warning words).
"""
import datetime as dt
import math
import re
import sqlite3

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import context as CX


# ------------------------------------------------------------------------------------------------------------ fixtures

def days(n, start=dt.date(2024, 1, 2)):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += dt.timedelta(days=1)
    return out


def bars_from(closes, span=0.02, v=2_000_000, start=dt.date(2024, 1, 2)):
    ts = days(len(closes), start)
    return [{"t": t, "o": c * (1 - span / 4), "h": c * (1 + span), "l": c * (1 - span), "c": c, "v": v}
            for t, c in zip(ts, closes)]


def trending(n=300):
    return bars_from([50 * (1 + 0.002 * k) * (1 + 0.05 * math.sin(k / 9.0)) for k in range(n)])


def flat_spy(bars, p=400.0):
    return {b["t"]: p for b in bars}


# ------------------------------------------------------------------------------------------------------------ RS line

def test_rs_line_at_a_new_high_with_price():
    closes = [50 + 0.1 * k for k in range(300)]                 # a steady climb against a flat SPY
    b = bars_from(closes)
    rl = CX.rs_line(b, flat_spy(b))
    assert rl["new_high"] is True and rl["leads_price"] is False


def test_rs_line_new_high_before_price():
    # price tops at 60 and drifts to 56 (-6.7%) while SPY falls 400 -> 340 (-15%): the RS line makes a new high, price does not
    closes = [40 + 0.1 * k for k in range(201)] + [60 - 0.04 * t for t in range(1, 101)]
    spy = [400.0] * 201 + [400 - 0.6 * t for t in range(1, 101)]
    b = bars_from(closes)
    bench = {x["t"]: s for x, s in zip(b, spy)}
    rl = CX.rs_line(b, bench)
    assert rl["new_high"] is True and rl["leads_price"] is True
    # control: the same price path against a flat SPY is NOT a new RS high, so nothing leads
    rl0 = CX.rs_line(b, flat_spy(b))
    assert rl0["new_high"] is False and rl0["leads_price"] is False


def test_rs_line_needs_a_benchmark_and_enough_shared_sessions():
    b = trending(300)
    assert CX.rs_line(b, None) is None
    assert CX.rs_line(b, {x["t"]: 400.0 for x in b[-CX.RS_LINE_MIN + 1:]}) is None
    assert CX.rs_line(b, {x["t"]: 400.0 for x in b[-CX.RS_LINE_MIN:]}) is not None


# ------------------------------------------------------------------------------------------------ ADR / ATR% / stretch

def test_adr_is_the_mean_high_over_low_of_the_last_20_sessions():
    b = bars_from([100.0] * 60, span=0.02)                      # every bar: high 102, low 98
    S = C.build(C.clean(b))
    assert CX.adr_pct(S) == pytest.approx(100 * (102 / 98 - 1), abs=0.01)


def test_atr_pct_and_stretch_are_the_cycle_areas_own_series():
    b = trending(300)
    ctx = CX.build(b, "TST")
    S = C.build(C.clean(b))                                     # what compose hands the cycle area
    k = S.n - 1
    assert ctx["atr_pct"] == round(100 * S.atr[k] / S.c[k], 2)
    for name, ser in (("ema10", S.e10), ("ema20", S.e20), ("sma50", S.s50)):
        st = ctx["stretch"][name]
        assert st["pct"] == round(100 * (S.c[k] / ser[k] - 1), 2)
        assert st["atr"] == round((S.c[k] - ser[k]) / S.atr[k], 2)


def test_dollar_volume_is_the_50_session_mean_of_close_times_volume():
    b = bars_from([10.0] * 80, v=1_000_000)
    ctx = CX.build(b, "TST")
    assert ctx["dollar_volume"]["avg"] == 10_000_000 and ctx["dollar_volume"]["n"] == 50


# ------------------------------------------------------------------------------------------------------------ ER clock

def test_earnings_clock_counts_days_and_sessions():
    er = CX.earnings_clock("2026-12-04", "2026-12-07")           # Friday -> Monday
    assert er == {"date": "2026-12-07", "timing": None, "days": 3, "sessions": 1}
    assert CX.earnings_clock("2026-12-04", {"date": "2026-12-04", "timing": "amc"})["days"] == 0
    assert CX.earnings_clock("2026-12-04", "2026-12-01") is None  # behind the day: not a clock
    assert CX.earnings_clock("2026-12-04", None) is None


# ------------------------------------------------------------------------------------------------------------ the strip

def full_ctx():
    b = trending(300)
    nxt = (dt.date.fromisoformat(b[-1]["t"]) + dt.timedelta(days=9)).isoformat()
    return CX.build(b, "TST", bench=flat_spy(b), rs_rating={"rating": 94, "asof": b[-1]["t"]},
                    group={"rank": 12, "of": 197, "chg_4w": 3}, earnings_next={"date": nxt})


def test_the_strip_reads_in_order_with_plain_facts():
    ctx = full_ctx()
    keys = [i["key"] for i in ctx["items"]]
    assert keys == ["rs", "rs_line", "group", "earnings", "adr", "stretch", "dollar_volume"]
    texts = {i["key"]: i["text"] for i in ctx["items"]}
    assert texts["rs"] == "RS 94" and texts["group"] == "Group 12/197, up 3 in 4w" and texts["earnings"] == "ER in 9d"
    assert re.fullmatch(r"ADR \d+\.\d%", texts["adr"])
    assert re.fullmatch(r"\d+(\.\d)?% (over|under) 20 EMA", texts["stretch"])
    assert re.fullmatch(r"\$Vol \d+(\.\d)?[KMB]", texts["dollar_volume"])
    assert ctx["line"] == " · ".join(i["text"] for i in ctx["items"])


def test_the_strip_never_says_atr_odds_or_a_warning():
    ctx = full_ctx()
    for i in ctx["items"]:
        assert C.check(i["text"]) == [], i
    assert not re.search(r"ATR|odds|probab|win rate|chase|extended|heat|danger|warning|EP\b", ctx["line"], re.I)


def test_a_fact_that_is_not_held_is_left_out_never_shown_empty():
    b = trending(300)
    ctx = CX.build(b, "TST")                                    # no benchmark, no rating, no group, no ER date
    keys = [i["key"] for i in ctx["items"]]
    assert keys == ["adr", "stretch", "dollar_volume"]
    assert ctx["rs_rating"] is None and ctx["rs_line"] is None and ctx["group"] is None and ctx["earnings"] is None
    assert "n/a" not in ctx["line"] and "None" not in ctx["line"]


def test_spy_has_no_rs_line_and_no_bars_is_none():
    b = trending(300)
    assert CX.build(b, "SPY", bench=flat_spy(b))["rs_line"] is None
    assert CX.build([], "TST") is None


def test_point_in_time_build_ignores_later_bars():
    b = trending(300)
    cut = b[200]["t"]
    assert CX.build(b, "TST", cut) == CX.build(b[:201], "TST")


# ------------------------------------------------------------------------------------------------------------ held reads

def test_rs_rating_is_the_rating_tables_own_digits_point_in_time(monkeypatch):
    from api.services.screener import rs_history
    seen = []

    def series(ticker, upto=None, limit=300):
        seen.append((ticker, upto, limit))
        return [("2026-12-03", 94)]
    monkeypatch.setattr(rs_history, "rating_series", series)
    assert CX.read_rs_rating("TST", "2026-12-04") == {"rating": 94, "asof": "2026-12-03"}
    assert seen == [("TST", "2026-12-04", 1)]                   # one row, on or before the day asked
    monkeypatch.setattr(rs_history, "rating_series", lambda t, upto=None, limit=300: [("2026-11-20", 94)])
    assert CX.read_rs_rating("TST", "2026-12-04") is None        # stale for that day: not shown
    monkeypatch.setattr(rs_history, "rating_series", lambda t, upto=None, limit=300: [("2026-12-03", None)])
    assert CX.read_rs_rating("TST", "2026-12-04") is None        # rated short
    monkeypatch.setattr(rs_history, "rating_series", lambda t, upto=None, limit=300: [])
    assert CX.read_rs_rating("TST", "2026-12-04") is None

    def boom(*a, **k):
        raise RuntimeError("no table")
    monkeypatch.setattr(rs_history, "rating_series", boom)
    assert CX.read_rs_rating("TST", "2026-12-04") is None        # never raises


def test_group_rank_is_latest_only_and_fail_soft(monkeypatch):
    monkeypatch.setattr(CX, "_group_map", lambda s: {"TST": {"group_rank": 12, "group_rank_of": 197, "group_rank_chg_4w": -2},
                                                     "BRK-B": {"group_rank": 40, "group_rank_of": 197}})
    assert CX.read_group("TST", "2026-12-04", latest=True) == {"rank": 12, "of": 197, "chg_4w": -2}
    assert CX.read_group("BRK.B", "2026-12-04", latest=True)["rank"] == 40      # either class-share spelling
    assert CX.read_group("TST", "2026-12-04", latest=False) is None             # the held rank is not point in time
    assert CX.read_group("NOPE", "2026-12-04", latest=True) is None

    def boom(s):
        raise RuntimeError("not held")
    monkeypatch.setattr(CX, "_group_map", boom)
    assert CX.read_group("TST", "2026-12-04", latest=True) is None


# ------------------------------------------------------------------------------------------------ through the pipeline

def _bars_db(path, n=320):
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE ohlcv (ticker TEXT, tf TEXT, ts INTEGER, o REAL, h REAL, l REAL, c REAL, v REAL)")
    rows = []
    for k, t in enumerate(days(n, dt.date(2025, 3, 3))):
        ts = int(t.replace("-", ""))
        for sym, base, amp in (("SPY", 500.0, 0.03), ("TST", 40.0, 0.12)):
            px = base * (1 + 0.0015 * k) * (1 + amp * math.sin(k / 9.0))
            o = px * (1 - 0.004 * math.sin(k))
            rows.append((sym, "D", ts, o, max(o, px) * 1.012, min(o, px) * 0.988, px, 1e6 * (1.5 + math.sin(k / 3.0))))
    c.executemany("INSERT INTO ohlcv VALUES (?,?,?,?,?,?,?,?)", rows)
    c.commit()
    c.close()


def test_the_v6_payload_carries_the_context_and_stays_contract_valid(tmp_path, monkeypatch):
    _bars_db(str(tmp_path / "bars.db"))
    monkeypatch.setenv("CHART_IQ_BARS_DB", str(tmp_path / "bars.db"))
    monkeypatch.setenv("CHART_IQ_EARNINGS_DB", str(tmp_path / "no_calendar.db"))
    monkeypatch.setenv("CHART_IQ_EARNINGS_HISTORY_DB", str(tmp_path / "no_history.db"))
    from api.services.chart_iq import pipeline
    from api.services.chart_iq.engine import _db
    from api.services.chart_iq.v6 import contract as K
    monkeypatch.setattr(_db, "_TL", type(_db._TL)())
    monkeypatch.setattr(CX, "read_rs_rating", lambda t, d: {"rating": 88, "asof": d})
    monkeypatch.setattr(CX, "read_group", lambda t, d, latest: {"rank": 5, "of": 150, "chg_4w": None} if latest else None)
    r = pipeline.analyze_v6("TST")
    assert "error" not in r, r
    assert K.validate(r) == [] and r["validated"] is True
    ctx = r["context"]
    assert ctx["asof"] == r["asof"] and ctx["rs_rating"]["rating"] == 88 and ctx["group"]["rank"] == 5
    assert ctx["rs_line"] is not None                            # SPY came from the same bars.db
    assert ctx["line"].startswith("RS 88 · ")
    past = pipeline.analyze_v6("TST", r["bars"][-40]["t"])        # a past day: no held group rank, still a strip
    assert past["context"]["group"] is None and past["context"]["asof"] == r["bars"][-40]["t"]


def test_a_context_failure_leaves_the_read_whole(tmp_path, monkeypatch):
    _bars_db(str(tmp_path / "bars.db"))
    monkeypatch.setenv("CHART_IQ_BARS_DB", str(tmp_path / "bars.db"))
    monkeypatch.setenv("CHART_IQ_EARNINGS_DB", str(tmp_path / "no_calendar.db"))
    monkeypatch.setenv("CHART_IQ_EARNINGS_HISTORY_DB", str(tmp_path / "no_history.db"))
    from api.services.chart_iq import pipeline
    from api.services.chart_iq.engine import _db
    monkeypatch.setattr(_db, "_TL", type(_db._TL)())

    def boom(*a, **k):
        raise RuntimeError("context broke")
    monkeypatch.setattr(CX, "build", boom)
    r = pipeline.analyze_v6("TST")
    assert "error" not in r and "context" not in r and r["validated"] is True


def test_the_route_passes_the_context_through():
    from api.routers import chart_iq as R
    from api.services.chart_iq.v6 import contract as K
    assert "context" in R._V6_FIELDS and "context" in K.OPTIONAL_PAYLOAD_KEYS
