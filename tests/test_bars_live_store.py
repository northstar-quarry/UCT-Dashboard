"""Universe live bars on the serving tier (2026-10-14): a covered series is fresh by
construction and served from SQLite at once; uncovered behaves exactly as before."""
import sqlite3
import time

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_sqlite


@pytest.fixture
def live(monkeypatch, tmp_path):
    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    monkeypatch.setattr(bars_sqlite, "put_bars_many", lambda tf, by: sum(len(v) for v in by.values()))
    db = sqlite3.connect(str(tmp_path / "bars.db"), check_same_thread=False)
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: db)
    bls._reset_for_tests()
    yield bls
    bls._reset_for_tests()


def _push(epoch=1_000_000_000_000, ffb=1_000_000_200_000, rows=()):
    return bls.ingest({"epoch_ms": epoch, "first_full_bucket_ms": ffb,
                       "watermark_ms": ffb, "rows": list(rows)})


def test_nothing_is_covered_with_the_flag_off(monkeypatch):
    monkeypatch.delenv("BARS_LIVE_COVERAGE_ENABLED", raising=False)
    bls._reset_for_tests()
    bls._covered5.add("AAA")
    _push()
    assert bls.covered("AAA", "5") is False
    assert bars_fetch._needs_fresh(1, "5", "AAA") is True


