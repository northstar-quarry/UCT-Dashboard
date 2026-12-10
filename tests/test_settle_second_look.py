"""The settle's look at the session before the one it settles (2026-12-10): in the same vendor calls, counted and logged,
never written. A real bars.db, a stubbed vendor."""
import logging

import pytest

from api.services import bars_live_store as bls, ffseed_second_look as sl
from tests.test_bars_live_settle import _AFTER, _row, _stream_day, _ts, env  # noqa: F401 -- fixture

PREV = (2026, 11, 10)
T = _ts(11, 30, PREV)


@pytest.fixture
def two(env, monkeypatch):
    """Two sessions stored whole; the vendor has taken a block out of the earlier one's 11:30 bar."""
    sq, vendor = env
    monkeypatch.delenv("BARS_SECOND_LOOK", raising=False)
    monkeypatch.setattr(sl, "_splits", lambda first: set())
    five = _stream_day(sq)
    before = [{**b, "t": b["t"] - 86400} for b in five]
    sq.put_bars("SPY", "5", [{**b, "v": b["v"] + 200_015} if b["t"] == T else b for b in before])
    vendor["rows"][("SPY", "5")] = before + [dict(b) for b in five]
    return sq, vendor


def everything(sq):
    return sq._conn().execute("SELECT * FROM ohlcv ORDER BY ticker, tf, ts").fetchall()


def test_it_names_the_bar_and_writes_nothing(two, caplog):
    sq, vendor = two
    was = everything(sq)
    with caplog.at_level(logging.WARNING):
        counts = bls.settle_pass(_AFTER)
    assert everything(sq) == was and counts["rows_replaced"] == 0 and counts["failed"] == 0
    look = {k: v for k, v in counts["second_look"].items() if k != "secs"}
    assert look == {"mode": "dry", "day": "2026-11-10", "judged": 1, "tickers": 1, "bars": 1, "lacks": 0, "derived": 0, "skipped": {}}
    said = [r.getMessage() for r in caplog.records if "second-look" in r.getMessage()]
    assert said[1:] == ["[ffseed-second-look] dry 2026-11-10: 1 tickers judged, 1 with a wrong bar (1 bars); not judged: none"]
    assert said[0].startswith("[ffseed-second-look] (dry) SPY 5m 2026-11-10 11:30 ET: ")
    assert vendor["calls"] == [("SPY", 5, _ts(4, 0, PREV) * 1000, _ts(20, 0) * 1000 - 1)], "one call for both sessions"


@pytest.mark.parametrize("value", ["1", "on", "dry", "what"])
def test_no_switch_makes_it_write(two, monkeypatch, value):
    sq, _v = two
    monkeypatch.setenv("BARS_SECOND_LOOK", value)
    monkeypatch.setenv("FFSEED_SECOND_LOOK", "1")
    was = everything(sq)
    assert bls.settle_pass(_AFTER)["second_look"]["mode"] == "dry" and everything(sq) == was


@pytest.mark.parametrize("why", ["off", "no split list", "broken"])
def test_without_it_the_settle_asks_for_its_own_session(two, monkeypatch, why):
    _sq, vendor = two
    if why == "off":
        monkeypatch.setenv("BARS_SECOND_LOOK", "0")
    else:
        monkeypatch.setattr(sl, "_splits", lambda first: None if why == "no split list" else 1 / 0)
    counts = bls.settle_pass(_AFTER)
    assert vendor["calls"] == [("SPY", 5, _ts(4, 0) * 1000, _ts(20, 0) * 1000 - 1)]
    assert "second_look" not in counts and counts["failed"] == 0


@pytest.mark.parametrize("missing", ["theirs", "ours"])
def test_the_overnight_bars_between_the_two_sessions_are_nobodys(two, missing):
    """Since 2026-12-07 the vendor holds 21:00-04:00 ET, and the store some of it."""
    sq, vendor = two
    night = [{"t": t, "o": 9.0, "h": 9.9, "l": 8.0, "c": 9.0, "v": 77_000}
             for t in (_ts(2, 0, PREV), _ts(21, 30, PREV), _ts(2, 0))]
    if missing == "theirs":
        sq.put_bars("SPY", "5", night)
    else:
        vendor["rows"][("SPY", "5")] = sorted(vendor["rows"][("SPY", "5")] + night, key=lambda b: b["t"])
    was = everything(sq)
    look = bls.settle_pass(_AFTER)["second_look"]
    assert (look["judged"], look["bars"], look["lacks"], look["skipped"]) == (1, 1, 0, {}) and everything(sq) == was


def test_the_settled_session_is_written_as_before(two):
    sq, vendor = two
    rows = vendor["rows"][("SPY", "5")]
    k = next(i for i, b in enumerate(rows) if b["t"] == _ts(15, 45))
    rows[k] = {**rows[k], "h": rows[k]["h"] + 2.0}
    earlier = [r for r in everything(sq) if r[2] < _ts(4, 0)]
    counts = bls.settle_pass(_AFTER)
    assert counts["rows_replaced"] == 1 and _row(sq, "SPY", "5", _ts(15, 45))[2] == rows[k]["h"]
    assert [r for r in everything(sq) if r[2] < _ts(4, 0)] == earlier


def test_an_answer_with_the_earlier_session_alone_settles_nothing(two):
    sq, vendor = two
    vendor["rows"][("SPY", "5")] = [b for b in vendor["rows"][("SPY", "5")] if b["t"] < _ts(4, 0)]
    was = everything(sq)
    counts = bls.settle_pass(_AFTER)
    assert everything(sq) == was and counts["rows_vendor_lacks"] == 0, "nothing answered for the day: its rows stand"


def test_its_own_failure_is_not_the_tickers(two, monkeypatch):
    _sq, _v = two
    monkeypatch.setattr(sl.SecondLook, "_judge", lambda self, *a: 1 / 0)
    counts = bls.settle_pass(_AFTER)
    assert counts["failed"] == 0 and counts["second_look"]["skipped"] == {"failed": 1}


def test_the_1m_is_read_as_it_was(two):
    sq, vendor = two
    with bls._lock:
        bls._covered1.add("SPY")
    sq.put_bars("SPY", "1", [{"t": _ts(10, 0), "o": 1, "h": 1, "l": 1, "c": 1, "v": 500}])
    bls.settle_pass(_AFTER)
    assert ("SPY", 1, _ts(4, 0) * 1000, _ts(20, 0) * 1000 - 1) in vendor["calls"]
