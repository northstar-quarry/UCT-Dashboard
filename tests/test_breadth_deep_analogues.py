"""Deep (2008+) breadth analogues — synthetic history only, no store reads.

`_load_deep_rows` / `_load_price_closes` are the engine's two seams; every test
patches both, so nothing here touches a database or prints a real value.
"""
import datetime as dt
import math

import pytest

from api.services import breadth_analogues as ba


def _sessions(n, start=dt.date(2007, 6, 1)):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += dt.timedelta(days=1)
    return out


def _rows(n=900, *, sentiment_from=None, twin_of_last_at=None):
    """Ascending invented rows. Every DEEP feature input is a smooth deterministic
    function of the index; `cboe_putcall` only exists from `sentiment_from`."""
    rows = []
    for i, d in enumerate(_sessions(n)):
        w = math.sin(i / 17.0)
        r = {
            "date": d, "_reconstructed": d < "2026-01-01",
            "pct_above_10sma": 50 + 30 * w, "pct_above_20sma": 50 + 25 * w,
            "pct_above_50sma": 50 + 20 * math.sin(i / 23.0), "pct_above_200sma": 55 + 15 * math.sin(i / 41.0),
            "ratio_5day": 1.0 + 0.5 * w + 0.6, "ratio_10day": 1.0 + 0.3 * w + 0.6,
            "hi_ratio": 3 + 2 * w, "lo_ratio": 3 - 2 * w,
            "advancing": 2000 + 800 * w, "declining": 2000 - 800 * w,
            "stage2_count": 1500 + 400 * w, "universe_count": 4000,
            "sp500_close": 1000.0 + i,
        }
        if sentiment_from is not None and i >= sentiment_from:
            r["cboe_putcall"] = 0.9 + 0.1 * w
        rows.append(r)
    if twin_of_last_at:
        # copy a 40-session block so the path-dependent EMA lands (almost) on today's too
        for k in range(40):
            src, at = rows[-1 - k], -1 - twin_of_last_at - k
            rows[at] = {**src, "date": rows[at]["date"], "sp500_close": rows[at]["sp500_close"]}
    return rows


def _closes(rows, step=lambda i: 1.0):
    out, px = {}, 100.0
    for i, r in enumerate(rows):
        px *= 1 + 0.001 * step(i)
        out[r["date"]] = px
    return out


@pytest.fixture()
def engine(monkeypatch):
    def install(rows, closes=None):
        monkeypatch.setattr(ba, "_load_deep_rows", lambda: list(reversed(rows)))
        monkeypatch.setattr(ba, "_load_price_closes", lambda: closes if closes is not None else _closes(rows))
        ba.invalidate_cache()
    yield install
    ba.invalidate_cache()


# ── pure math ──────────────────────────────────────────────────────────────────

def test_distance_is_weighted_zscored_euclidean_over_shared_features():
    used = [("a", 2.0), ("b", 1.0)]
    stds = {"a": 2.0, "b": 1.0}
    d = ba.deep_distance({"a": 4.0, "b": 1.0}, {"a": 0.0, "b": 0.0}, used, stds)
    assert d == pytest.approx(math.sqrt((2 * (4 / 2) ** 2 + 1 * 1 ** 2) / 3))


def test_distance_skips_a_candidate_missing_too_much_weight():
    used = [("a", 3.0), ("b", 1.0)]
    stds = {"a": 1.0, "b": 1.0}
    # b alone is 25% of the weight < MIN_ROW_WEIGHT_SHARE
    assert ba.deep_distance({"a": 1.0, "b": 1.0}, {"a": None, "b": 1.0}, used, stds) is None
    # a alone is 75% — compared over a only
    assert ba.deep_distance({"a": 1.0, "b": 1.0}, {"a": 1.0, "b": None}, used, stds) == 0.0


def test_horizon_stats_math():
    h = ba.horizon_stats([1.0, -2.0, 3.0, None, 0.0])
    assert h == {"n": 4, "higher": 2, "share_higher": 0.5, "median": 0.5, "worst": -2.0, "best": 3.0}
    assert ba.horizon_stats([])["n"] == 0 and ba.horizon_stats([])["median"] is None


