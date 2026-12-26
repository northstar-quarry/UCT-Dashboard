"""A dated intraday window before its symbol's own run settles on the FIRST ask (2026-12-17, bars_symbol_since).

ENOV took its name in 2022 (Colfax before): its daily is grafted back to 2008, its intraday starts at the rename. A 5m
chart at 2018-08-03 asked `/api/bars?to=` and the gap rule (test_bars_to_no_intraday_history.py) answered the warming
503 for 20 s and more before it settled the window empty. With the run's first day known ahead (the vendor's ticker
events, api/data/bars_symbol_since.json) the vendor is asked once per series whether it holds anything before the run:
"none" answers the settled 200 at once, for every date before the run. Anything else is the slow path, unchanged.
Synthetic store and fake vendor only.
"""
from __future__ import annotations

import datetime as _dt
from zoneinfo import ZoneInfo

import pytest

from api.routers import bars as bars_router
from api.services import bars_fetch, bars_symbol_since
from tests.bars_window_waits import _bars_window_waits_as_the_rails_were_written  # noqa: F401 - autouse
from tests.test_bars_to_window_short import ASK, TO, END, _body, _rth, store  # noqa: F401

ET = ZoneInfo("America/New_York")
SINCE = "2017-01-03"            # the synthetic symbol's current run starts after TO (2016-06-30)
RUN_START = int(_dt.datetime(2017, 1, 3, tzinfo=ET).timestamp())


@pytest.fixture
def since(store, monkeypatch):
    bars_symbol_since._reset_for_tests()
    monkeypatch.setattr(bars_symbol_since, "_table", lambda: {"RENAMD": SINCE})
    slow = []

    def slow_path(ticker, tf, bars, to, warm=False):
        slow.append((ticker, tf, to))
        return bars_fetch._replay_warming_response(ticker.upper(), tf)
    monkeypatch.setattr(bars_router, "_get_bars_to_response", slow_path)
    yield slow
    bars_symbol_since._reset_for_tests()


def _vendor(monkeypatch, answer):
    probes = []

    def probe(sym, tf, key):
        probes.append((sym, tf, key))
        if isinstance(answer, Exception):
            raise answer
        return answer if isinstance(answer, tuple) else (bool(answer), None)
    # (the run-start probe reads the vendor's newest bar beside its yes / no: `_vendor_intraday_before`)
    monkeypatch.setattr(bars_fetch, "_vendor_intraday_before", probe)
    return probes


def _ask(to, sym="RENAMD", tf="15"):
    return bars_router.serve_bars_http(sym, tf, ASK, to=to)


def test_a_window_before_the_run_settles_on_the_first_ask_and_every_earlier_date_reuses_the_probe(since, monkeypatch):
    probes = _vendor(monkeypatch, False)
    r = _ask(TO)
    b = _body(r)
    assert r.status_code == 200, (r.status_code, b)
    assert b["no_data"] is True and b["reason"] == "no_intraday_history" and b["bars"] == []
    assert since == []                                                  # never the slow path (its 20 s of warming)
    assert probes == [("RENAMD", "15", RUN_START - 1)]                  # asked before the RUN, not at the cutoff
    r2 = _ask("2012-03-01")
    assert r2.status_code == 200 and _body(r2)["reason"] == "no_intraday_history"
    assert len(probes) == 1 and since == []                             # one probe per series answers every date


def test_a_window_on_or_after_the_runs_first_day_is_the_slow_paths(since, monkeypatch):
    probes = _vendor(monkeypatch, False)
    _ask(SINCE)
    _ask("2018-01-02")
    assert probes == [] and [s[2] for s in since] == [SINCE, "2018-01-02"]


def test_the_vendor_holding_bars_before_the_run_leaves_the_window_to_the_slow_path(since, monkeypatch):
    probes = _vendor(monkeypatch, True)       # a reused symbol's earlier holder, or noisy events
    assert _ask(TO).status_code == 503 and len(since) == 1
    assert _ask(TO).status_code == 503 and len(since) == 2 and len(probes) == 1   # the "has" verdict is kept too


def test_a_probe_that_fails_proves_nothing(since, monkeypatch):
    _vendor(monkeypatch, RuntimeError("vendor probe status ERROR"))
    r = _ask(TO)
    assert r.status_code == 503 and len(since) == 1 and not _body(r).get("no_data")


def test_rows_the_store_holds_at_or_before_the_cutoff_are_the_slow_paths_to_serve(since, monkeypatch):
    probes = _vendor(monkeypatch, False)
    bars_fetch._sqlite.put_bars("RENAMD", "15", _rth(END))
    _ask(TO)
    assert probes == [] and len(since) == 1


def test_an_unlisted_symbol_and_a_daily_window_are_untouched(since, monkeypatch):
    probes = _vendor(monkeypatch, False)
    _ask(TO, sym="OTHERX")
    _ask(TO, tf="D")
    assert probes == [] and len(since) == 2


def test_the_shipped_table_knows_the_renames_that_were_measured():
    bars_symbol_since._reset_for_tests()
    assert bars_symbol_since.since_of("ENOV") == "2022-03-21"
    assert bars_symbol_since.since_of("MAGN") == "2024-11-05"
    assert bars_symbol_since.since_of("enov") == "2022-03-21"
