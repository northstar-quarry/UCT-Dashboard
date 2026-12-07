"""Breadth Lab, owner 2026-12-06 round 2: time conditions, more price levels, index universes / the member's lists and
scans, and more ways to measure. Synthetic values only."""
import sqlite3

import numpy as np
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_live as bl

TICKERS = ["AAA", "BBB", "CCC", "DDD"]
DAY = "2026-12-07"


@pytest.fixture(autouse=True)
def _store(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "custom.db"))
    db = tmp_path / "screener.db"
    with sqlite3.connect(db) as c:
        c.execute("CREATE TABLE screener_rows (ticker TEXT, sector TEXT, industry TEXT, theme TEXT, market_cap REAL, "
                  "next_earnings_date TEXT, ipo_date TEXT, index_sp500 INTEGER, index_ndx INTEGER, index_dow INTEGER, "
                  "index_r2k INTEGER)")
        c.executemany("INSERT INTO screener_rows VALUES (?,?,?,?,?,?,?,?,?,?,?)", [
            ("AAA", "Technology", "Semiconductors", None, 9e11, "2026-12-07", "1999-01-04", 1, 1, 0, 0),
            ("BBB", "Technology", "Software - Application", None, 1e11, "2026-12-10", "2026-03-02", 1, 0, 0, 0),
            ("CCC", "Energy", "Oil & Gas E&P", None, 1e9, "2027-01-20", "2010-05-05", 0, 0, 0, 1),
            ("DDD", "Energy", "Oil & Gas E&P", None, 5e8, None, None, 0, 0, 0, 1)])
    monkeypatch.setenv("SCREENER_DB_PATH", str(db))
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    bc.reset()
    yield
    bc.reset()


def _levels(**more):
    n = len(TICKERS)
    lv = {"tickers": list(TICKERS), "prev_close": np.full(n, 100.0), "ema20_prev": np.full(n, 100.0),
          "max52": np.full(n, 120.0), "max52_ok": np.ones(n, bool), "min52": np.full(n, 80.0),
          "min52_ok": np.ones(n, bool), "max20": np.full(n, 110.0), "max20_ok": np.ones(n, bool),
          "min20": np.full(n, 90.0), "min20_ok": np.ones(n, bool), "vol_avg20": np.full(n, 1000.0),
          "sma_prev_sum": {w: np.full(n, 100.0 * (w - 1)) for w in bc.SMA_WINDOWS},
          "sma_ok": {w: np.ones(n, bool) for w in bc.SMA_WINDOWS},
          "back": {5: np.full(n, 95.0), 21: np.array([80.0, 90.0, 100.0, 110.0]), 65: np.full(n, 85.0)}}
    lv.update(more)
    return bc.wide_levels(lv)


def _frame(lv, price, high=None, low=None, vol=None, vwap=None, prev_high=None, spy=None):
    d = lambda xs: dict(zip(TICKERS, xs))                                      # noqa: E731
    prices = d(price)
    pcl = d([100.0] * 4)
    if spy is not None:
        prices["SPY"], pcl["SPY"] = spy, 500.0
    return bc.build_frame(lv, prices, d([100.0] * 4), d(high or [110.0] * 4), d(low or [95.0] * 4),
                          d(vol or [500.0] * 4), d(vwap or [100.0] * 4), d(prev_high or [105.0] * 4), d([95.0] * 4), pcl)


def _value(rule, fr, lv, **kw):
    return bc.live_values({"k": bc.validate(rule)}, fr, lv, **kw).get("k")


def _record(lv, minutes_prices, t0, **kw):
    for m, px in minutes_prices:
        bc.record_frame(DAY, _frame(lv, px, **kw), lv, now=t0 + 60 * m + 2)


ABOVE_VWAP = {"cmp": [{"field": "price"}, ">", {"field": "vwap"}]}


# ── #2 time ──────────────────────────────────────────────────────────────────────────────────────────

