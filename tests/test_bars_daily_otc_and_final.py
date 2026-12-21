"""bars-api's daily rows for OTC ADRs, and every newest daily row after the close (2026-12-21).

Measured read only on bars-api's pod: the whole-market snapshot the daily poll reads holds NO OTC ticker unless asked
(`include_otc`), so NTDOY / PCRHY / RHHBY ... were never polled, never `covered(t, "D")`, and their row for today was
whatever the read path's delta last fetched (NTDOY 12-16 stored L 12.75 C 12.763 v 58,275; the vendor's L 12.65 C 12.72
v ~1.45M). And the snapshot's `day` keeps prints the vendor takes back (SXTC 12-17 low 0.25, the vendor's 0.50), which
`[daily-settle]` leaves while the row is the newest. Rails: the held OTC names are polled by name with `include_otc`; after
the close today's held rows take the vendor's grouped daily bar.
"""
import sqlite3
from datetime import datetime

import pytest

from api.services import bars_live_store as bls, bars_sqlite, massive, massive_adapter

TODAY = 20261216
PREV = 20261215


@pytest.fixture
def store(monkeypatch):
    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    db = sqlite3.connect(":memory:", check_same_thread=False)
    db.execute("CREATE TABLE ohlcv (ticker TEXT, tf TEXT, ts INTEGER, o REAL, h REAL, l REAL, c REAL, v INTEGER)")
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: db)
    written = []
    monkeypatch.setattr(bars_sqlite, "put_bars_many",
                        lambda tf, by, **k: written.append((tf, {s: list(v) for s, v in by.items()}))
                        or sum(len(v) for v in by.values()))
    monkeypatch.setattr(massive, "_regular_session_has_opened_today", lambda: True)
    monkeypatch.setattr(bls.time, "sleep", lambda s: None)
    bls._reset_for_tests()
    yield db, written
    bls._reset_for_tests()


def _freeze(monkeypatch, iso):
    real = datetime

    class _Frozen(real):
        @classmethod
        def now(cls, tz=None):
            return real.fromisoformat(iso).replace(tzinfo=tz)
    monkeypatch.setattr(bls, "datetime", _Frozen)


class _R:
    def __init__(self, value):
        self.value = value


def _vendor(asks):
    """The vendor as measured: the whole-market and by-name snapshots answer OTC names ONLY with `include_otc`."""
    otc = {"NTDOY": {"o": 12.85, "h": 12.9, "l": 12.65, "c": 12.72, "v": 1_450_000}}
    listed = {"AAA": {"o": 1, "h": 2, "l": 1, "c": 2, "v": 9}}

    def get(path, *, data_class, activity, params=None, timeout=None):
        params = dict(params or {})
        asks.append(params)
        names = params["tickers"].split(",") if "tickers" in params else None
        pool = dict(listed, **(otc if params.get("include_otc") == "true" else {}))
        return _R({"tickers": [{"ticker": t, "day": d} for t, d in pool.items() if names is None or t in names]})
    return get


def test_an_otc_name_the_store_holds_is_polled_by_name_with_include_otc(store, monkeypatch):
    db, written = store
    _freeze(monkeypatch, "2026-12-16T11:00:00")
    db.executemany("INSERT INTO ohlcv VALUES (?,?,?,?,?,?,?,?)", [
        ("NTDOY", "D", PREV, 12.8, 12.9, 12.7, 12.85, 900_000),
        ("AAA", "D", PREV, 1, 1, 1, 1, 1),
        ("NTDOY", "5", PREV, 1, 1, 1, 1, 1),             # not a daily: never makes a name
    ])
    asks = []
    monkeypatch.setattr(massive_adapter, "get", _vendor(asks))
    n, seen = bls._daily_poll_once({})
    assert {"NTDOY", "AAA"} <= seen, "the OTC name was never reported, so never covered(t, 'D')"
    rows = {s: r for tf, by in written for s, r in by.items()}
    assert rows["NTDOY"][0]["l"] == 12.65 and rows["NTDOY"][0]["v"] == 1_450_000 and n == 2
    assert asks[0] == {}, "the whole-market poll itself is unchanged (no OTC market parsed or written)"
    assert asks[1] == {"tickers": "NTDOY", "include_otc": "true"}