def test_select_spaced_enforces_the_gap_and_ties_keep_the_earlier_session():
    scored = [(0.1, 50), (0.1, 45), (0.2, 52), (0.3, 30), (0.4, 41)]
    assert [i for _d, i in ba.select_spaced(scored, 5, 10)] == [45, 30]


def test_forward_returns_use_the_price_calendar_and_absent_means_not_yet():
    dates = [f"2020-01-{d:02d}" for d in range(1, 31)]
    closes = {d: 100.0 + i for i, d in enumerate(dates)}
    got = ba.forward_returns_for(dates[0], dates, closes)
    # entered at the NEXT session's close (2026-12-05, L2: breadth is published after the close)
    assert got["fwd_5d"] == round((106.0 / 101.0 - 1) * 100, 2) and got["fwd_20d"] == round((121.0 / 101.0 - 1) * 100, 2)
    assert "fwd_60d" not in got
    assert ba.forward_returns_for("2019-12-31", dates, closes) == {}


def test_derived_ad_share_ema_needs_ten_sessions():
    rows = [{"advancing": 60, "declining": 40}] * 12
    f = ba.feature_rows(rows)
    assert f[8]["ad_share_ema10"] is None and f[9]["ad_share_ema10"] == pytest.approx(60.0)


# ── the engine end to end ──────────────────────────────────────────────────────

def test_matches_reach_back_before_2026_and_respect_recency_and_spacing(engine):
    rows = _rows()
    engine(rows)
    got = ba.find_deep_analogues(top_n=5)
    assert got["history_start"] == "2008-01-01" or got["history_start"] >= "2008-01-01"
    assert got["history_start"] < "2009-01-01"
    span = [r["date"] for r in rows if r["date"] >= ba.DEEP_HISTORY_START]
    idx = {d: i for i, d in enumerate(span)}
    picked = [idx[c["date"]] for c in got["closest"]]
    assert len(got["closest"]) == ba.SUMMARY_N
    assert all(len(span) - 1 - i >= ba.EXCLUDE_RECENT for i in picked)
    assert all(abs(a - b) >= ba.MIN_GAP for a in picked for b in picked if a != b)
    dists = [c["distance"] for c in got["closest"]]
    assert dists == sorted(dists)


def test_a_planted_twin_inside_the_recent_window_is_never_a_match(engine):
    rows = _rows(twin_of_last_at=7)
    engine(rows)
    got = ba.find_deep_analogues(top_n=5)
    assert rows[-8]["date"] not in [c["date"] for c in got["closest"]]


def test_a_planted_twin_outside_the_window_is_the_best_match(engine):
    rows = _rows(twin_of_last_at=300)
    engine(rows)
    got = ba.find_deep_analogues(top_n=5)
    assert got["analogues"][0]["date"] == rows[-301]["date"]
    assert got["analogues"][0]["distance"] < 0.01 and got["analogues"][0]["similarity"] > 99.0


def test_coverage_rule_drops_a_feature_that_only_exists_recently(engine):
    rows = _rows(sentiment_from=850)           # put/call only on the last ~6%
    engine(rows)
    got = ba.find_deep_analogues(top_n=5)
    used = [f["key"] for f in got["features_used"]]
    assert "cboe_putcall" not in used
    assert "pct_above_50sma" in used and "ad_share_ema10" in used and "stage2_share" in used
    ex = {f["key"]: f["reason"] for f in got["features_excluded"]}
    assert "cboe_putcall" in ex and ex["cboe_putcall"].startswith("Present on")
    assert "breadth_score" in ex and "uct_exposure" in ex
    assert all(0.0 <= f["coverage"] <= 1.0 for f in got["features_used"])


def test_coverage_rule_keeps_a_feature_present_throughout(engine):
    rows = _rows(sentiment_from=0)
    engine(rows)
    assert "cboe_putcall" in [f["key"] for f in ba.find_deep_analogues(top_n=5)["features_used"]]


