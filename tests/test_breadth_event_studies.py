"""Event studies — synthetic rows only."""
import pytest

from api.services import breadth_analogues as ba
from api.services import breadth_event_studies as es


def test_dedupe_cooldown_keeps_only_the_first_of_a_cluster():
    assert es.dedupe([5, 6, 7, 14, 15, 30, 39, 40], cooldown=10) == [5, 15, 30, 40]
    assert es.dedupe([]) == []


def test_trailing_cut_is_the_client_quantile_with_no_lookahead():
    vals = list(range(1, 41))                       # ascending
    cuts = es.trailing_cuts(vals, window=20, q=0.95, min_n=20)
    assert cuts[18] is None                          # 19 values: below the floor
    assert cuts[19] == 20                            # sorted[1..20][floor(20*.95)=19] = 20
    assert cuts[39] == 40                            # window slid to 21..40


def test_zweig_fires_only_on_a_thrust_from_below_low_to_above_high():
    ratios = [0.35] * 15 + [0.9] * 6
    e = es.zweig_ema(ratios)
    rows = [{"date": f"d{i}"} for i in range(len(ratios))]
    ctx = {"zweig": e, "cuts": {}}
    hits = [es._zweig(rows, ctx, i) for i in range(len(rows))]
    assert hits[:9] == [None] * 9
    assert any(hits) and all(h is False for h in hits[9:15])


def _row(i, **kw):
    return {"date": f"2010-01-{i:02d}" if i < 32 else f"2010-02-{i - 31:02d}", **kw}


def test_study_counts_dedupes_and_is_null_aware():
    # 90% up-volume (ratio >= 9) on sessions 2,3,4 (one cluster) and 20; absent on 10..12
    rows = []
    for i in range(30):
        uv = 9.5 if i in (2, 3, 4, 20) else 1.0
        rows.append({"date": f"s{i:03d}", "up_vol_ratio": None if 10 <= i <= 12 else uv})
    fwd = [{"fwd_5d": (1.0 if i == 2 else -1.0), "fwd_20d": 2.0} for i in range(30)]
    out = {e["key"]: e for e in es.study(rows, fwd)}
    v = out["vol90up"]
    assert v["raw_firings"] == 4 and v["occurrences"] == 2
    assert v["measurable_sessions"] == 27 and v["measurable_from"] == "s000"
    assert v["last_date"] == "s020" and v["dates"] == ["s002", "s020"]
    assert v["forward"]["fwd_5d"] == {"n": 2, "share_higher": 0.5, "median": 0.0}
    # never measurable → zero sessions, not "never fired over 30"
    assert out["atrFroth"]["measurable_sessions"] == 0 and out["atrFroth"]["measurable_from"] is None


def test_ftd_is_not_measurable_without_the_index_bars():
    # (owner 2026-12-03) O'Neil's rule reads the S&P 500 / Nasdaq bars; the collector's is_ftd flag is not used
    rows = [{"date": "a", "is_ftd": True, "qqq_day_pct": 1.5}, {"date": "b", "is_ftd": True, "qqq_day_pct": 1.5}]
    ctx = es.build_context(rows, nyse={})
    assert es._ftd(rows, ctx, 0) is None and es._ftd(rows, ctx, 1) is None


def test_mcclellan_tiers_match_the_heatmap_bands():
    hot = es._tier_between("mcclellan_osc", 80, 200)
    assert hot([{"mcclellan_osc": 81}], {}, 0) is True
    assert hot([{"mcclellan_osc": 80}], {}, 0) is False
    assert hot([{"mcclellan_osc": 250}], {}, 0) is False      # the 'a' band, not g3


def test_event_studies_end_to_end_uses_the_shared_history(monkeypatch):
    import datetime as dt
    days = [(dt.date(2008, 1, 1) + dt.timedelta(days=k)).isoformat() for k in range(600)]
    rows = []
    for i, d in enumerate(days):
        rows.append({"date": d, "up_vol_ratio": 9.5 if i % 50 == 0 else 1.0,
                     "pct_above_50sma": 50 + (i % 7), "pct_above_200sma": 50 + (i % 11),
                     "hi_ratio": i % 13, "lo_ratio": (i * 7) % 13})
    closes = {r["date"]: 100.0 + i for i, r in enumerate(rows)}
    monkeypatch.setattr(ba, "_load_deep_rows", lambda: list(reversed(rows)))
    monkeypatch.setattr(ba, "_load_price_closes", lambda: closes)
    ba.invalidate_cache()
    try:
        got = es.event_studies()
        assert got["history_start"] == rows[0]["date"] and got["sessions"] == 600
        assert got["base_rate"]["fwd_20d"]["share_higher"] == 1.0
        ev = {e["key"]: e for e in got["events"]}
        assert ev["vol90up"]["occurrences"] == 12
        assert ev["vol90up"]["forward"]["fwd_20d"]["share_higher"] == 1.0
        assert set(ev) == {d["key"] for d in es.EVENTS}
        assert es.event_studies() is got                       # cached
    finally:
        ba.invalidate_cache()