def test_the_by_name_poll_is_paced_and_names_are_found_once_a_day(store, monkeypatch):
    db, _ = store
    _freeze(monkeypatch, "2026-12-16T11:00:00")
    db.execute("INSERT INTO ohlcv VALUES ('NTDOY','D',?,1,1,1,1,1)", (PREV,))
    asks, clock = [], [1000.0]
    monkeypatch.setattr(massive_adapter, "get", _vendor(asks))
    monkeypatch.setattr(bls.time, "monotonic", lambda: clock[0])
    last = {}
    bls._daily_poll_once(last)
    clock[0] += bls.DAILY_EXTRA_POLL_S - 1
    bls._daily_poll_once(last)
    assert [a for a in asks if "tickers" in a] == [{"tickers": "NTDOY", "include_otc": "true"}]
    clock[0] += 1
    bls._daily_poll_once(last)
    assert len([a for a in asks if "tickers" in a]) == 2
    db.execute("INSERT INTO ohlcv VALUES ('ZZZZY','D',?,1,1,1,1,1)", (PREV,))
    assert bls._daily_extra_names(set(), TODAY) == ["NTDOY"], "found once a day, not a query per poll"


def test_extra_names_skip_what_the_whole_market_answer_holds_newest_first_and_capped(store, monkeypatch):
    db, _ = store
    db.executemany("INSERT INTO ohlcv VALUES (?,'D',?,1,1,1,1,1)", [
        ("OLDY", 20261201), ("NTDOY", 20261211), ("PCRHY", PREV), ("AAA", PREV), ("TDAY", TODAY)])
    assert bls._daily_extra_names({"AAA"}, TODAY) == ["PCRHY", "NTDOY"]
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "DAILY_EXTRA_MAX", 1)
    assert bls._daily_extra_names({"AAA"}, TODAY) == ["PCRHY"]


def _grouped(rows, iso="2026-12-16", status="OK"):
    t = int(datetime.fromisoformat(iso + "T16:00:00-05:00").timestamp() * 1000)
    return {"status": status, "results": [{"T": s, "t": t, **b} for s, b in rows.items()]}


def test_after_the_close_todays_held_rows_take_the_vendors_grouped_bar(store, monkeypatch):
    db, written = store
    db.executemany("INSERT INTO ohlcv VALUES (?,'D',?,?,?,?,?,?)", [
        ("SXTC", TODAY, 0.6, 0.72, 0.25, 0.67, 5_000_000),        # a print the vendor took back
        ("NTDOY", TODAY, 12.85, 12.85, 12.75, 12.763, 58_275),     # frozen mid-session
        ("AAA", TODAY, 1, 2, 1, 2, 9),                             # already the vendor's
    ])
    answer = _grouped({"SXTC": {"o": 0.6, "h": 0.72, "l": 0.5, "c": 0.67, "v": 5_100_000},
                       "NTDOY": {"o": 12.85, "h": 12.9, "l": 12.65, "c": 12.72, "v": 1_450_000.4},
                       "AAA": {"o": 1, "h": 2, "l": 1, "c": 2, "v": 9},
                       "NEWW": {"o": 3, "h": 3, "l": 3, "c": 3, "v": 3}})   # not held: never created
    asks = []
    monkeypatch.setattr(massive_adapter, "get",
                        lambda path, **k: asks.append((path, k.get("params"))) or _R(answer))
    last = {}
    n = bls._daily_final_once(last, datetime(2026, 12, 16, 20, 15, tzinfo=bls._ET))
    assert asks == [("/v2/aggs/grouped/locale/us/market/stocks/2026-12-16",
                     {"adjusted": "false", "include_otc": "true"})]
    rows = {s: r[0] for tf, by in written for s, r in by.items()}
    assert sorted(rows) == ["NTDOY", "SXTC"] and n == 2
    assert rows["SXTC"]["l"] == 0.5 and (rows["NTDOY"]["c"], rows["NTDOY"]["v"]) == (12.72, 1_450_000)
    assert last["SXTC"][4] == 0.5 and bls._final["day"] == TODAY


