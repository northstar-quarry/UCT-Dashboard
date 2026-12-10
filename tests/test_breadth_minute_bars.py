"""Breadth minute candles + the A/D tickers (owner 2026-12-04): every live tip reading folds into its minute's OHLC,
per universe; /api/bars serves 1-60 minute candles from that record; today's daily candle is built from it; the
daily-resetting net advancers read UCTAD / USAD / NYAD / NSAD and the cumulative lines UCTADL / USADL / NYADL / NSADL.

All values are synthetic."""
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import breadth_minute_bars as bmb

ET = ZoneInfo("America/New_York")
DAY = "2026-12-03"                                    # a Thursday session


def at(h, m, s=0, day=DAY):
    y, mo, d = (int(x) for x in day.split("-"))
    return datetime(y, mo, d, h, m, s, tzinfo=ET).timestamp()


@pytest.fixture(autouse=True)
def _store(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_MINUTE_DB", str(tmp_path / "minute.db"))
    bmb.reset()
    yield
    bmb.reset()


# ── the record ────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_minute_is_the_ohlc_of_every_reading_inside_it():
    for s, v in ((2, 10), (4, 25), (6, -5), (58, 7)):
        bmb.observe({"uct": {"adv_decline": v, "pct_above_50sma": 50 + v / 10}}, DAY, now=at(10, 0, s))
    bmb.observe({"uct": {"adv_decline": 40}}, DAY, now=at(10, 1, 1))
    got = bmb.minute_series("uct", "adv_decline")
    assert [b for (_m, _d, b, _u) in got] == [[10, 25, -5, 7], [40, 40, 40, 40]]
    assert got[0][0] == int(at(10, 0))                                  # the minute's start, unix seconds


def test_universes_record_side_by_side_and_private_fields_are_dropped():
    bmb.observe({"uct": {"adv_decline": 1, "_measured": 9}, "us": {"adv_decline": 2}, "nyse": {"adv_decline": 3},
                 "bogus": {"adv_decline": 4}}, DAY, now=at(11, 0, 2))
    assert bmb.minute_series("us", "adv_decline")[0][2] == [2, 2, 2, 2]
    assert bmb.minute_series("nyse", "adv_decline")[0][2] == [3, 3, 3, 3]
    assert bmb.minute_series("uct", "_measured") == []
    assert bmb.minute_series("bogus", "adv_decline") == []


def test_a_restart_mid_minute_continues_the_candle_instead_of_reopening_it():
    bmb.observe({"uct": {"adv_decline": 100}}, DAY, now=at(10, 5, 2))
    bmb.observe({"uct": {"adv_decline": 140}}, DAY, now=at(10, 5, 4))
    bmb._forming.clear()                                                # a new process
    bmb.observe({"uct": {"adv_decline": 90}}, DAY, now=at(10, 5, 6))
    assert bmb.minute_series("uct", "adv_decline")[0][2] == [100, 140, 90, 90]


def test_nothing_is_recorded_outside_the_regular_session():
    assert bmb.observe({"uct": {"adv_decline": 1}}, DAY, now=at(9, 29, 50)) == 0
    assert bmb.observe({"uct": {"adv_decline": 1}}, DAY, now=at(16, 0, 1)) == 0
    assert bmb.observe({"uct": {"adv_decline": 1}}, "2026-12-05", now=at(11, 0, day="2026-12-05")) == 0   # Saturday
    assert bmb.minute_series("uct", "adv_decline") == []


def test_the_day_from_the_record():
    for (h, m, v) in ((9, 30, 3), (9, 31, 80), (12, 0, -60), (15, 59, 20)):
        bmb.observe({"us": {"adv_decline": v}}, DAY, now=at(h, m, 5))
    o, h, l, c, n = bmb.session_ohlc("us", DAY)["adv_decline"]
    assert (o, h, l, c, n) == (3, 80, -60, 20, 4)
    assert bmb.session_ohlc("us", "2026-12-02") == {}


# ── aggregation + liveness ──────────────────────────────────────────────────────────────────────────────────

def _minutes(day=DAY, start=(9, 30), n=90, v0=0):
    out = []
    for k in range(n):
        mm = start[0] * 60 + start[1] + k
        t = int(at(mm // 60, mm % 60, day=day))
        out.append((t, day, [v0 + k, v0 + k + 2, v0 + k - 2, v0 + k + 1], t + 59.0))
    return out


def test_buckets_are_session_anchored_and_never_span_two_sessions():
    one_h = bmb.aggregate(_minutes(n=90), 60)
    assert [b["t"] for b in one_h] == [int(at(9, 30)), int(at(10, 30))]        # 9:30-10:30, not 9:00-10:00
    assert one_h[0]["o"] == 0 and one_h[0]["c"] == 60 and one_h[0]["h"] == 61 and one_h[0]["l"] == -2
    five = bmb.aggregate(_minutes(n=12), 5)
    assert [b["t"] for b in five] == [int(at(9, 30)), int(at(9, 35)), int(at(9, 40))]
    two = bmb.aggregate(_minutes(n=3, start=(15, 57)) + _minutes(day="2026-12-04", n=3), 15)
    assert len(two) == 2 and two[1]["t"] == int(at(9, 30, day="2026-12-04"))


def test_only_a_freshly_written_forming_candle_is_live():
    last = {"t": int(at(10, 0)), "upd": at(10, 0, 30)}
    assert bmb.live_state(last, 1, now=at(10, 0, 35)) == "live"
    assert bmb.live_state(last, 1, now=at(10, 0, 30) + bmb.STALE_AFTER_S + 1) == "stale"      # the feed stopped
    assert bmb.live_state(last, 1, now=at(10, 5)) == "closed"                                 # long over
    assert bmb.live_state(last, 1, now=at(17, 0)) == "closed"                                 # market closed
    assert bmb.live_state(None, 1, now=at(10, 0)) == "closed"


def test_served_bars_use_unix_second_time_keys_and_are_marked_observed():
    for s in (2, 4):
        bmb.observe({"uct": {"pct_above_50sma": 50 + s}}, DAY, now=at(10, 0, s))
    got = bmb.bars("uct", "pct_above_50sma", 1, now=at(10, 0, 5))
    assert got["live"] == "live" and got["provisional"] is False
    b = got["bars"][-1]
    assert isinstance(b["t"], int) and b["t"] == int(at(10, 0)) and b["ohlc"] == 1 and b["v"] == 0
    assert bmb.bars("us", "pct_above_50sma", 1, now=at(10, 0, 5))["provisional"] is True


# ── /api/bars for a breadth symbol ──────────────────────────────────────────────────────────────────────────

def test_a_breadth_symbol_serves_intraday_candles_with_a_live_cadence(monkeypatch):
    from api.services import breadth_symbols as bs
    from api.services import breadth_tip
    monkeypatch.setattr(bmb, "_now", lambda: at(10, 2, 3))
    for (m, s, v) in ((0, 2, 5), (1, 2, 9), (2, 2, 12)):
        bmb.observe({"uct": {"adv_decline": v}}, DAY, now=at(10, m, s))
    res = bs.build_breadth_bars("UCTAD", "5", 50)                 # the conventional ticker resolves to UCTNA
    assert res["tf"] == "5" and res["live"] == "live" and res["live_poll_ms"] == breadth_tip.TICK_S * 1000
    assert len(res["bars"]) == 1 and res["bars"][0]["o"] == 5 and res["bars"][0]["c"] == 12
    delta = bs.build_breadth_bars("UCTNA", "1", 50, since=int(at(10, 2)) - 1)
    assert delta["delta"] is True and [b["t"] for b in delta["bars"]] == [int(at(10, 2))]
    monkeypatch.setattr(bmb, "_now", lambda: at(17, 0))
    closed = bs.build_breadth_bars("UCTNA", "1", 50)
    assert closed["live"] == "closed" and "live_poll_ms" not in closed


def test_the_cumulative_line_has_no_minute_record_and_an_unknown_tf_is_daily():
    from api.services import breadth_symbols as bs
    assert bs.build_breadth_bars("UCTADL", "1", 50)["bars"] == []
    assert bs.build_breadth_bars("UCTNA", "1m", 5)["tf"] == "D"      # "1m" is refused upstream; never a minute here


# ── today's daily candle + the resetting count's history ────────────────────────────────────────────────────

def test_todays_daily_candle_is_the_intraday_record(monkeypatch):
    from api.services import breadth_symbols as bs
    monkeypatch.setattr(bs, "_et_today", lambda: DAY)
    monkeypatch.setattr(bs, "_live_map", lambda: {"adv_decline": 999})          # never consulted when recorded
    for (h, m, v) in ((9, 30, 4), (11, 0, 300), (13, 0, -120), (15, 0, 75)):
        bmb.observe({"uct": {"adv_decline": v}}, DAY, now=at(h, m, 3))
    daily = [{"t": "2026-12-02", "o": 10, "h": 50, "l": -10, "c": 40, "v": 0, "ohlc": 1}]
    bar = bs._append_today_candle(daily, "adv_decline")[-1]
    assert (bar["t"], bar["o"], bar["h"], bar["l"], bar["c"], bar.get("ohlc")) == (DAY, 4, 300, -120, 75, 1)
    cum = bs._append_today_candle([{"t": "2026-12-02", "o": 0, "h": 0, "l": 0, "c": 1000, "v": 0}],
                                  "adv_decline_cum")[-1]
    assert (cum["o"], cum["h"], cum["l"], cum["c"]) == (1004, 1300, 880, 1075)   # the served level + today's count


def test_a_resetting_count_without_an_observed_open_is_its_close_alone():
    from api.services import breadth_symbols as bs
    out = bs._close_only_bodies([{"t": "a", "o": 500, "h": 600, "l": 400, "c": 600},
                                 {"t": "b", "o": 3, "h": 90, "l": -40, "c": 20, "ohlc": 1}])
    assert out[0] == {"t": "a", "o": 600, "h": 600, "l": 600, "c": 600}
    assert out[1]["o"] == 3 and out[1]["h"] == 90


def test_the_permanent_daily_row_takes_the_minute_extremes(tmp_path, monkeypatch):
    from api.services import breadth_daily_ohlc as bdo
    monkeypatch.setenv("BREADTH_OHLC_DB", str(tmp_path / "ohlc.db"))
    monkeypatch.setattr(bdo, "_INIT_DONE", False)
    bdo.update_intraday(DAY, {"adv_decline": 50}, extremes={"adv_decline": (2, 220, -90)})
    bdo.update_intraday(DAY, {"adv_decline": 60}, extremes={"adv_decline": (2, 260, -95)})
    assert bdo.live_row(DAY, "adv_decline") == {"o": 2, "h": 260, "l": -95, "c": 60}
    bdo.update_intraday(DAY, {"pct_above_50sma": 55.0})                      # no extremes: as before
    assert bdo.live_row(DAY, "pct_above_50sma") == {"o": 55.0, "h": 55.0, "l": 55.0, "c": 55.0}


# ── names ───────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_conventional_ad_tickers():
    from api.services import breadth_symbols as bs
    for typed, canon, metric in (("UCTAD", "UCTNA", "adv_decline"), ("$UCTAD", "UCTNA", "adv_decline"),
                                 ("UCT:NA", "UCTNA", "adv_decline"), ("UCTADL", "UCTADL", "adv_decline_cum"),
                                 ("UCT:AD", "UCTADL", "adv_decline_cum"), ("USAD", "US:NA", "adv_decline"),
                                 ("NYAD", "NYSE:NA", "adv_decline"), ("NSAD", "NASDAQ:NA", "adv_decline")):
        row = bs.resolve(typed, published_only=False)
        assert row and row["symbol"] == canon and row["metric"] == metric, typed
    assert bs.display_symbol("UCTNA") == "UCTAD" and bs.display_symbol("UCTADL") == "UCTADL"
    assert bs.display_symbol("NYSE:NA") == "NYAD" and bs.display_symbol("US:NA") == "USAD"
    assert bs.display_symbol("UCTA50") == "UCT :A50"                         # every other UCT ticker as before
    hits = bs.search("UCTAD")
    assert hits[0]["ticker"] == "UCTNA" and hits[0]["display_ticker"] == "UCTAD"
    assert "UCTAD" not in bs.SYMBOLS and bs.ad_aliases().get("UCTAD") == "UCTNA"


def test_the_cumulative_lines_read_adl_and_old_aliases_still_resolve():
    from api.services.market_indicators import registry as r
    assert r.resolve("NYADL", include_dormant=True).id == "NYSE:AD"
    assert r.resolve("NSADL", include_dormant=True).id == "NASDAQ:AD"
    assert r.resolve("NAAD", include_dormant=True).id == "NASDAQ:AD"
    assert r.resolve("USADL").id == "US:AD" and r.get("US:AD").display_symbol == "USADL"
    assert r.resolve("NYAD", include_dormant=True) is None                      # NYAD is the resetting count now


# ── the tick ────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_tick_records_each_universe_on_its_own_gate(monkeypatch):
    from api.services import breadth_live as live
    from api.services import breadth_tip as tip
    monkeypatch.setenv("BREADTH_TIP_DB", str(bmb._db_path()) + ".tip")
    monkeypatch.setattr(tip, "in_session", lambda: True)
    monkeypatch.setattr(tip, "_recent", lambda: [])
    monkeypatch.setattr(tip, "_first_point", lambda d: None)
    monkeypatch.setattr(tip, "_custom_values", lambda *a: {})
    now = at(10, 15, 4)
    pay = {"ok": True, "session_live": True, "anchored": False, "degraded": False, "session_date": DAY,
           "metrics": {"adv_decline": 7}}
    monkeypatch.setattr(live, "refresh_from_shared_snapshot", lambda n=None: pay)
    monkeypatch.setattr(tip, "_universe_rows", lambda p: {"us": {"adv_decline": 30}})
    got = tip.tick(now=now)                                           # UCT un-anchored: no UCT row ...
    # (owner 2026-12-05) ... but the universes still tick: the tip carries US alone
    assert got["row"] == {} and got["universes"] == {"us": {"adv_decline": 30}}
    assert bmb.minute_series("us", "adv_decline")[0][2] == [30, 30, 30, 30]        # ... US still records
    assert bmb.minute_series("uct", "adv_decline") == []
    assert set(tip.LAST_TIMINGS) >= {"uct", "universes", "minute", "total"}


def test_universe_tip_rows_need_todays_anchor_context(monkeypatch):
    from api.services import breadth_live_universes as blu
    monkeypatch.setattr(blu, "serving", lambda: True)
    monkeypatch.setitem(blu._state, "value", None)
    monkeypatch.setitem(blu._state, "tip_ctx", None)
    assert blu.tip_rows({"AAA": 1.0}, {"AAA": 10}, {}) == {}           # no state, no context: nothing, no build


# ── the real /api/bars door ─────────────────────────────────────────────────────────────────────────────────

def test_the_bars_door_serves_intraday_breadth_with_its_contract(monkeypatch):
    """Through `api/routers/bars.py` (contract stage, cache headers, `since`, `session`): the chart's own request."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import bars as bars_router
    from tests.authclients import sign_in_bars_caller
    sign_in_bars_caller(monkeypatch)
    monkeypatch.setattr(bmb, "_now", lambda: at(10, 2, 3))
    for (m, v) in ((0, 5), (1, 9), (2, 12)):
        bmb.observe({"uct": {"adv_decline": v}}, DAY, now=at(10, m, 2))
    app = FastAPI()
    app.include_router(bars_router.router)
    c = TestClient(app)
    r = c.get("/api/bars/UCTNA", params={"tf": "1", "bars": 50, "session": "rth"})
    assert r.status_code == 200 and "no-store" in r.headers.get("cache-control", "")
    body = r.json()
    assert [b["t"] for b in body["bars"]] == [int(at(10, m)) for m in (0, 1, 2)]
    assert body["live"] == "live" and body["live_poll_ms"] > 0
    assert str(body.get("cache_key", "")).startswith("b1:UCTNA:1")
    d = c.get("/api/bars/UCTNA", params={"tf": "1", "bars": 50, "since": int(at(10, 2)) - 1}).json()
    assert d["delta"] is True and len(d["bars"]) == 1
    assert c.get("/api/bars/UCTNA", params={"tf": "1m"}).status_code == 400        # never guessed


def test_the_bars_door_serves_60m_on_the_grid_its_session_names(monkeypatch):
    """The bar contract's 60m grids: `session=eth` reads CLOCK hours (built by the route from this series' 15m answer,
    `_serve_eth_hourly`), every other read the 9:30 session grid. The chart keys them apart ('60e' vs '60') and drops an
    answer whose `session` is not its own, so a breadth 60m answer must say which grid it is on and be on it."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import bars as bars_router
    from tests.authclients import sign_in_bars_caller
    sign_in_bars_caller(monkeypatch)
    monkeypatch.setattr(bmb, "_now", lambda: at(11, 5, 3))
    for k in range(96):                                         # 9:30 .. 11:05
        mm = 9 * 60 + 30 + k
        bmb.observe({"uct": {"adv_decline": k}}, DAY, now=at(mm // 60, mm % 60, 2))
    app = FastAPI()
    app.include_router(bars_router.router)
    c = TestClient(app)
    eth = c.get("/api/bars/UCTNA", params={"tf": "60", "bars": 50, "session": "eth"}).json()
    assert eth["session"] == "eth" and eth["grid"] == "eth-clock"
    assert eth["live"] == "live" and eth["live_poll_ms"] > 0                       # EXT 1h ticks too
    assert [b["t"] for b in eth["bars"]] == [int(at(h, 0)) for h in (9, 10, 11)]      # 9:00 holds 9:30-9:59
    assert eth["bars"][0]["o"] == 0 and eth["bars"][0]["c"] == 29 and eth["bars"][-1]["c"] == 95
    rth = c.get("/api/bars/UCTNA", params={"tf": "60", "bars": 50, "session": "rth"}).json()
    assert rth["grid"] == "rth-tv" and [b["t"] for b in rth["bars"]] == [int(at(9, 30)), int(at(10, 30))]
    assert rth["live"] == "live" and rth["live_poll_ms"] > 0


# ── the in-memory series (2026-12-08): an ask reads only the tail, and never serves anything the store does not hold ──

def _fresh(universe, metric, since=0):
    """What a cold read of the store answers: the invariant the cached series must equal on every ask."""
    return bmb._parse(bmb._rows(universe, since), metric)


def test_a_cached_series_always_equals_a_cold_read_of_the_store():
    for k in range(30):
        bmb.observe({"nyse": {"adv_decline": k, "other": -k}}, DAY, now=at(10, 0) + k * 20)
        got = bmb.minute_series("nyse", "adv_decline")
        assert got == _fresh("nyse", "adv_decline")
    assert bmb._series_stats["hits"] > 0


def test_a_warm_ask_decodes_only_the_tail(monkeypatch):
    for k in range(60):
        bmb.observe({"nyse": {"adv_decline": k}}, DAY, now=at(10, 0) + k * 60)
    bmb.minute_series("nyse", "adv_decline")                            # the one whole read
    seen = []
    real = bmb._parse_extracted
    monkeypatch.setattr(bmb, "_parse_extracted", lambda rows: seen.append(len(rows)) or real(rows))
    bmb.observe({"nyse": {"adv_decline": 999}}, DAY, now=at(11, 0, 5))
    got = bmb.minute_series("nyse", "adv_decline")
    assert seen and max(seen) <= bmb.TAIL_REREAD_S // 60 + 2           # a few rows, never the 60 stored
    assert got == _fresh("nyse", "adv_decline")


def test_the_forming_minute_written_by_another_process_is_seen_on_the_next_ask():
    bmb.observe({"uct": {"adv_decline": 5}}, DAY, now=at(10, 0, 2))
    bmb.minute_series("uct", "adv_decline")
    with bmb._conn() as c:                                              # another worker's tick: no in-memory hook
        c.execute("UPDATE breadth_minute_bar SET bars = ?, updated_at = ? WHERE universe = 'uct' AND minute = ?",
                  ('{"adv_decline":[5,9,5,9]}', at(10, 0, 30), int(at(10, 0))))
        c.commit()
    assert bmb.minute_series("uct", "adv_decline")[-1][2] == [5, 9, 5, 9]


def test_a_row_that_appears_or_vanishes_below_the_tail_reloads_the_series():
    for k in range(20):
        bmb.observe({"us": {"adv_decline": k}}, DAY, now=at(10, 0) + k * 60)
    bmb.minute_series("us", "adv_decline")
    with bmb._conn() as c:                                              # a backfill of an early minute
        c.execute("INSERT INTO breadth_minute_bar (universe, minute, session_date, bars, updated_at) "
                  "VALUES ('us', ?, ?, '{\"adv_decline\":[1,2,0,1]}', ?)", (int(at(9, 30)), DAY, at(9, 31)))
        c.commit()
    assert bmb.minute_series("us", "adv_decline") == _fresh("us", "adv_decline")
    with bmb._conn() as c:                                              # the retention sweep
        c.execute("DELETE FROM breadth_minute_bar WHERE universe = 'us' AND minute < ?", (int(at(10, 5)),))
        c.commit()
    got = bmb.minute_series("us", "adv_decline")
    assert got == _fresh("us", "adv_decline") and got[0][0] == int(at(10, 5))


def test_asks_with_different_windows_share_one_series_and_answer_their_own_window():
    for k in range(30):
        bmb.observe({"nasdaq": {"adv_decline": k}}, DAY, now=at(10, 0) + k * 60)
    late = int(at(10, 20))
    assert bmb.minute_series("nasdaq", "adv_decline", since_minute=late) == _fresh("nasdaq", "adv_decline", late)
    loads = bmb._series_stats["loads"]
    assert bmb.minute_series("nasdaq", "adv_decline") == _fresh("nasdaq", "adv_decline")      # wider: older part only
    assert bmb.minute_series("nasdaq", "adv_decline", since_minute=late) == _fresh("nasdaq", "adv_decline", late)
    assert bmb._series_stats["loads"] == loads                                                # narrower: served


# ── 12-09: a cold series is read with the metric taken out inside SQLite; the A/D series are kept resident ──

def test_a_wider_window_reads_only_the_older_minutes_it_lacks(monkeypatch):
    for k in range(40):
        bmb.observe({"nyse": {"adv_decline": k}}, DAY, now=at(10, 0) + k * 60)
    late = int(at(10, 30))
    bmb.minute_series("nyse", "adv_decline", since_minute=late)
    asked = []
    real = bmb._metric_rows
    monkeypatch.setattr(bmb, "_metric_rows", lambda u, m, lo, hi=None: asked.append((lo, hi)) or real(u, m, lo, hi))
    got = bmb.minute_series("nyse", "adv_decline")
    assert got == _fresh("nyse", "adv_decline")
    assert (0, late) in asked                                  # the older span, bounded by what was already held
    assert all(lo >= late - bmb.TAIL_REREAD_S for lo, hi in asked if hi is None)    # and the tail: never a whole read


def test_the_sql_extraction_answers_what_the_python_decode_answers_metric_present_or_not():
    for k in range(12):
        row = {"adv_decline": k * 3 - 10}
        if k % 3 == 0:
            row["only_sometimes"] = k
        bmb.observe({"us": row}, DAY, now=at(10, 0) + k * 60)
    for m in ("adv_decline", "only_sometimes", "never_stored", 'we"ird'):
        bmb.reset()
        assert bmb.minute_series("us", m) == _fresh("us", m)


def test_a_malformed_row_falls_back_to_the_python_decode_and_is_skipped():
    for k in range(5):
        bmb.observe({"uct": {"adv_decline": k}}, DAY, now=at(10, 0) + k * 60)
    with bmb._conn() as c:
        c.execute("INSERT INTO breadth_minute_bar (universe, minute, session_date, bars, updated_at) "
                  "VALUES ('uct', ?, ?, 'not json', ?)", (int(at(9, 45)), DAY, at(9, 46)))
        c.commit()
    assert bmb._metric_rows("uct", "adv_decline", 0) is None              # json_extract refuses the whole read
    got = bmb.minute_series("uct", "adv_decline")
    assert got == _fresh("uct", "adv_decline") and len(got) == 5


def test_the_warm_keeps_every_ad_series_resident_so_each_timeframe_first_ask_is_a_hit():
    for k in range(30):
        bmb.observe({u: {"adv_decline": k} for u in bmb.UNIVERSES}, DAY, now=at(10, 0) + k * 60)
    now = at(10, 30)
    assert bmb.warm_series(now=now)["warmed"] == len(bmb.UNIVERSES)
    assert {(u, m) for (_db, u, m) in bmb._series} >= set(bmb.WARM_SERIES)
    loads = bmb._series_stats["loads"]
    for tf in bmb.TF_MINUTES.values():
        for u in bmb.UNIVERSES:
            assert bmb.bars(u, "adv_decline", tf, now=now)["bars"]
    assert bmb._series_stats["loads"] == loads                            # no timeframe paid a cold read
