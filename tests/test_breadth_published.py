"""⭐⭐ Unit 2 point in time (2026-11-29) -- a formula reads UCT's own breadth series AS UCT PUBLISHED THEM.

The fixture mixes published and reconstructed rows: a collector row written weeks late (a backfill), a row written the
evening after its session (live), a row marked ``_reconstructed``, a row whose rating the exposure model filled, a
rating dated before the current formula was published, and a rewrite stamped two sessions late. Every affected series
gets its own point-in-time test: only a session's value from that session, the history beginning by name.
"""
import asyncio
import json

import pytest

from api.services import breadth_monitor, breadth_published as bp, breadth_symbols as bs
from api.services import breadth_uct_exposure_model as uxm
from api.services.cache import cache

BASE = {"pct_above_50sma": 50.0, "up_4pct_today": 100, "down_4pct_today": 50, "universe_count": 1000,
        "new_52w_highs": 20, "new_52w_lows": 10, "adv_decline": 300, "vix": 18.0, "cboe_putcall": 0.7,
        "aaii_spread": 5.0, "cnn_fear_greed": 55.0}

#: (session, created_at UTC, overrides) -- the collector's row and the instant it was written
ROWS = [
    ("2026-08-18", "2026-10-01 14:00:00", {"pct_above_50sma": 41.0}),                # backfilled weeks later
    ("2026-08-19", "2026-08-19 21:20:00", {"pct_above_50sma": 42.0, "uct_exposure": 40}),   # before the formula
    ("2026-08-20", "2026-08-21 02:05:00", {"pct_above_50sma": 43.0, "uct_exposure": 45,
                                           uxm.MARK: True}),                         # live; the model's rating
    ("2026-08-21", "2026-08-24 13:00:00", {"pct_above_50sma": 44.0, "uct_exposure": 50,
                                           "_reconstructed": True}),                 # marked reconstructed
    ("2026-08-24", "2026-08-24 21:20:00", {"pct_above_50sma": 45.0, "uct_exposure": 70}),
    ("2026-08-25", "2026-08-27 21:20:00", {"pct_above_50sma": 46.0, "uct_exposure": 75}),   # rewritten 2 sessions late
    ("2026-08-26", "2026-08-26 21:20:00", {"pct_above_50sma": 47.0, "uct_exposure": 80}),
]
LIVE = ["2026-08-19", "2026-08-20", "2026-08-24", "2026-08-26"]


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_MONITOR_DB", str(tmp_path / "breadth.db"))
    breadth_monitor.init_db()
    for d, created, over in ROWS:
        assert breadth_monitor.store_snapshot(d, {**BASE, **over})
        with breadth_monitor._conn() as c:
            c.execute("UPDATE breadth_snapshots SET created_at = ? WHERE date = ?", (created, d))
            c.commit()
    monkeypatch.setattr(bs, "_live_map", lambda: {})          # no developing candle: the sealed record only
    cache.delete_prefix("breadth_history_")
    yield
    cache.delete_prefix("breadth_history_")


def _series(sym):
    return [(b["t"], b["c"]) for b in bp.build_bars(sym, "D", 400)["bars"]]


def test_recorded_live_is_the_session_after_at_the_latest():
    assert bp.recorded_live("2026-08-21", "2026-08-24 13:00:00")        # Friday's row on Monday: the next session
    assert not bp.recorded_live("2026-08-25", "2026-08-27 00:00:00")    # two sessions later: not the published value
    assert not bp.recorded_live("2026-08-25", None)


def test_ucta50_places_only_live_sessions_and_never_a_backfilled_or_reconstructed_row(store):
    got = _series("UCTA50")
    assert [d for d, _ in got] == LIVE
    assert dict(got) == {"2026-08-19": 42.0, "2026-08-20": 43.0, "2026-08-24": 45.0, "2026-08-26": 47.0}
    f = bp.build_bars("UCTA50")["freshness"]
    assert f["historyBegins"] == "2026-08-19" and f["historyBasis"] == "published"
    assert "first session UCT published it live" in f["historyFrom"]


def test_uctexp_is_the_morning_wires_published_rating_only(store):
    got = _series("UCTEXP")
    # 08-19 before the formula was published, 08-20 the model's value, 08-21 reconstructed, 08-25 rewritten late
    assert got == [("2026-08-24", 70.0), ("2026-08-26", 80.0)]
    f = bp.build_bars("UCTEXP")["freshness"]
    assert f["historyBegins"] == "2026-08-24" and "Morning Wire published" in f["historyFrom"]


def test_ucths_has_no_published_record_says_so_and_begins_at_the_first_live_row(store):
    got = _series("UCTHS")
    assert [d for d, _ in got] == LIVE
    f = bp.build_bars("UCTHS")["freshness"]
    assert f["historyBegins"] == "2026-08-19"
    assert "first session UCT's collector recorded live" in f["historyFrom"]
    assert "keeps no record of the score it published" in f["historyFrom"]


@pytest.mark.parametrize("sym", sorted(bs.SYMBOLS))
def test_every_uct_series_reads_no_session_that_was_not_published_live(store, sym):
    """All 45: whatever a series holds, it holds only live, unreconstructed sessions."""
    out = bp.build_bars(sym, "D", 400)
    assert set(b["t"] for b in out["bars"]) <= set(LIVE)
    assert out.get("freshness") or out.get("note")
    if sym in ("UCTA20", "UCTA150"):          # the collector never measured them: no published history at all
        assert out["bars"] == [] and "has not yet published" in out["note"]


def test_a_derived_ratio_is_the_monitors_derivation_over_the_collectors_rows(store):
    got = dict(_series("UCTR5"))
    assert set(got) == set(LIVE) and got["2026-08-19"] == 2.0


def test_the_route_serves_the_published_read_only_when_asked(store, monkeypatch):
    from api.routers import bars
    asked = []
    monkeypatch.setattr(bars, "serve_bars_http", lambda *a, **k: asked.append(a) or bars.JSONResponse({"chart": 1}))
    monkeypatch.setenv("BARS_ORIGIN_URL", "")
    pit = asyncio.run(bars.get_bars("UCTEXP", _access={}, tf="D", bars=50, since="", to="", warm=0, session="",
                                    pit=1, request=None))
    body = json.loads(pit.body)
    assert body["pit"] is True and [b["t"] for b in body["bars"]] == ["2026-08-24", "2026-08-26"]
    assert pit.headers["Cache-Control"] == "no-cache" and not asked
    chart = asyncio.run(bars.get_bars("UCTEXP", _access={}, tf="D", bars=50, since="", to="", warm=0, session="",
                                      pit=0, request=None))
    assert json.loads(chart.body) == {"chart": 1} and asked              # the chart's own read is unchanged
    spy = asyncio.run(bars.get_bars("SPY", _access={}, tf="D", bars=50, since="", to="", warm=0, session="",
                                    pit=1, request=None))
    assert json.loads(spy.body) == {"chart": 1}                          # not a UCT series: the ordinary path


def test_the_exposure_points_and_the_bars_read_ask_one_predicate():
    rows = [{"date": "2026-08-21", "uct_exposure": 50}, {"date": "2026-08-24", "uct_exposure": 70, uxm.MARK: True},
            {"date": "2026-08-25", "uct_exposure": 80}, {"date": "2026-08-26", "uct_exposure": 90, "_reconstructed": True}]
    assert [uxm.is_published_rating(r) for r in rows] == [False, False, True, False]