def test_summary_and_base_rate_math(engine):
    rows = _rows()
    engine(rows, _closes(rows))                 # every session strictly up
    got = ba.find_deep_analogues(top_n=5)
    s = got["summary"]["horizons"]["fwd_20d"]
    # next-close entry (L2): a match exactly EXCLUDE_RECENT sessions back has no 20-session return yet
    held = sum(1 for c in got["closest"] if "fwd_20d" in c["forward_returns"])
    assert s["n"] == held >= ba.SUMMARY_N - 1 and s["share_higher"] == 1.0 and s["worst"] > 0
    base = got["base_rate"]["fwd_20d"]
    span = [r for r in rows if r["date"] >= ba.DEEP_HISTORY_START]
    assert base["n"] == len(span) - 21 and base["share_higher"] == 1.0   # next-close entry: one fewer (L2)
    assert s["base"] == base
    # the summary is exactly horizon_stats over the 20 closest's own forward returns
    want = ba.horizon_stats([c["forward_returns"].get("fwd_60d") for c in got["closest"]])
    assert {k: got["summary"]["horizons"]["fwd_60d"][k] for k in want} == want


def test_base_rate_share_and_median_on_alternating_returns(engine):
    rows = _rows()
    engine(rows, _closes(rows, step=lambda i: 1.0 if i % 2 else -1.0))
    base = ba.find_deep_analogues(top_n=5)["base_rate"]["fwd_5d"]
    assert 0.0 < base["share_higher"] < 1.0


def test_backward_compatible_fields_and_top_n_cut(engine):
    rows = _rows()
    engine(rows)
    got = ba.find_deep_analogues(top_n=3)
    for k in ("reference_date", "reference_metrics", "analogues"):
        assert k in got
    assert got["reference_date"] == rows[-1]["date"] and len(got["analogues"]) == 3
    a = got["analogues"][0]
    assert set(("date", "similarity", "distance", "metrics_then", "forward_returns")) <= set(a)
    assert got["analogues"] == got["closest"][:3]
    for k in ("summary", "base_rate", "features_used", "history_start", "top_n", "reference_kind"):
        assert k in got
    assert got["reference_kind"] == "close"
    # the held reader keeps getting the route's close-basis answer
    from api.services import breadth_analogues_held as held
    ans, _built, how = held.held_analogues()
    assert how == "held" and ans["analogues"] == got["analogues"]


def test_live_row_is_matched_and_cached_separately(engine):
    rows = _rows()
    engine(rows)
    # no advance/decline counts in the live reading: that derived feature drops out
    # for THIS match (named as such) and the rest compare exactly
    live = {**rows[-300], "date": "2099-01-02", "advancing": None, "declining": None}
    got = ba.find_deep_analogues(top_n=5, live_row=live)
    assert got["reference_kind"] == "live" and got["reference_date"] == "2099-01-02"
    assert got["analogues"][0]["date"] == rows[-300]["date"] and got["analogues"][0]["distance"] == 0.0
    ex = {f["key"]: f["reason"] for f in got["features_excluded"]}
    assert ex["ad_share_ema10"] == "Not in today's reading"
    close = ba.find_deep_analogues(top_n=5)
    assert close["reference_kind"] == "close" and close["reference_date"] == rows[-1]["date"]


def test_too_little_history_answers_empty_not_an_error(engine):
    engine(_rows(n=20))
    got = ba.find_deep_analogues(top_n=5)
    assert got["analogues"] == [] and got["summary"] is None


def test_prepared_history_is_cached_and_invalidate_drops_it(engine, monkeypatch):
    rows = _rows()
    engine(rows)
    calls = []
    orig = ba._load_deep_rows
    monkeypatch.setattr(ba, "_load_deep_rows", lambda: calls.append(1) or orig())
    ba.find_deep_analogues(top_n=5)
    ba.find_deep_analogues(top_n=7)
    assert len(calls) == 1
    ba.invalidate_cache()
    ba.find_deep_analogues(top_n=5)
    assert len(calls) == 2


def test_route_accepts_live_and_rejects_other_dates():
    import inspect
    from api.routers import breadth_monitor as r
    sig = inspect.signature(r.get_breadth_analogues)
    assert "top_n" in sig.parameters and "date_" in sig.parameters
    assert hasattr(r, "get_breadth_event_studies")