def test_up_1pct_in_the_last_15_minutes_reads_the_price_15_minutes_ago(monkeypatch):
    lv = _levels()
    t0 = bc._open_epoch(DAY)
    _record(lv, [(m, [100.0, 100.0, 100.0, 100.0]) for m in range(1, 31)], t0)
    _record(lv, [(31, [101.5, 100.5, 99.0, 102.0])], t0)
    rule = bc.validate({"measure": "count", "when": {"cmp": [{"change_pct": ["price_15m_ago", "price"]}, ">=",
                                                             {"num": 1}]}})
    assert bc.start_minutes(rule) == 15 and bc.needs_session(rule)
    assert bc.path(rule, DAY)["last"]["value"] == 2                                  # AAA DDD
    assert "the price 15 minutes ago" in bc.readback(rule)


def test_a_new_high_after_2pm_compares_with_the_high_as_of_2pm(monkeypatch):
    lv = _levels()
    t0 = bc._open_epoch(DAY)
    two = 270                                                                         # 2:00 PM = 9:30 + 270
    _record(lv, [(two, [100.0] * 4)], t0, high=[110.0] * 4)
    _record(lv, [(two + 30, [100.0] * 4)], t0, high=[112.0, 110.0, 110.0, 111.0])
    rule = bc.validate({"measure": "count", "when": {"cmp": [{"field": "day_high"}, ">", {"field": "high_at_1400"}]}})
    assert bc.path(rule, DAY)["last"]["value"] == 2
    assert "the day's high as of 2:00 PM" in bc.readback(rule)
    with pytest.raises(bc.RuleError):
        bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": "price_at_0915"}]}})


def test_for_the_last_n_minutes_means_at_every_minute(monkeypatch):
    lv = _levels()
    t0 = bc._open_epoch(DAY)
    seq = [[101, 101, 99, 101], [101, 99, 101, 101], [101, 101, 101, 101], [101, 101, 101, 101],
           [101, 101, 101, 101]]
    _record(lv, [(m + 1, [float(x) for x in px]) for m, px in enumerate(seq)], t0)
    rule = bc.validate({"measure": "count", "when": {"for": [3, ABOVE_VWAP]}})
    pts = {p["t"]: p["v"] for p in bc.path(rule, DAY)["points"]}
    assert list(pts.values())[-1] == 4                                               # minutes 3-5: all above
    rule4 = bc.validate({"measure": "count", "when": {"for": [4, ABOVE_VWAP]}})
    assert bc.path(rule4, DAY)["last"]["value"] == 3                                 # BBB dipped at minute 2
    assert "at every minute of the last 3 minutes" in bc.readback(rule)
    with pytest.raises(bc.RuleError):
        bc.validate({"measure": "count", "when": {"for": [500, ABOVE_VWAP]}})


# ── #3 price levels ──────────────────────────────────────────────────────────────────────────────────

def test_yesterdays_high_and_the_atr_and_the_volume_pace():
    lv = _levels(atr14=np.array([2.0, 2.0, 2.0, np.nan]), adr_pct20=np.full(4, 3.0))
    fr = _frame(lv, [106.0, 101.0, 103.0, 106.0], vol=[600.0, 100.0, 500.0, 500.0])
    above = {"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_high"}]}}
    assert _value(above, fr, lv) == 2
    one_atr = {"measure": "count", "when": {"cmp": [{"diff": ["price", "prev_close"]}, ">", {"times": ["atr_14", 1]}]}}
    assert _value(one_atr, fr, lv) == 2                                              # AAA CCC (DDD has no ATR)
    pace = {"measure": "count", "when": {"cmp": [{"field": "rvol"}, ">=", {"num": 2}]}}
    rule = bc.validate(pace)
    assert bc.start_minutes(rule) == 15
    fr_rows = np.stack([np.asarray(a, dtype=np.float64) for a in bc._frame_rows(fr)])
    lv_rows = np.stack([np.asarray(a, dtype=np.float64) for a in bc._level_arrays(lv)])
    import api.services.breadth_custom as mod
    ctx = bc.Ctx(date=DAY, t=bc._open_epoch(DAY, 60), tickers=lv["tickers"])
    orig = mod._volume_share
    mod._volume_share = lambda c: 0.25                                               # a quarter of a day by now
    try:
        rv = bc._field("rvol", fr_rows, lv_rows, ctx)[:4]
    finally:
        mod._volume_share = orig
    assert rv.tolist() == [2.4, 0.4, 2.0, 2.0]