def test_5m_is_covered_only_after_backfill_and_while_the_stream_is_alive(live, monkeypatch):
    _push()
    assert live.covered("AAA", "5") is False          # not backfilled yet
    live._covered5.add("AAA")
    assert live.covered("AAA", "5") is True
    # Fresh by the STREAM's proof: its newest delivered minute vouches for the tail
    # (#1051 F1 — covered alone is not proof). A 1970 tail is proven by nothing.
    now = int(time.time())
    live._state["watermark_ms"] = (now // 60) * 60_000
    assert bars_fetch._needs_fresh((now // 300) * 300 - 300, "5", "AAA") is False
    monkeypatch.setattr(live, "STREAM_ALIVE_S", -1)   # the feed went quiet
    assert live.covered("AAA", "5") is False


def test_a_new_socket_voids_every_ticker_coverage(live):
    _push(epoch=1)
    live._covered5.add("AAA")
    _push(epoch=2)
    assert live.covered("AAA", "5") is False


def test_the_stream_never_writes_a_bucket_it_did_not_see_from_its_first_minute(live):
    ffb = 1_000_000_200_000
    out = _push(ffb=ffb, rows=[["AAA", ffb // 1000 - 300, 1, 1, 1, 1, 10],
                               ["AAA", ffb // 1000, 1, 2, 1, 2, 20]])
    assert out["accepted"] == 1


def test_every_live_row_is_stored_at_the_stores_price_grain(monkeypatch, tmp_path):
    """The sweep of 2026-12-10: the feed's 28.836561 was stored as received where every provider row (and the device's
    copy) holds 28.8366, so the chart redrew the candle after its first paint."""
    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    bars_sqlite.init_db()
    bls._reset_for_tests()
    raw = (28.840049, 28.870001, 28.819999, 28.836561)
    want = tuple(bars_fetch._px(x) for x in raw)
    assert want == (28.84, 28.87, 28.82, 28.8366) != raw
    t5 = 1_000_000_200
    for tf, ts in (("5", t5), ("1", t5), ("D", 20261209)):
        assert bls._write_rows(tf, [("AAA", ts, *raw, 100)]) == 1
        assert tuple(bars_sqlite.get_bars("AAA", tf, 5)[-1][1:5]) == want, tf
    out = bls.ingest({"epoch_ms": 1, "first_full_bucket_ms": t5 * 1000, "watermark_ms": t5 * 1000,
                      "rows": [["BBB", t5, *raw, 100]]})
    assert out["accepted"] == 1 and tuple(bars_sqlite.get_bars("BBB", "5", 5)[-1][1:5]) == want
    bls._reset_for_tests()
    bars_sqlite._drop_local_conn()


def test_the_snapshots_day_rows_are_at_the_stores_price_grain():
    day = {"o": 28.840049, "h": 28.870001, "l": 28.819999, "c": 28.836561, "v": 5}
    assert bls.daily_rows_from_snapshot([{"ticker": "AAA", "day": day}], 20261209) == [
        ("AAA", 20261209, 28.84, 28.87, 28.82, 28.8366, 5)]


def test_daily_rows_come_from_the_snapshot_day_bar_and_skip_unprinted_tickers():
    rows = bls.daily_rows_from_snapshot([
        {"ticker": "BRK.B", "day": {"o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 100}},
        {"ticker": "PRE", "day": {"o": 0, "h": 0, "l": 0, "c": 0, "v": 0}},
    ], 20261014)
    assert rows == [("BRK-B", 20261014, 1.0, 2.0, 0.5, 1.5, 100)]


def test_daily_is_covered_while_the_poll_is_alive(live, monkeypatch):
    monkeypatch.setattr(live, "_daily_contiguous", lambda s: True)
    live._daily_seen.add("AAA")
    assert live.covered("AAA", "D") is False
    live._state["daily_last_ok_mono"] = live._now_mono()
    assert live.covered("AAA", "D") is True
    assert bars_fetch._needs_fresh(20261014, "D", "AAA") is False


def test_a_deep_request_never_rides_the_thin_history_shortcut(live):
    live._history5_complete.add("AAA")
    assert live.history_complete("AAA", "5") is True
    assert 5000 > live.LIVE_HISTORY_MAX_BARS


def test_daily_is_not_covered_when_yesterday_is_missing(live, monkeypatch):
    live._daily_seen.add("AAA")
    live._state["daily_last_ok_mono"] = live._now_mono()

    class _C:
        def execute(self, *a):
            class _R:
                def fetchone(self_):
                    return (20261001,)   # last stored daily bar is two weeks old
            return _R()
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: _C())
    assert live.covered("AAA", "D") is False


def test_prev_session_skips_weekends_and_holidays():
    from datetime import datetime
    assert bls._prev_session_ymd(datetime(2026, 10, 12, 12, tzinfo=bls._ET)) == 20261009  # Mon -> Fri
    assert bls._prev_session_ymd(datetime(2026, 11, 27, 12, tzinfo=bls._ET)) == 20261125  # day after Thanksgiving


def test_end_to_end_a_pushed_bucket_lands_and_a_covered_read_is_served_from_sqlite(monkeypatch, tmp_path):
    """Real SQLite: the web push lands in the store, and a covered tf=5 read is
    answered from SQLite without touching any provider."""
    import time as _t
    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    # wall-clock rows can lie outside any session; the serve-time session clamp has its own rails
    monkeypatch.setattr(bars_fetch, "_clamp_exempt", lambda _t: True)
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    bars_sqlite.init_db()
    bls._reset_for_tests()
    now_b = int(_t.time()) // 300 * 300
    hist = [{"t": now_b - 300 * i, "o": 10, "h": 11, "l": 9, "c": 10, "v": 100} for i in range(1, 400)]
    bars_sqlite.put_bars("AAA", "5", hist)

    def _no_provider(*a, **k):
        raise AssertionError("a covered read must not reach a provider")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", _no_provider)
    monkeypatch.setattr(bars_fetch, "_delta_intraday", _no_provider)

    ffb = (now_b - 600) * 1000
    out = bls.ingest({"epoch_ms": ffb - 1, "first_full_bucket_ms": ffb, "watermark_ms": now_b * 1000,
                      "rows": [["AAA", now_b, 10, 12, 9, 11.5, 777]]})
    assert out["accepted"] == 1
    bls._covered5.add("AAA")
    bars_fetch.cache.delete_prefix("bars_AAA_5_")
    resp = bars_fetch._get_bars_inner("AAA", "5", 240)
    assert bars_fetch.get_serve_layer() == "sqlite"
    import json as _j
    body = _j.loads(resp.body)
    assert body["bars"][-1]["v"] == 777 and body["bars"][-1]["h"] == 12
    bars_sqlite._drop_local_conn()
    bls._reset_for_tests()


def test_the_daily_child_report_updates_the_parent_state(live):
    live.apply_daily_report(("ok", 3, ["AAA", "BBB"]))
    assert live.daily_alive() and {"AAA", "BBB"} <= live._daily_seen
    assert live._state["daily_rows_written"] == 3
    live.apply_daily_report(("err", 0, "boom"))   # an error never marks the poll alive anew
    assert live._state["daily_polls"] == 1


def test_the_daily_poll_writes_only_moved_bars_and_reports_every_ticker(live, monkeypatch):
    from api.services import massive, massive_adapter
    # the session gate is a clock check: pin it open, or this test is a function of the hour it runs
    monkeypatch.setattr(massive, "_regular_session_has_opened_today", lambda: True)

    class _R:
        value = {"tickers": [{"ticker": "AAA", "day": {"o": 1, "h": 2, "l": 1, "c": 2, "v": 9}},
                             {"ticker": "PRE", "day": {}}]}
    monkeypatch.setattr(massive_adapter, "get", lambda *a, **k: _R())
    last = {}
    n1, seen = live._daily_poll_once(last)
    n2, _ = live._daily_poll_once(last)
    assert (n1, n2) == (1, 0) and seen == {"AAA", "PRE"}


def _freeze_et(monkeypatch, iso_datetime):
    """Freeze ET 'now' for the session gate (it imports `datetime` inside its body)."""
    import datetime as _dt_mod
    real = _dt_mod.datetime

    class _Frozen(real):
        @classmethod
        def now(cls, tz=None):
            return real.fromisoformat(iso_datetime).replace(tzinfo=tz)
    monkeypatch.setattr(_dt_mod, "datetime", _Frozen)


def test_no_daily_row_before_the_regular_session_opens_the_2026_09_11_shape(live, monkeypatch):
    """07:00 ET on a trading day, and the snapshot's `day` still holds YESTERDAY's settled bar
    (2026-09-11, seen pre-market): it must not be written as today's row. From the open on, the
    same poll writes today's bar again; every ticker is reported either way."""
    from api.services import massive, massive_adapter
    yesterday_final = {"o": 101.0, "h": 104.5, "l": 100.25, "c": 103.75, "v": 41_250_000}
    snap = {"tickers": [{"ticker": "AAA", "day": dict(yesterday_final),
                         "prevDay": {"o": 99.0, "h": 101.5, "l": 98.0, "c": 100.5, "v": 38_000_000}}]}

    class _R:
        value = snap
    monkeypatch.setattr(massive_adapter, "get", lambda *a, **k: _R())
    monkeypatch.setattr(massive, "_today_et_is_a_trading_day", lambda: True)
    written = []
    monkeypatch.setattr(bars_sqlite, "put_bars_many",
                        lambda tf, by: written.append((tf, by)) or sum(len(v) for v in by.values()))
    for when in ("2026-09-11T00:30:00", "2026-09-11T04:00:00", "2026-09-11T07:00:00", "2026-09-11T09:29:00"):
        _freeze_et(monkeypatch, when)
        n, seen = live._daily_poll_once({})
        assert (n, seen, written) == (0, {"AAA"}, []), when
    snap["tickers"][0]["day"] = {"o": 104.0, "h": 104.9, "l": 103.6, "c": 104.2, "v": 1_200_000}
    for when in ("2026-09-11T09:30:00", "2026-09-11T16:30:00"):
        _freeze_et(monkeypatch, when)
        n, _ = live._daily_poll_once({})
        assert n == 1, when
    assert [tf for tf, _ in written] == ["D", "D"]


def test_the_daily_poll_asks_the_one_session_gate_not_a_copy():
    import inspect
    src = inspect.getsource(bls._daily_poll_once)
    assert "massive._regular_session_has_opened_today()" in src
    assert "930" not in src and "9 * 60 + 30" not in src      # no second, hand-typed clock rule


# ── reconnect continuity (2026-10-14 evening) ────────────────────────────────

B = 1_791_990_000          # a 5m boundary (unix s)


def _epoch(epoch, ffb_s, seq=1, rows=(), minutes=(), wm_ms=None):
    return bls.ingest({"epoch_ms": epoch, "seq": seq, "first_full_bucket_ms": ffb_s * 1000,
                       "watermark_ms": wm_ms, "rows": list(rows), "minutes": list(minutes)})


def test_a_new_epoch_that_missed_its_start_asks_for_a_resync_and_covers_nothing(live):
    out = _epoch(5, B + 300, seq=7)
    assert out.get("resync") is True and out["accepted"] == 0
    assert live._state["epoch_ms"] is None
    assert live.stream_alive() is False


def test_a_reconnect_remembers_where_each_covered_ticker_stopped(live):
    _epoch(1, B, wm_ms=(B + 900 + 120) * 1000)       # old feed reached minute B+1020
    live._covered5.update({"AAA", "BBB"})
    _epoch(2, B + 1500)
    assert live._covered5 == set()
    assert live._gap_from == {"AAA": B + 900, "BBB": B + 900}


def test_back_to_back_reconnects_keep_the_EARLIEST_stop(live):
    _epoch(1, B, wm_ms=(B + 600) * 1000)
    live._covered5.add("AAA")
    _epoch(2, B + 1200, wm_ms=(B + 1500) * 1000)    # AAA not repaired before the next drop
    _epoch(3, B + 1800)
    assert live._gap_from["AAA"] == B + 600


FULL = (B + 1600 - 14 * 86400) // 300 * 300         # where a full repair at B + 1600 begins


@pytest.mark.parametrize("stored, start, now", [
    ([B - 3000, B - 1800], B - 1800, B + 1600),      # from the newest candle stored before the boundary candle
    # those of the last 20 minutes may be made of one minute that was asked for again (RECENT1_S and a candle): from before them
    ([B - 2100, B - 1500, B - 600], B - 2100, B + 1600),
    ([B - 600], B - 600, B + 1600),                  # ... unless there is no other
    ([], FULL, B + 1600),                            # nothing stored before it: as a full repair
    ([B - 20 * 86400], FULL, B + 1600),              # never further back than that
    ([B - 2100], B - 300, B + 30 * 86400),           # ... and never later than where that epoch's repair had ended
])
def test_a_second_socket_before_any_minute_is_known_repairs_the_gap_only(live, monkeypatch, stored, start, now):
    """A night, a weekend, a holiday: the socket changes and no live minute is known yet. The last epoch's repair covered its
    tickers up to that epoch's boundary candle, so the next one begins at a candle the store has before that one, and does not
    ask for fourteen days of every ticker."""
    monkeypatch.setattr(bls.time, "time", lambda: float(now))
    monkeypatch.setattr(bls, "_newest_stored5", lambda s, before: max((t for t in stored if s == "AAA" and t < before), default=None))
    _epoch(1, B)                                     # (no watermark: nothing has traded)
    live._covered5.add("AAA")
    live._gap_from["CCC"] = B - 3000                 # not repaired yet: its own stop stays
    _epoch(2, B + 1500)
    assert live._gap_from == {"AAA": B - 300, "CCC": B - 3000} and live._gap_unseen == {"AAA"}
    calls = _fake_fetch(monkeypatch)
    _capture_writes(monkeypatch)
    assert live._backfill_one("AAA", 2, B + 1500) is True
    assert [c[1] for c in calls] == [5, 1] and calls[0][2:] == (str(start * 1000), str((B + 1200) * 1000 - 1))
    assert (live._state["backfill_gap_repairs"], live._state["backfill_full"]) == (1, 0)
    assert live._gap_from == {"CCC": B - 3000} and live._gap_unseen == set()


def test_once_a_minute_is_known_it_alone_says_where_the_gap_begins(live, monkeypatch):
    monkeypatch.setattr(bls, "_newest_stored5", lambda s, before: pytest.fail("the newest live minute stands behind this start"))
    _epoch(1, B, wm_ms=(B + 900 + 120) * 1000)
    live._covered5.add("AAA")
    _epoch(2, B + 1500)
    calls = _fake_fetch(monkeypatch)
    _capture_writes(monkeypatch)
    assert live._backfill_one("AAA", 2, B + 1500) is True
    assert calls[0][1:] == (5, str((B + 900) * 1000), str((B + 1200) * 1000 - 1))


def test_an_epoch_that_named_no_first_bucket_leaves_no_gap_to_go_by(live, monkeypatch):
    live.ingest({"epoch_ms": 1, "seq": 1, "first_full_bucket_ms": None, "watermark_ms": None, "rows": [], "minutes": []})
    live._covered5.add("AAA")
    _epoch(2, B + 1500)
    assert live._gap_from == {}
    calls = _fake_fetch(monkeypatch)
    _capture_writes(monkeypatch)
    assert live._backfill_one("AAA", 2, B + 1500) is True
    assert "-" in calls[0][2] and live._state["backfill_full"] == 1      # in full, as before


def _fake_fetch(monkeypatch, five=(), one=(), fail=False):
    calls = []

    def _f(sym, mult, frm, to):
        calls.append((sym, mult, str(frm), str(to)))
        if fail:
            raise RuntimeError("provider down")
        return list(five if mult == 5 else one)
    monkeypatch.setattr(bls, "_fetch", _f)
    return calls


def _capture_writes(monkeypatch):
    written = []
    monkeypatch.setattr(bars_sqlite, "put_bars_many",
                        lambda tf, by: written.extend((s, b["t"], b) for s, bs in by.items() for b in bs) or
                        sum(len(v) for v in by.values()))
    monkeypatch.setattr(bars_sqlite, "put_bars",
                        lambda s, tf, bars: written.extend((s, b["t"], b) for b in bars))
    return written


def test_a_gap_repair_is_one_small_refetch_and_a_minute_merge(live, monkeypatch):
    ffb = B + 1500
    b0 = ffb - 300
    _epoch(1, B, wm_ms=(B + 600 + 60) * 1000)
    live._covered5.add("AAA")
    _epoch(2, ffb, minutes=[["AAA", b0 + 180, 10, 13, 9, 12, 70]])   # the stream's minutes
    calls = _fake_fetch(monkeypatch,
                        five=[{"t": B + 600, "o": 1, "h": 2, "l": 1, "c": 2, "v": 5},
                              {"t": B + 900, "o": 2, "h": 3, "l": 2, "c": 3, "v": 6},
                              {"t": b0, "o": 9, "h": 9, "l": 9, "c": 9, "v": 999}],   # partial: must NOT land
                        one=[{"t": b0, "o": 10, "h": 11, "l": 10, "c": 11, "v": 30},
                             {"t": b0 + 60, "o": 11, "h": 12, "l": 10, "c": 11, "v": 20},
                             {"t": b0 + 180, "o": 99, "h": 99, "l": 99, "c": 99, "v": 1}])  # stream wins
    written = _capture_writes(monkeypatch)
    assert live._backfill_one("AAA", 2, ffb) is True
    assert [c[1] for c in calls] == [5, 1]
    assert calls[0][2] == str((B + 600) * 1000) and calls[0][3] == str(b0 * 1000 - 1)
    ts = [w[1] for w in written]
    assert ts.count(b0) == 1 and B + 600 in ts and B + 900 in ts
    row = [w[2] for w in written if w[1] == b0][0]
    assert (row["o"], row["h"], row["l"], row["c"], row["v"]) == (10, 13, 9, 12, 120)
    assert "AAA" in live._covered5 and "AAA" not in live._gap_from
    assert live._state["backfill_gap_repairs"] == 1


def test_a_reconnect_inside_the_same_bucket_needs_only_the_minute_call(live, monkeypatch):
    ffb = B + 600
    _epoch(1, B, wm_ms=(B + 300 + 120) * 1000)       # stopped inside bucket B+300 = the new b0
    live._covered5.add("AAA")
    _epoch(2, ffb)
    calls = _fake_fetch(monkeypatch, one=[{"t": B + 300, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}])
    _capture_writes(monkeypatch)
    assert live._backfill_one("AAA", 2, ffb) is True
    assert [c[1] for c in calls] == [1]


def test_a_never_covered_ticker_gets_the_full_history(live, monkeypatch):
    _epoch(1, B + 600)
    calls = _fake_fetch(monkeypatch)
    _capture_writes(monkeypatch)
    assert live._backfill_one("NEW", 1, B + 600) is True
    assert calls[0][1] == 5 and "-" in calls[0][2]                 # a date range, not a timestamp
    assert "NEW" in live._history5_complete and live._state["backfill_full"] == 1


def test_a_provider_error_never_marks_a_ticker_covered(live, monkeypatch):
    _epoch(1, B + 600)
    _fake_fetch(monkeypatch, fail=True)
    _capture_writes(monkeypatch)
    with pytest.raises(RuntimeError):
        live._backfill_one("AAA", 1, B + 600)
    assert "AAA" not in live._covered5


def test_stream_minutes_after_the_repair_keep_the_boundary_bucket_current(live, monkeypatch):
    ffb = B + 600
    b0 = ffb - 300
    _epoch(1, ffb)
    _fake_fetch(monkeypatch, one=[{"t": b0, "o": 5, "h": 6, "l": 4, "c": 5, "v": 10}])
    written = _capture_writes(monkeypatch)
    live._backfill_one("AAA", 1, ffb)
    written.clear()
    _epoch(1, ffb, seq=2, minutes=[["AAA", b0 + 240, 5, 8, 5, 7, 3]])
    row = [w[2] for w in written if w[1] == b0][-1]
    assert (row["o"], row["h"], row["c"], row["v"]) == (5, 8, 7, 13)


def test_a_stream_minute_racing_the_repair_is_not_lost(live, monkeypatch):
    ffb = B + 600
    b0 = ffb - 300
    _epoch(1, ffb)
    written = _capture_writes(monkeypatch)
    real_b0_row = live.b0_row

    def _late_minute(sym, b):   # a push lands between the snapshot and the coverage flip
        row = real_b0_row(sym, b)
        live._b0_stream.setdefault(sym, {})[b0 + 240] = (5, 9, 5, 9, 4)
        live._b0_ver[sym] = live._b0_ver.get(sym, 0) + 1
        monkeypatch.setattr(live, "b0_row", real_b0_row)
        return row
    monkeypatch.setattr(live, "b0_row", _late_minute)
    _fake_fetch(monkeypatch, one=[{"t": b0, "o": 5, "h": 6, "l": 4, "c": 5, "v": 10}])
    live._backfill_one("AAA", 1, ffb)
    row = [w[2] for w in written if w[1] == b0][-1]
    assert (row["h"], row["c"], row["v"]) == (9, 9, 14)


def test_a_read_of_an_uncovered_ticker_jumps_the_repair_queue(live):
    _epoch(1, B + 600)
    live._urgent.clear()
    assert live.covered("ZZZ", "5") is False
    assert live._next_todo(["AAA", "BBB"], [0]) == "ZZZ"
    assert live._next_todo(["AAA", "BBB"], [0]) == "AAA"


# ── coverage survives a restart of this tier (2026-10-15) ─────────────────────

NB = int(time.time()) // 300 * 300 - 3000   # a recent boundary: the checkpoint's age rules use real time


def _restart(live):
    """What a new bars-api process sees: empty memory, the same bars.db."""
    live._ckpt["last_mono"] = None
    assert live.save_checkpoint(force=True) is True
    db = bars_sqlite._conn()
    live._reset_for_tests()
    assert bars_sqlite._conn() is db
    return live.load_checkpoint()


def test_the_same_socket_after_a_restart_is_covered_at_once_with_no_repair(live):
    _epoch(7, NB, wm_ms=(NB + 600 + 60) * 1000)
    live._covered5.update({"AAA", "BBB"})
    live._history5_complete.add("AAA")
    live._gap_from["CCC"] = NB - 900                 # still awaiting its repair
    assert _restart(live) == 3
    assert live._covered5 == set() and live._history5_complete == {"AAA"}
    out = _epoch(7, NB, seq=40)                       # the web pod's next push, same socket
    assert not out.get("resync")
    assert live._covered5 == {"AAA", "BBB"}
    assert live.covered("AAA", "5") is True
    assert live._gap_from == {"CCC": NB - 900}
    assert live._ckpt["adopted"] == 2


def test_a_new_socket_after_a_restart_repairs_only_from_where_the_old_one_stopped(live):
    _epoch(7, NB, wm_ms=(NB + 600 + 60) * 1000)
    live._covered5.add("AAA")
    _restart(live)
    out = _epoch(8, NB + 1200, seq=3)                 # a different socket, mid-epoch
    assert out.get("resync") is True
    assert live._gap_from == {"AAA": NB + 600}
    _epoch(8, NB + 1200)                              # its fresh start
    assert live._gap_from == {"AAA": NB + 600} and live._covered5 == set()


def test_a_checkpoint_older_than_the_backfill_window_is_ignored(live, monkeypatch):
    _epoch(7, NB, wm_ms=(NB + 60) * 1000)
    live._covered5.add("AAA")
    live._ckpt["last_mono"] = None
    live.save_checkpoint(force=True)
    live._reset_for_tests()
    real = time.time
    monkeypatch.setattr(bls.time, "time", lambda: real() + (live.BACKFILL_DAYS + 1) * 86400)
    assert live.load_checkpoint() == 0
    _epoch(7, NB, seq=5)
    assert live._covered5 == set()


def test_a_replaced_database_has_no_checkpoint_and_repairs_in_full(live, monkeypatch, tmp_path):
    _epoch(7, NB, wm_ms=(NB + 60) * 1000)
    live._covered5.add("AAA")
    live.save_checkpoint(force=True)
    live._reset_for_tests()
    fresh = sqlite3.connect(str(tmp_path / "snapshot.db"), check_same_thread=False)
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: fresh)
    assert live.load_checkpoint() == 0
    assert _epoch(7, NB, seq=5).get("resync") is True


def test_saves_are_throttled_but_a_finished_repair_pass_forces_one(live, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(bls, "_now_mono", lambda: clock[0])
    _epoch(7, NB)
    assert live._ckpt["saves"] == 1
    clock[0] += 1
    _epoch(7, NB, seq=2)
    assert live._ckpt["saves"] == 1
    assert live.save_checkpoint(force=True) is True and live._ckpt["saves"] == 2
    clock[0] += live.CKPT_EVERY_S
    _epoch(7, NB, seq=3)
    assert live._ckpt["saves"] == 3


def test_a_late_boundary_minute_never_overwrites_an_adopted_boundary_row(live, monkeypatch):
    ffb = NB + 600
    b0 = ffb - 300
    _epoch(7, ffb, wm_ms=(ffb + 60) * 1000)
    live._covered5.add("AAA")
    _restart(live)
    written = _capture_writes(monkeypatch)
    _epoch(7, ffb, seq=9, minutes=[["AAA", b0 + 240, 5, 8, 5, 7, 3]])
    assert [w for w in written if w[1] == b0] == []


def test_the_first_poll_after_a_restart_writes_only_what_moved(live, monkeypatch, tmp_path):
    """2026-12-01 19:09:32Z: the first daily poll after a bars-api restart rewrote all 11,417 rows in ONE transaction,
    27 s under SQLite's write lock. The store's own rows for today now seed `last` first (outside any write)."""
    import sqlite3
    from datetime import datetime
    from api.services import massive, massive_adapter
    monkeypatch.setattr(massive, "_regular_session_has_opened_today", lambda: True)
    today = int(datetime.now(bls._ET).strftime("%Y%m%d"))
    db = sqlite3.connect(str(tmp_path / "seed.db"), check_same_thread=False)
    db.execute("CREATE TABLE ohlcv (ticker TEXT, tf TEXT, ts INTEGER, o REAL, h REAL, l REAL, c REAL, v INTEGER)")
    db.executemany("INSERT INTO ohlcv VALUES (?,?,?,?,?,?,?,?)", [
        ("AAA", "D", today, 1.0, 2.0, 1.0, 2.0, 9),           # exact: already stored
        ("BBB", "D", today, 5.0, 6.0, 5.0, 5.5, 10),          # stored, but the snapshot has moved since
    ])
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: db)
    written = []
    monkeypatch.setattr(bars_sqlite, "put_bars_many",
                        lambda tf, by, **k: written.append(sorted(by)) or sum(len(v) for v in by.values()))

    class _R:
        value = {"tickers": [{"ticker": "AAA", "day": {"o": 1, "h": 2, "l": 1, "c": 2, "v": 9}},
                             {"ticker": "BBB", "day": {"o": 5, "h": 6.5, "l": 5, "c": 6, "v": 20}},
                             {"ticker": "CCC", "day": {"o": 3, "h": 3, "l": 3, "c": 3, "v": 1}}]}
    monkeypatch.setattr(massive_adapter, "get", lambda *a, **k: _R())
    last = {}
    n, _ = live._daily_poll_once(last)
    assert written == [["BBB", "CCC"]], "the first poll rewrote a row the store already held exactly"
    assert n == 2
    assert live._daily_poll_once(last)[0] == 0                # and the next poll writes nothing that did not move


def test_an_unreadable_store_seeds_nothing_and_the_poll_writes_as_before(live, monkeypatch):
    from api.services import massive, massive_adapter
    monkeypatch.setattr(massive, "_regular_session_has_opened_today", lambda: True)

    class _R:
        value = {"tickers": [{"ticker": "AAA", "day": {"o": 1, "h": 2, "l": 1, "c": 2, "v": 9}}]}
    monkeypatch.setattr(massive_adapter, "get", lambda *a, **k: _R())
    assert live._daily_poll_once({})[0] == 1                  # the fixture's store has no ohlcv table


def test_the_daily_write_is_split_into_short_transactions(live, monkeypatch):
    """2026-12-01 20:59Z boot (after the close, every day bar moved): the first daily write was ONE transaction of
    10,619 rows, 13.1 s under SQLite's write lock (hist 12.8 s cold), and the live pushes, tail repairs and the
    coverage checkpoint queued behind it. It is now DAILY_WRITE_CHUNK rows per transaction, with a rest between.
    (Outside market hours: in them the slice is sized by its own hold, the tests below.)"""
    from api.services import massive, massive_adapter, rth_write_budget as rth
    monkeypatch.setattr(massive, "_regular_session_has_opened_today", lambda: True)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", False)
    n_tk = live.DAILY_WRITE_CHUNK * 2 + 7

    class _R:
        value = {"tickers": [{"ticker": f"T{i:05d}", "day": {"o": 1, "h": 2, "l": 1, "c": 2, "v": 9}}
                             for i in range(n_tk)]}
    monkeypatch.setattr(massive_adapter, "get", lambda *a, **k: _R())
    batches, rests = [], []
    monkeypatch.setattr(bars_sqlite, "put_bars_many",
                        lambda tf, by, **k: batches.append(len(by)) or sum(len(v) for v in by.values()))
    monkeypatch.setattr(live.time, "sleep", lambda s: rests.append(s))
    n, _ = live._daily_poll_once({})
    assert n == n_tk
    assert batches == [live.DAILY_WRITE_CHUNK, live.DAILY_WRITE_CHUNK, 7]
    assert len(rests) == 2 and all(r > 0 for r in rests)
    assert 500 <= live.DAILY_WRITE_CHUNK <= 2000


def _timed_daily_poll(live, monkeypatch, n_tk, hold_s):
    """One daily poll of `n_tk` moved rows in market hours, each slice's write taking `hold_s(call, rows)` seconds on a
    fake clock. Returns the slice sizes."""
    from api.services import massive, massive_adapter, rth_write_budget as rth
    monkeypatch.setattr(massive, "_regular_session_has_opened_today", lambda: True)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", True)

    class _R:
        value = {"tickers": [{"ticker": f"T{i:05d}", "day": {"o": 1, "h": 2, "l": 1, "c": 2, "v": 9}}
                             for i in range(n_tk)]}
    monkeypatch.setattr(massive_adapter, "get", lambda *a, **k: _R())
    clock, batches = [0.0], []

    def _put(tf, by, **k):
        clock[0] += hold_s(len(batches), len(by))
        batches.append(len(by))
        return sum(len(v) for v in by.values())
    monkeypatch.setattr(bars_sqlite, "put_bars_many", _put)
    monkeypatch.setattr(live.time, "sleep", lambda s: None)
    monkeypatch.setattr(live.time, "monotonic", lambda: clock[0])
    n, _ = live._daily_poll_once({})
    assert n == n_tk == sum(batches)
    return batches


def test_in_market_hours_a_slow_daily_slice_makes_the_next_one_short(live, monkeypatch):
    """2026-12-18 open, 13 min after a bars-api deploy: the daily CHILD's 1,000-row slices held SQLite's write lock
    8.6-28 s, and a leader writer that reached BEGIN IMMEDIATE meanwhile slept holding the leader's write lock, so the
    live push behind it waited 14.3 s and 18.0 s. In market hours the first slice is SLICE_FIRST_ROWS and each next one
    is sized from the last one's time toward SLICE_TARGET_S: after a 25 s slice, the smallest slice."""
    from api.services import rth_write_budget as rth
    batches = _timed_daily_poll(live, monkeypatch, 1200,
                                lambda call, rows: 25.0 if call == 0 else rows * 0.004)   # cold, then 0.2 s / 50 rows
    assert batches[0] == min(live.DAILY_WRITE_CHUNK, rth.SLICE_FIRST_ROWS)
    assert batches[1] == rth.SLICE_MIN_ROWS, batches[:4]
    assert max(batches[1:]) * 0.004 <= 2 * rth.SLICE_TARGET_S      # every later slice holds about the target


def test_in_market_hours_a_fast_daily_slice_never_exceeds_the_chunk(live, monkeypatch):
    """A warm store: the slices grow back, at most to DAILY_WRITE_CHUNK (the market-hours bound never makes a slice
    LONGER than the rule outside them)."""
    batches = _timed_daily_poll(live, monkeypatch, 4 * live.DAILY_WRITE_CHUNK, lambda call, rows: rows * 1e-6)
    assert max(batches) == live.DAILY_WRITE_CHUNK, batches
    assert batches[0] < live.DAILY_WRITE_CHUNK
