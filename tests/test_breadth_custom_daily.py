"""Custom metrics over daily history (owner 2026-12-06, Monitor columns): the daily engine must give the SAME number
the live engine gives on that day — same formulas, levels rebuilt per day. Synthetic values only."""
import numpy as np
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_custom_daily as bcd
from api.services import breadth_live as bl


@pytest.fixture(autouse=True)
def _iso(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "c.db"))
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "none.db"))
    bc.reset()


N, T = 40, 700


def _market(seed=11):
    rng = np.random.default_rng(seed)
    c = 50 * np.exp(np.cumsum(rng.normal(0, 0.02, (N, T)), axis=1))
    c[3, :420] = np.nan                                       # a late listing
    c[7, 500:505] = np.nan                                    # a gap
    o = c * np.exp(rng.normal(0, 0.006, (N, T)))
    h = np.fmax(o, c) * (1 + rng.uniform(0, 0.02, (N, T)))
    lo = np.fmin(o, c) * (1 - rng.uniform(0, 0.02, (N, T)))
    v = rng.uniform(1e5, 2e6, (N, T))
    v[np.isnan(c)] = np.nan
    return o, h, lo, c, v


RULES = {
    "up_volume": {"measure": "sum", "of": {"field": "volume"},
                  "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}},
    "above_50": {"measure": "pct", "when": {"cmp": [{"field": "price"}, ">", {"field": "sma_50"}]}},
    "up4": {"measure": "count", "when": {"cmp": [{"change_pct": ["prev_close", "price"]}, ">=", {"num": 4}]}},
    "new_hi": {"measure": "count", "when": {"cmp": [{"field": "day_high"}, ">=", {"field": "high_52w"}]}},
    "ema": {"measure": "pct", "when": {"cmp": [{"field": "price"}, ">", {"field": "ema_20"}]}},
    "rsi": {"measure": "median", "of": {"field": "rsi_14"}},
    "atr": {"measure": "count", "when": {"cmp": [{"diff": ["price", "prev_close"]}, ">", {"times": ["atr_14", 0.5]}]}},
    "vol": {"measure": "count", "when": {"cmp": [{"field": "volume"}, ">", {"times": ["avg_volume_20d", 1.2]}]}},
    "rank": {"measure": "count", "when": {"cmp": [{"rank": {"change_pct": ["close_21d_ago", "price"]}}, ">=",
                                                   {"num": 80}]}},
    "net": {"measure": "net", "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_high"}]},
            "minus": {"cmp": [{"field": "price"}, "<", {"field": "prev_low"}]}},
    "ratio": {"measure": "ratio", "weight": "volume", "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]},
              "minus": {"cmp": [{"field": "price"}, "<", {"field": "prev_close"}]}},
}


def _live_value(rule, o, h, lo, c, v, d):
    tickers = [f"S{i}" for i in range(N)]
    lv = bl.build_levels(tickers, c[:, :d], v[:, :d], 0)
    lv["atr14"], lv["adr_pct20"] = bl.range_state(h[:, d - 261:d], lo[:, d - 261:d], c[:, d - 261:d])
    lv["in_uct"] = np.ones(N, dtype=np.float32)
    col = lambda a: {t: (None if np.isnan(x) else float(x)) for t, x in zip(tickers, a[:, d])}   # noqa: E731
    prev = lambda a: {t: (None if np.isnan(x) else float(x)) for t, x in zip(tickers, a[:, d - 1])}   # noqa: E731
    fr = bc.build_frame(lv, col(c), col(o), col(h), col(lo), col(v), None, prev(h), prev(lo), prev(c))
    return bc.live_values({"k": rule}, fr, lv).get("k")


@pytest.mark.parametrize("name", sorted(RULES))
def test_a_days_history_value_equals_the_live_engines_value_that_day(name):
    o, h, lo, c, v = _market()
    rule = bc.validate(RULES[name])
    start = T - 6
    fr, lv = bcd.block(o, h, lo, c, v, start, {"uct": ~np.isnan(c)})
    hist = bcd.values(rule, fr, lv)
    for j, d in enumerate(range(start, T)):
        live = _live_value(rule, o, h, lo, c, v, d)
        if isinstance(live, float) or isinstance(hist[j], float):
            assert hist[j] == pytest.approx(live, abs=0.051), (name, d)    # 1-decimal / 2-decimal rounding
        else:
            assert hist[j] == live, (name, d)


def test_intraday_only_parts_have_no_history():
    ok, why = bcd.history_support(bc.validate({"measure": "pct", "when": {"cmp": [{"field": "price"}, ">",
                                                                                   {"field": "vwap"}]}}))
    assert not ok and "intraday only" in why
    assert bcd.history_support(bc.validate(RULES["above_50"])) == (True, None)
    assert not bcd.history_support(bc.validate({"measure": "count", "when": {"for": [10, RULES["up4"]["when"]]}}))[0]


# ── the store ────────────────────────────────────────────────────────────────────────────────────────

ABOVE = {"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}}


def test_history_values_outrank_recorded_closes_and_never_the_other_way():
    key = bc.rule_key(bc.validate(ABOVE))
    bcd.put(key, [("2026-12-03", 5.0), ("2026-12-04", 6.0)], "close")
    bcd.put(key, [("2026-12-03", 7.0)], "history")
    bcd.put(key, [("2026-12-03", 1.0), ("2026-12-04", 9.0)], "close")
    assert bcd.series(key) == [["2026-12-03", 7.0], ["2026-12-04", 9.0]]


def test_a_rule_is_queued_for_history_once_or_starts_today_with_its_reason():
    r = bc.validate(ABOVE)
    assert bcd.request_history(r)["state"] == "queued"
    assert [k for k, _ in bcd.queued()] == [bc.rule_key(r)]
    vw = bc.validate({"measure": "pct", "when": {"cmp": [{"field": "price"}, ">", {"field": "vwap"}]}})
    st = bcd.request_history(vw)
    assert st["state"] == "today" and "intraday only" in st["reason"]


def test_each_finished_sessions_close_is_recorded_from_the_minute_store(monkeypatch):
    import datetime as dt
    from zoneinfo import ZoneInfo
    tickers = ["A", "B"]
    lv = {"tickers": tickers, "prev_close": np.array([10.0, 10.0])}
    bc.save_metric("u1", "Up", ABOVE)
    for day, px in (("2026-12-03", [11.0, 9.0]), ("2026-12-04", [11.0, 11.0])):
        t = dt.datetime.fromisoformat(day + "T15:59:00").replace(tzinfo=ZoneInfo("America/New_York")).timestamp()
        fr = bc.build_frame(lv, dict(zip(tickers, px)), {}, {}, {}, {})
        bc.record_frame(day, fr, lv, now=t)
    after_close = dt.datetime(2026, 12, 4, 16, 5, tzinfo=ZoneInfo("America/New_York"))
    assert bcd.record_closes(after_close) == 2
    assert bcd.series(bc.rule_key(bc.validate(ABOVE))) == [["2026-12-03", 1.0], ["2026-12-04", 2.0]]
    assert bcd.record_closes(after_close) == 0                                        # idempotent
    during = dt.datetime(2026, 12, 4, 15, 0, tzinfo=ZoneInfo("America/New_York"))
    bc.reset()
    assert bcd._session_over("2026-12-04", during) is False