def test_atr_is_wilders_true_range_average_and_adr_the_mean_range():
    rng = np.random.default_rng(5)
    c = 100 * np.exp(np.cumsum(rng.normal(0, 0.02, 40)))
    h, lo = c * 1.01, c * 0.985
    atr, adr = bl.range_state(h[None, :], lo[None, :], c[None, :], 14, 20)
    prev = np.r_[np.nan, c[:-1]]
    tr = np.fmax(h, prev) - np.fmin(lo, prev)
    tr[0] = h[0] - lo[0]                                                             # the first day: its own range
    ref = tr[:14].mean()
    for x in tr[14:]:
        ref = (ref * 13 + x) / 14
    assert atr[0] == pytest.approx(ref)
    assert adr[0] == pytest.approx(((h / lo - 1) * 100)[-20:].mean())


def test_earnings_and_ipo_dates():
    lv = _levels()
    fr = _frame(lv, [101.0] * 4)
    rep = {"measure": "count", "when": {"cmp": [{"field": "days_to_earnings"}, "<=", {"num": 0}]}}
    week = {"measure": "count", "when": {"all": [{"cmp": [{"field": "days_to_earnings"}, ">=", {"num": 0}]},
                                                 {"cmp": [{"field": "days_to_earnings"}, "<=", {"num": 5}]}]}}
    young = {"measure": "count", "when": {"cmp": [{"field": "days_since_ipo"}, "<", {"num": 365}]}}
    assert _value(rep, fr, lv, session_date=DAY) == 1                                # AAA reports today
    assert _value(week, fr, lv, session_date=DAY) == 2                               # AAA BBB
    assert _value(young, fr, lv, session_date=DAY) == 1                              # BBB listed in March


# ── #4 universes and the member's lists / scans ──────────────────────────────────────────────────────

def test_the_index_universes_come_from_the_screener():
    lv = _levels()
    fr = _frame(lv, [101.0, 99.0, 101.0, 101.0])
    for u, want in (("sp500", 1), ("ndx", 1), ("r2k", 2), ("dow", None)):
        assert _value({"measure": "count", "universe": u, "when": ABOVE_VWAP}, fr, lv) == want, u
    assert bc.readback(bc.validate({"measure": "pct", "universe": "r2k", "when": ABOVE_VWAP})).startswith(
        "Each minute, the % of Russell 2000 stocks")


def test_a_metric_counts_a_members_own_list_and_only_their_own(monkeypatch):
    from api.services import watchlist_service
    monkeypatch.setattr(watchlist_service, "get_watchlist",
                        lambda wid, user_id=None: {"items": [{"sym": "aaa"}, {"sym": "CCC"}]} if wid == "w1" else None)
    lv = _levels()
    fr = _frame(lv, [101.0, 101.0, 99.0, 101.0])
    mine = {"lists": [{"id": "w1", "name": "Leaders"}], "scans": []}
    rule = bc.validate(bc.bind_refs(bc.validate({"measure": "pct", "within": {"list": "w1"}, "when": ABOVE_VWAP}),
                                    "u1", mine))
    assert rule["within"] == {"list": "w1", "name": "Leaders"}
    assert _value(rule, fr, lv) == 50.0                                              # AAA yes, CCC no
    assert "stocks on your list “Leaders”" in bc.readback(rule)
    with pytest.raises(bc.RuleError):
        bc.bind_refs(bc.validate({"measure": "pct", "within": {"list": "w9"}, "when": ABOVE_VWAP}), "u1", mine)