@pytest.mark.parametrize("answer", [
    _grouped({"SXTC": {"o": 0.6, "h": 0.72, "l": 0.5, "c": 0.67, "v": 1}}, iso="2026-12-15"),   # another session's
    _grouped({"SXTC": {"o": 0.6, "h": 0.72, "l": 0.5, "c": 0.67, "v": 1}}, status="DELAYED"),
    {"status": "OK", "results": []},
], ids=["another-session", "status", "empty"])
def test_an_unproven_grouped_answer_writes_nothing_and_is_asked_again(store, monkeypatch, answer):
    db, written = store
    db.execute("INSERT INTO ohlcv VALUES ('SXTC','D',?,0.6,0.72,0.25,0.67,5)", (TODAY,))
    monkeypatch.setattr(massive_adapter, "get", lambda path, **k: _R(answer))
    assert bls._daily_final_once({}, datetime(2026, 12, 16, 20, 15, tzinfo=bls._ET)) == -1
    assert written == [] and bls._final["day"] is None


def test_a_grouped_answer_short_of_the_rows_held_writes_nothing(store, monkeypatch):
    db, written = store
    db.executemany("INSERT INTO ohlcv VALUES (?,'D',?,1,1,1,1,1)", [(f"T{i}", TODAY) for i in range(10)])
    answer = _grouped({"T0": {"o": 2, "h": 2, "l": 2, "c": 2, "v": 2}})
    monkeypatch.setattr(massive_adapter, "get", lambda path, **k: _R(answer))
    assert bls._daily_final_once({}, datetime(2026, 12, 16, 20, 15, tzinfo=bls._ET)) == -1 and written == []


def test_the_final_pass_is_due_once_per_session_day_after_the_close(store, monkeypatch):
    clock = [5000.0]
    monkeypatch.setattr(bls.time, "monotonic", lambda: clock[0])
    at = lambda h, m, d=16: datetime(2026, 12, d, h, m, tzinfo=bls._ET)   # noqa: E731
    assert not bls._daily_final_due(at(19, 59))
    assert not bls._daily_final_due(at(20, 9))
    assert bls._daily_final_due(at(20, 10))
    assert not bls._daily_final_due(at(12, 0, d=19))                     # a Saturday
    assert not bls._daily_final_due(at(23, 30))
    bls._final["tried_at"] = clock[0]                                    # a failed try: asked again later
    assert not bls._daily_final_due(at(20, 20))
    clock[0] += bls.FINAL_RETRY_S
    assert bls._daily_final_due(at(20, 20))
    bls._final["day"] = TODAY                                            # done today
    assert not bls._daily_final_due(at(21, 0))


def test_the_daily_child_runs_the_final_pass_outside_the_poll_window(store, monkeypatch):
    calls = []

    class _Stop(Exception):
        pass

    def _sleep(s):
        raise _Stop
    monkeypatch.setattr(bls.time, "sleep", _sleep)
    monkeypatch.setattr(bls, "_in_daily_window", lambda now: False)
    monkeypatch.setattr(bls, "_daily_final_due", lambda now: True)
    monkeypatch.setattr(bls, "_daily_final_once", lambda last: calls.append(last))
    monkeypatch.setattr(bls, "_daily_poll_once", lambda last: pytest.fail("polled outside the window"))
    with pytest.raises(_Stop):
        bls._daily_child(None, 1.0)
    assert calls == [{}]
