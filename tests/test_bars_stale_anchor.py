"""A STALE STORED TAIL IS NOT "TODAY" (2026-12-07).

An intraday payload is validated walking newest -> oldest from an anchor: the stored tail's close, taken as today's
price (`_intraday_payload_valid`). When the stored tail is weeks old the anchor is not today's price. Once the price
has moved more than 5% from it, every bar under 1,000 shares fails the low-volume gate against the anchor (and over
50%, every bar fails), the payload is refused, nothing is stored, and the tail stays where it is: the next fetch meets
the same anchor. Production 2026-12-07: seven liquid tickers (TCBI BBBY GETY MSGS ATII KOYN VBNK) served intraday
bars ending weeks to months ago with a current daily; the worker logged "all sources failed validation" for them on
every fetch.

The anchor is now a stored close NEAR the payload's newest bar (`_ANCHOR_NEAR_S`): the series' own tail when it is,
else the stored daily's newest close when that is, else none (the chain then starts at the payload's own newest bar;
the overlap rule still refuses another basis).
  SA1 (red first) a stale tail 12% below today, a current daily, a thin payload at today's price: valid
  SA2 the same with no daily stored: valid (no near anchor)
  SA3 a fresh tail and a thin payload on another basis (3x): refused; 12% away (an overnight gap): valid (2026-12-07)
  SA4 a stale tail, a current daily, and a thin payload 3x that daily: refused
"""
from __future__ import annotations

import datetime as _dt
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite

ET = ZoneInfo("America/New_York")
TODAY = _dt.date(2026, 12, 4)
OLD = _dt.date(2026, 11, 6)


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    yield
    bars_sqlite.bump_db_epoch()


def _et(d, hh, mm):
    return int(_dt.datetime(d.year, d.month, d.day, hh, mm, tzinfo=ET).timestamp())


def _session(d, px, v=400):
    return [{"t": _et(d, 9, 30) + i * 300, "o": px, "h": px + 0.05, "l": px - 0.05, "c": px, "v": v} for i in range(78)]


def _daily(d, px):
    return {"t": d.isoformat(), "o": px, "h": px + 1, "l": px - 1, "c": px, "v": 400000}


def test_sa1_a_stale_tail_does_not_refuse_todays_bars(store):
    bars_sqlite.put_bars("THIN", "5", _session(OLD, 50.0))
    bars_sqlite.put_bars("THIN", "D", [_daily(OLD, 50.0), _daily(TODAY, 56.0)], date_tf=True)
    assert bars_fetch._intraday_payload_valid("THIN", "5", _session(TODAY, 56.0)) is True


def test_sa2_a_stale_tail_and_no_daily(store):
    bars_sqlite.put_bars("THIN", "5", _session(OLD, 50.0))
    assert bars_fetch._intraday_payload_valid("THIN", "5", _session(TODAY, 56.0)) is True


def test_sa3_a_fresh_tail_still_refuses_a_payload_away_from_it(store):
    prev = _dt.date(2026, 12, 3)
    bars_sqlite.put_bars("THIN", "5", _session(prev, 50.0))
    assert bars_fetch._intraday_payload_valid("THIN", "5", _session(TODAY, 150.0)) is False
    assert bars_fetch._intraday_payload_valid("THIN", "5", _session(TODAY, 56.0)) is True     # an overnight gap


def test_sa4_a_stale_tail_and_a_payload_away_from_todays_daily(store):
    bars_sqlite.put_bars("THIN", "5", _session(OLD, 50.0))
    bars_sqlite.put_bars("THIN", "D", [_daily(OLD, 50.0), _daily(TODAY, 50.0)], date_tf=True)
    assert bars_fetch._intraday_payload_valid("THIN", "5", _session(TODAY, 150.0)) is False
