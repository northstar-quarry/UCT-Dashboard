"""The 16:15 ET pass over the universe adds the newest bar and nothing else (api/services/bars_seeder.py).

It used to be a chart's own read of 8,000 bars for every ticker and timeframe, thrown away, plus full-history downloads
of the short ones, on the process that answers members: the event loop froze seven times while it ran on 2026-12-25, a
market holiday. Synthetic store, invented prices, no network.
"""
import threading
from datetime import date

import pytest

import api.routers.bars as router
from api.services import bars_fetch as bf
from api.services import bars_seeder as seeder
from api.services import bars_sqlite as bs
from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- fixture

T = "EVEN"
OLD = [20200102, 20200103, 20200106]


def _iso(ymd):
    s = str(ymd)
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def _bar(ymd, close):
    return {"t": _iso(ymd), "o": close, "h": close + 1, "l": close - 1, "c": close, "v": 100}


def _rows(tf, sym=T):
    return {r[0]: r[4] for r in bs.get_bars(sym, tf, 100)}


@pytest.fixture
def vendor(store, monkeypatch):
    """The vendor's newest daily bars, and every whole-history door shut."""
    asked = []

    def recent(ticker, days, far=False):
        asked.append((ticker, days, threading.current_thread().name))
        return [_bar(20200106, 12.5), _bar(20200107, 13.0)]
    monkeypatch.setattr(bf, "_recent_daily_iso", recent)
    monkeypatch.setattr(bf, "_delta_days", lambda last_ts, least, spare=0: least)     # the store below ends in 2020

    def shut(name):
        def _no(*a, **k):
            raise AssertionError(f"the evening pass went through {name}")
        return _no
    for name in ("_get_bars_inner", "_get_bars_body", "read_newest", "_fmt_sqlite_bars", "_fetch_daily", "_fetch_weekly"):
        monkeypatch.setattr(bf, name, shut(name))
    monkeypatch.setattr(router, "_get_bars_inner", shut("the chart read"))
    return asked


def test_the_newest_day_is_added_and_the_day_before_is_brought_up_to_date(vendor):
    bs.put_bars(T, "D", [_bar(d, 10.0) for d in OLD], date_tf=True)
    assert seeder._newest_bar(T.lower(), "D") is True
    assert _rows("D") == {20200102: 10.0, 20200103: 10.0, 20200106: 12.5, 20200107: 13.0}
    assert [a[0] for a in vendor] == [T]


def test_the_week_in_progress_is_brought_up_to_date(vendor):
    bs.put_bars(T, "W", [_bar(20200103, 10.0), _bar(20200110, 10.0)], date_tf=True)
    assert seeder._newest_bar(T, "W") is True
    assert _rows("W") == {20200103: 10.0, 20200110: 13.0}


def test_a_ticker_with_nothing_stored_is_still_read_whole(store, monkeypatch):
    whole = []
    monkeypatch.setattr(seeder, "_seed_one", lambda sym, tf, bars=None: whole.append((sym, tf)) or True)
    monkeypatch.setattr(bf, "_bounded_date_delta", lambda *a, **k: pytest.fail("there is no newest bar to go on from"))
    assert seeder._newest_bar(T, "D") is True
    assert whole == [(T, "D")]


def test_it_never_takes_the_update_slots_a_members_chart_needs(vendor, monkeypatch):
    bs.put_bars(T, "D", [_bar(d, 10.0) for d in OLD], date_tf=True)
    for _ in range(bf._DATE_DELTA_WARM_MAX):                     # the background share is all in use
        assert bf._date_delta_warm_sem.acquire(blocking=False)
    monkeypatch.setattr(bf, "_DATE_DELTA_BG_SLOT_WAIT_S", 0.05)
    try:
        assert seeder._newest_bar(T, "D") is False
        assert vendor == []
    finally:
        for _ in range(bf._DATE_DELTA_WARM_MAX):
            bf._date_delta_warm_sem.release()
    assert seeder._newest_bar(T, "D") is True                    # the control: with a slot free it is asked for
    assert bf._is_background_caller() is False                   # and the thread is handed back as it was


def _pass(monkeypatch, tickers, one):
    done = []

    def _one(sym, tf):
        done.append((sym, tf, threading.current_thread().name))
        return one(sym, tf)
    monkeypatch.setattr(seeder, "_build_universe", lambda: tickers)
    monkeypatch.setattr(seeder, "_newest_bar", _one)
    monkeypatch.setattr(seeder, "_seed_one", lambda *a, **k: pytest.fail("a whole-history read"))
    seeder.seed_full_universe()
    return done


def test_the_pass_does_every_ticker_daily_first_and_one_failure_ends_nothing(monkeypatch):
    monkeypatch.setattr(seeder, "_session_today", lambda: True)
    names = [f"N{i}" for i in range(20)]

    def one(sym, tf):
        if sym == "N3":
            raise RuntimeError("one bad ticker")
        return True
    done = _pass(monkeypatch, names, one)
    assert sorted(d[:2] for d in done[:20]) == sorted((n, "D") for n in names)
    assert sorted(d[:2] for d in done[20:]) == sorted((n, "W") for n in names)
    assert len({d[2] for d in done}) <= 2 * seeder.EVENING_WORKERS and seeder.EVENING_WORKERS <= 3


def test_nothing_is_read_on_a_day_new_york_did_not_trade(monkeypatch):
    monkeypatch.setattr(seeder, "_session_today", lambda: False)
    assert _pass(monkeypatch, ["AAA"], lambda sym, tf: True) == []


def test_the_days_new_york_trades(monkeypatch):
    assert seeder._session_today(date(2026, 12, 25)) is False    # Christmas, a Friday
    assert seeder._session_today(date(2026, 12, 24)) is True     # a half day is a session
    assert seeder._session_today(date(2026, 12, 26)) is False
    from api.services import session_calendar

    def broken(*a, **k):
        raise RuntimeError("no calendar")
    monkeypatch.setattr(session_calendar, "is_trading_day", broken)
    assert seeder._session_today(date(2026, 12, 25)) is True     # unknown: the pass runs


def test_the_other_tiers_still_read_a_ticker_whole(monkeypatch):
    whole = []
    monkeypatch.setattr(seeder, "_seed_one", lambda sym, tf, bars=None: whole.append((sym, tf)) or True)
    seeder._run_tier("t1-DW", [("AAA", "D"), ("AAA", "W")], workers=2)
    assert sorted(whole) == [("AAA", "D"), ("AAA", "W")]