def test_a_metric_counts_a_saved_scan_run_as_its_owner(monkeypatch):
    from api.services.screener import query, saved_screens
    seen = {}
    monkeypatch.setattr(saved_screens, "get", lambda sid, uid: {"spec": {"filters": []}} if (sid, uid) == ("s1", "u1")
                        else None)

    def run(spec, user_id=None, user=None):
        seen["user"] = user_id
        return {"total": 2, "rows": [{"ticker": "BBB"}, {"ticker": "DDD"}]}
    monkeypatch.setattr(query, "run_scan", run)
    lv = _levels()
    fr = _frame(lv, [99.0, 101.0, 101.0, 99.0])
    mine = {"lists": [], "scans": [{"id": "s1", "name": "Breakouts"}]}
    rule = bc.validate(bc.bind_refs(bc.validate({"measure": "count", "within": {"scan": "s1"}, "when": ABOVE_VWAP}),
                                    "u1", mine))
    assert rule["within"]["owner"] == "u1"
    assert _value(rule, fr, lv) == 1 and seen["user"] == "u1"


# ── #5 ways to measure ───────────────────────────────────────────────────────────────────────────────

def test_median_and_mean_of_a_term():
    lv = _levels()
    fr = _frame(lv, [102.0, 101.0, 97.0, 104.0])
    chg = {"change_pct": ["prev_close", "price"]}
    assert _value({"measure": "median", "of": chg}, fr, lv) == 1.5
    assert _value({"measure": "mean", "of": chg}, fr, lv) == 1.0
    assert _value({"measure": "median", "of": chg, "when": ABOVE_VWAP}, fr, lv) == 2.0
    assert bc.readback(bc.validate({"measure": "median", "of": chg})).startswith(
        "Each minute, the median of the % change from yesterday's close to price now across stocks")


def test_weighted_shares_and_ratios():
    lv = _levels()
    fr = _frame(lv, [101.0, 99.0, 99.0, 101.0], vol=[300.0, 100.0, 50.0, 50.0])
    cap = _value({"measure": "pct", "weight": "market_cap", "when": ABOVE_VWAP}, fr, lv)
    assert cap == pytest.approx(round(100 * (9e11 * 1.01 + 5e8 * 1.01) / (9e11 * 1.01 + 1e11 * .99 + 1e9 * .99 + 5e8 * 1.01), 1))
    up = {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}
    down = {"cmp": [{"field": "price"}, "<", {"field": "prev_close"}]}
    assert _value({"measure": "ratio", "weight": "volume", "when": up, "minus": down}, fr, lv) == round(350 / 150, 2)
    assert _value({"measure": "ratio", "when": up, "minus": down}, fr, lv) == 1.0
    with pytest.raises(bc.RuleError):
        bc.validate({"measure": "count", "weight": "volume", "when": up})


def test_beating_spy_its_sector_and_ranks():
    lv = _levels()
    fr = _frame(lv, [102.0, 101.0, 97.0, 99.0], spy=505.0)                          # SPY +1%
    chg = {"change_pct": ["prev_close", "price"]}
    beat = {"measure": "count", "when": {"cmp": [chg, ">", {"market": "SPY"}]}}
    assert _value(beat, fr, lv) == 1                                                 # AAA +2%
    sector = {"measure": "count", "when": {"cmp": [chg, ">", {"group": ["sector", "median", chg]}]}}
    assert _value(sector, fr, lv) == 2                                               # AAA in tech, DDD in energy
    top = {"measure": "count", "when": {"cmp": [{"rank": {"change_pct": ["close_21d_ago", "price"]}}, ">=", {"num": 75}]}}
    assert _value(top, fr, lv) == 2                                                  # AAA BBB lead the month
    r = bc.validate(beat)
    assert "SPY's % change today" in bc.readback(r)


def test_split_cards_take_every_measure():
    lv = _levels()
    fr = _frame(lv, [102.0, 101.0, 97.0, 99.0])
    bc.record_frame(DAY, fr, lv, now=5_000)
    rule = bc.validate({"measure": "median", "of": {"change_pct": ["prev_close", "price"]}, "by": "sector"})
    rows = {r["name"]: r["value"] for r in bc.breakdown(rule, DAY)["rows"]}
    assert rows == {"Technology": 1.5, "Energy": -2.0}
