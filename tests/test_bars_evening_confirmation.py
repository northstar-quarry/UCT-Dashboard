"""``newest_bar_unconfirmed``: a closed D / W / M bar before its evening confirmation.

TradingView keeps ``barstate.isconfirmed`` false on the newest daily bar for hours after the 16:00 ET
close (``tests/fixtures/vendor/barstate-evening-2026-12-23.json``). ``/api/bars`` says so from the close
until ``confirmation_instant`` (20:00 ET, 17:00 on an early-close day), and says nothing otherwise.
The chart lane's half is ``runtime/__tests__/eveningBarStates.test.js``.
"""
from __future__ import annotations

import datetime
import json
import zoneinfo
from pathlib import Path

import orjson
import pytest
from fastapi.responses import ORJSONResponse

from api.routers import bars as rb
from api.services import ast_interpret, indicator_compute as ic

ET = zoneinfo.ZoneInfo("America/New_York")
ROOT = Path(__file__).resolve().parents[1]


def _at(monkeypatch, day, hh, mm):
    y, m, d = (int(x) for x in day.split("-"))
    now = datetime.datetime(y, m, d, hh, mm, tzinfo=ET).timestamp()
    monkeypatch.setattr(rb._time, "time", lambda: now)


def _served(t, tf, ticker="RDDT"):
    resp = ORJSONResponse(content={"ticker": ticker, "tf": tf, "bars": [{"t": t, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]})
    return orjson.loads(rb._augment_with_bar_close_state(resp, tf).body)


def _states(t, tf, ticker="RDDT"):
    got = _served(t, tf, ticker)
    assert got.get("newest_bar_unconfirmed", True) is True, "sent as anything but true"
    return got["newest_bar_is_forming"], "newest_bar_unconfirmed" in got


def test_the_confirmation_hour_is_the_one_read_on_tradingview(monkeypatch):
    """Every daily row of the evening record: we call the bar unconfirmed exactly when TradingView did."""
    rows = json.loads((ROOT / "tests/fixtures/vendor/barstate-evening-2026-12-23.json").read_text(encoding="utf-8"))["rows"]
    seen = []
    for r in [r for r in rows if r["tf"] == "1D"]:
        at = datetime.datetime.fromisoformat(r["instantUTC"].replace("Z", "+00:00"))
        monkeypatch.setattr(rb._time, "time", lambda now=at.timestamp(): now)
        assert _states(at.astimezone(ET).date().isoformat(), "D") == (False, not r["newestBar"]["isconfirmed"]), r
        seen.append(r["newestBar"]["isconfirmed"])
    assert min(seen.count(0), seen.count(1)) >= 5


CASES = [
    # an ordinary Tuesday
    ("2026-12-22", 15, 59, "2026-12-22", "D", (True, False)),
    ("2026-12-22", 16, 1, "2026-12-22", "D", (False, True)),
    ("2026-12-22", 19, 59, "2026-12-22", "D", (False, True)),
    ("2026-12-22", 20, 1, "2026-12-22", "D", (False, False)),
    # the next morning, before the open: yesterday's bar is confirmed
    ("2026-12-23", 8, 0, "2026-12-22", "D", (False, False)),
    # the day after Thanksgiving closes at 13:00
    ("2026-11-27", 12, 59, "2026-11-27", "D", (True, False)),
    ("2026-11-27", 13, 1, "2026-11-27", "D", (False, True)),
    ("2026-11-27", 16, 59, "2026-11-27", "D", (False, True)),
    ("2026-11-27", 17, 1, "2026-11-27", "D", (False, False)),
    # a week: open on its Thursday evening, closed and waiting on its Friday evening
    ("2026-12-17", 18, 0, "2026-12-18", "W", (True, False)),
    ("2026-12-18", 15, 59, "2026-12-18", "W", (True, False)),
    ("2026-12-18", 16, 1, "2026-12-18", "W", (False, True)),
    ("2026-12-18", 20, 1, "2026-12-18", "W", (False, False)),
    ("2026-12-19", 18, 0, "2026-12-18", "W", (False, False)),
    # Christmas is a Friday: that week ends on Thursday 24, an early close
    ("2026-12-24", 13, 1, "2026-12-25", "W", (False, True)),
    ("2026-12-24", 17, 1, "2026-12-25", "W", (False, False)),
    # a month whose last session is a Friday (31 July)
    ("2026-07-30", 18, 0, "2026-07-01", "M", (True, False)),
    ("2026-07-31", 15, 59, "2026-07-01", "M", (True, False)),
    ("2026-07-31", 16, 1, "2026-07-01", "M", (False, True)),
    ("2026-07-31", 20, 1, "2026-07-01", "M", (False, False)),
]


@pytest.mark.parametrize("day,hh,mm,t,tf,want", CASES)
def test_the_field_is_sent_from_the_close_to_the_evening_confirmation(monkeypatch, day, hh, mm, t, tf, want):
    _at(monkeypatch, day, hh, mm)
    assert _states(t, tf) == want


@pytest.mark.parametrize("day,hh,mm,t,want", [
    # November 2026 ends on a Monday; December on a Thursday, past its last Friday (Christmas)
    ("2026-11-27", 18, 0, "2026-11-01", (True, False)),
    ("2026-11-30", 15, 59, "2026-11-01", (True, False)),
    ("2026-11-30", 16, 1, "2026-11-01", (False, True)),
    ("2026-12-24", 18, 0, "2026-12-01", (True, False)),
    ("2026-12-31", 15, 59, "2026-12-01", (True, False)),
    ("2026-12-31", 16, 1, "2026-12-01", (False, True)),
    ("2026-12-31", 20, 1, "2026-12-01", (False, False)),
    # January 2027 ends on a Sunday; May 2027 on a Monday that is Memorial Day, so on Friday the 28th
    ("2027-01-29", 15, 59, "2027-01-01", (True, False)),
    ("2027-01-29", 16, 1, "2027-01-01", (False, True)),
])
def test_a_month_ends_on_its_last_session(monkeypatch, day, hh, mm, t, want):
    _at(monkeypatch, day, hh, mm)
    assert _states(t, "M") == want


def test_a_month_that_ends_on_a_holiday_after_a_weekend():
    zone = zoneinfo.ZoneInfo("America/New_York")
    first = datetime.datetime(2027, 5, 1, tzinfo=zone).timestamp()
    got = datetime.datetime.fromtimestamp(ic.scheduled_close_seconds(first, "M", {20270531}, set()), zone)
    assert (got.month, got.day, got.hour) == (5, 28, 16)
    utc_key = datetime.datetime(2027, 5, 1, tzinfo=datetime.timezone.utc).timestamp()     # stamped at midnight UTC
    assert ic.scheduled_close_seconds(utc_key, "M", {20270531}, set()) == got.timestamp()


@pytest.mark.parametrize("tf,minutes", [("1", 1), ("5", 5), ("30", 30), ("60", 60)])
def test_an_intraday_chart_never_sends_it(monkeypatch, tf, minutes):
    last = datetime.datetime(2026, 12, 22, 16, 0, tzinfo=ET) - datetime.timedelta(minutes=minutes)
    _at(monkeypatch, "2026-12-22", 18, 0)
    assert _states(last.timestamp(), tf) == (False, False)


def test_breadth_symbols_and_market_indicators_never_send_it(monkeypatch):
    _at(monkeypatch, "2026-12-22", 18, 0)
    assert _states("2026-12-22", "D") == (False, True)
    monkeypatch.setattr(rb, "_is_breadth_symbol", lambda s: s == "ABC")
    monkeypatch.setattr(rb, "_is_market_indicator", lambda s: s == "US:ABC")
    assert _states("2026-12-22", "D", "ABC") == (False, False)
    assert _states("2026-12-22", "D", "US:ABC") == (False, False)


def test_a_failure_leaves_the_rest_of_the_answer_as_it_was(monkeypatch):
    _at(monkeypatch, "2026-12-22", 18, 0)

    def boom(*_a, **_k):
        raise RuntimeError("calendar")
    monkeypatch.setattr(ic, "confirmation_instant", boom)
    assert _states("2026-12-22", "D") == (False, False)


# ── the two clocks agree ─────────────────────────────────────────────────────

BARS = [{"t": f"2026-12-{d:02d}", "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.0 + d, "v": 10.0} for d in (16, 17, 18, 21, 22)]


def test_the_python_clock_reads_an_unconfirmed_bar():
    was, now = ic.compute_clock(BARS, "D", False), ic.compute_clock(BARS, "D", False, unconfirmed=True)
    assert now["isconfirmed"] == [1, 1, 1, 1, 0]
    assert now["islastconfirmedhistory"] == [0, 0, 0, 1, 0]
    assert {k for k in was if was[k] != now[k]} == {"isconfirmed", "islastconfirmedhistory"}
    assert ic.compute_clock(BARS[:1], "D", False, unconfirmed=True)["islastconfirmedhistory"] == [0]
    for forming in (True, None):
        assert ic.compute_clock(BARS, "D", forming, unconfirmed=True) == ic.compute_clock(BARS, "D", forming)


def test_both_clocks_answer_the_same():
    """The chart lane's clock is held to the same file by ``eveningBarStates.test.js``."""
    doc = json.loads((ROOT / "tests/fixtures/ast/clock_evening_parity.json").read_text())
    assert {(c["forming"], c["unconfirmed"]) for c in doc["cases"]} == {(f, u) for f in (True, False, None) for u in (True, False)}
    for c in doc["cases"]:
        got = ic.compute_clock(doc["bars"][:c["n"]], c["tf"], c["forming"], unconfirmed=c["unconfirmed"])
        assert {k: got[k] for k in c["expected"]} == c["expected"], c


def _run(tree, **opts):
    return ast_interpret.interpret(tree, BARS, opts={"tf": "D", "newest_bar_is_forming": False, **opts})


def test_the_python_interpreter_takes_it_for_the_charts_own_bar_only():
    leaf = {"type": "series", "name": "isconfirmed"}
    assert _run(leaf)[-1] == 1
    assert _run(leaf, newest_bar_unconfirmed=True)[-1] == 0
    for tree in ({"type": "tf_live", "value": "W", "args": [leaf]}, {"type": "sym", "value": "SPY", "args": [leaf]}):
        a, b = (_run(tree, symbols={"SPY": BARS}, **o) for o in ({}, {"newest_bar_unconfirmed": True}))
        assert str(a) == str(b) and a[-1] == 1
