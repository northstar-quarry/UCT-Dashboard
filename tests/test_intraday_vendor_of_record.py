"""Massive is the vendor of record for intraday bars (2026-12-10, the ticker sweep).

A thin name that did not trade in the expected session read as "Massive lags", and Yahoo's or FMP's whole answer was
taken and stored add-only: volume-0 and odd-lot bars in every bucket Massive leaves empty, so the packs, a chart's first
answer and its next one held different rows. Prices synthetic."""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch as bf, bars_sqlite
from api.services import source_circuit_breaker as scb

ET = ZoneInfo("America/New_York")
#: the expected session these tests run at: a fixed, plain week (never the wall clock's)
EXPECTED = datetime(2026, 11, 18, tzinfo=ET)


def _session(back):
    """The ET date `back` trading sessions before the expected one."""
    d = EXPECTED
    while back:
        d -= timedelta(days=1)
        if bf._is_trading_day_ymd(d):
            back -= 1
    return d


def _bar(back, hh, mm, c=10.0, v=500):
    d = _session(back)
    t = int(d.replace(hour=hh, minute=mm).timestamp())
    return {"t": t, "o": c, "h": c, "l": c, "c": c, "v": v}


def _stale(bars, **k):
    """The module's 5-day age rule, read from the expected session's end instead of the wall clock."""
    return not bars or (EXPECTED.replace(hour=20).timestamp() - bars[-1]["t"]) / 86400 > 5


@pytest.fixture
def vendors(monkeypatch):
    monkeypatch.setattr(scb, "try_probe", lambda *a, **k: True)
    monkeypatch.setattr(scb, "record_attempt", lambda *a, **k: None)
    ans = {"massive": [], "fmp": [], "yfinance": []}
    for k in ans:
        monkeypatch.setattr(bf, f"_fetch_intraday_{k}", lambda *a, _k=k, **kw: list(ans[_k]))
    monkeypatch.setattr(bf, "_last_known_close", lambda *a: None)
    monkeypatch.setattr(bf, "_expected_latest_session_yyyymmdd", lambda *a, **k: 20261118)
    monkeypatch.setattr(bf, "_is_intraday_stale", _stale)
    monkeypatch.setattr(bf, "_intraday_payload_valid", lambda t, tf, p, anchor_tfs=(): bool(p))
    return ans


def _get(tf="15"):
    return bf._fetch_intraday("THIN", tf, 1000)


def test_another_vendors_bars_never_fill_the_buckets_massive_leaves_empty(vendors):
    vendors["massive"] = [_bar(3, 10, 0), _bar(1, 11, 0)]
    vendors["yfinance"] = [_bar(3, 9, 45, v=0), _bar(2, 9, 45, v=30), _bar(1, 4, 30, v=7), _bar(0, 9, 45, v=0)]
    assert _get() == vendors["massive"]
    assert bf.last_intraday_source() == "massive"


def test_what_another_vendor_adds_is_only_traded_bars_newer_than_massives_newest(vendors):
    vendors["massive"] = [_bar(3, 10, 0), _bar(2, 11, 0)]
    vendors["fmp"] = [_bar(3, 9, 45, v=200), _bar(1, 4, 15, v=0), _bar(1, 10, 0, v=200), _bar(0, 9, 30, v=0), _bar(0, 10, 0, v=300)]
    assert _get() == vendors["massive"] + [vendors["fmp"][2], vendors["fmp"][4]]
    assert bf._last_intraday_fetch_was_fallback() is True       # stored add-only, and proves nothing


def test_control_with_no_answer_from_massive_another_vendors_is_taken_whole(vendors):
    vendors["fmp"] = [_bar(1, 4, 15, v=50), _bar(0, 10, 0, v=300)]
    assert _get() == vendors["fmp"]


@pytest.mark.parametrize("tf", ["5", "15", "30", "60"])
@pytest.mark.parametrize("yahoo", [[], [_bar(8, 11, 0), _bar(0, 9, 45, v=0)], [_bar(8, 11, 0), _bar(6, 4, 45, v=90)]])
def test_massives_own_bars_are_the_chart_however_old_they_are(vendors, tf, yahoo):
    """Review of #4511: a name whose last trade is past the 5-day age rule, with another vendor silent, padding, or
    holding an old traded bar of its own."""
    vendors["massive"] = [_bar(9, 10, 0), _bar(8, 11, 0)]
    vendors["yfinance"] = yahoo
    assert len(_get(tf)) == (3 if yahoo and yahoo[-1]["v"] else 2)


def test_an_old_answer_with_a_bar_the_gate_refuses_does_not_stand(vendors):
    vendors["massive"] = [_bar(9, 10, 0, c=700.0), _bar(8, 11, 0, c=6.55)]
    assert _get() == []
    vendors["yfinance"] = [_bar(8, 11, 0, c=700.0), _bar(0, 10, 0, c=701.0)]     # ...and another vendor's is taken, as before
    assert _get() == vendors["yfinance"]


def test_another_vendors_old_answer_is_still_refused(vendors):
    vendors["yfinance"] = [_bar(9, 10, 0), _bar(8, 11, 0)]       # Massive answered nothing
    assert _get() == []


@pytest.mark.parametrize("tf", ["5", "15", "60"])
def test_a_deep_fill_never_stores_another_vendors_rows(vendors, monkeypatch, tmp_path, tf):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    bars_sqlite.init_db()
    vendors["fmp"] = [_bar(1, 4, 15, v=50), _bar(0, 10, 0, v=300)]          # Massive answered nothing
    assert bf._deepfill_once("THIN", tf, 1000) == 0
    vendors["massive"] = [_bar(1, 10, 0), _bar(0, 11, 0)]
    assert bf._deepfill_once("THIN", tf, 1000) == 2
    bars_sqlite._drop_local_conn()


def test_the_cold_fetch_stores_the_vendor_of_records_rows_alone(vendors, monkeypatch, tmp_path):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    bars_sqlite.init_db()
    vendors["massive"] = [_bar(9, 10, 0), _bar(8, 11, 0)]
    vendors["yfinance"] = [_bar(9, 9, 45, v=0), _bar(8, 11, 0), _bar(5, 9, 45, v=0), _bar(0, 9, 45, v=0)]
    bf._cold_negative.clear()
    bf._do_cold_fetch("THIN", "15", 400, False)
    assert bf.cold_negative("THIN", "15") is False, "a ticker with bars read as one no provider holds"
    assert [int(r[0]) for r in bars_sqlite.get_bars("THIN", "15", 50)] == [b["t"] for b in vendors["massive"]]
    bars_sqlite._drop_local_conn()
