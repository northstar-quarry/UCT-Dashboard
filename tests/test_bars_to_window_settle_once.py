"""A dated intraday window before its series settles in ONE fill, for EVERY depth tier, and stays settled (2026-12-22).

Production 2026-12-22, VRME 60m at 2016-02-25 (its vendor intraday starts 2020-06-18): `bars=5000` settled (no_data,
window_complete: its two 400-day empty rounds proved a listing) while `bars=300` answered the warming 503 for good. The
shallow tier's ~222-day rounds ended "gap", which settled only on a SECOND gap end >= 20 s later in the SAME leader
lifetime, from markers kept per depth tier in the leader's memory. Now:
  (1) a window that holds NOTHING settles on its first gap end (the vendor's affirmative empty at the cutoff is the
      whole proof: `_note_gap_end`);
  (2) a window's FINAL verdict is every tier's, and a `none` verdict covers every earlier cutoff (`_settle_window`);
      kept in bars.db (`to_window_verdict_store`), so a restart or an evicted marker re-earns nothing, until the
      series' `history_rev` moves;
  (3) a window that HOLDS rows (a thin name with real holes) keeps the two passes, its first pass persisted.
Each rail has its control: the same harness with the condition removed answers the other way. Synthetic store and
fake vendor only; every price is an invented number. Harness: test_bars_to_window_short.py's.
"""
from __future__ import annotations

import datetime as _dt
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite
from api.services.cache import cache
from tests.bars_window_waits import _bars_window_waits_as_the_rails_were_written, answer_after_fill  # noqa: F401
from tests.test_bars_to_window_short import ASK, END, TO, _body, _rth, store  # noqa: F401

ET = ZoneInfo("America/New_York")
TO_KEY = int(_dt.datetime(END.year, END.month, END.day, 23, 59, 59, tzinfo=ET).timestamp())
SHALLOW, DEEP = 300, 5000       # VRME's two asks: ~222-day rounds end "gap"; two 400-day rounds prove a listing


@pytest.fixture
def win(store, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_TO_WINDOW_FAIL_TTL", 0)        # "at least the fail TTL apart" at once
    calls = []
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: calls.append(a[:4]) or [])
    yield calls
    cache.delete_prefix("towin")


@pytest.fixture
def persist(monkeypatch):
    monkeypatch.setenv("BARS_TO_WINDOW_VERDICT_PERSIST", "1")


def _vendor(monkeypatch, has: bool):
    probes = []
    monkeypatch.setattr(bars_fetch, "_vendor_has_intraday_before", lambda *a: probes.append(a) or has)
    return probes


def _restart():
    """What a bars-api restart (or the app cache's LRU) does to the window markers: every one gone."""
    cache.delete_prefix("towin")


def _settled_jobs(timeout=5.0):
    import time
    end = time.time() + timeout
    while time.time() < end:
        with bars_fetch._inflight_lock:
            if not any(str(k).startswith("replayto") for k in bars_fetch._inflight):
                return
        time.sleep(0.02)


def _hourly(d):
    return [{"t": int(_dt.datetime(d.year, d.month, d.day, h, 0, tzinfo=ET).timestamp()),
             "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1} for h in range(9, 16)]


def _ask(sym, bars, to=TO, tf="60"):
    r = answer_after_fill(sym, tf, bars, to)
    _settled_jobs()
    return r, _body(r)


def _settled_empty(r, b, reason="no_intraday_history"):
    return (r.status_code == 200 and b.get("no_data") is True and b.get("reason") == reason
            and b.get("bars") == [] and b.get("window_complete") is True)


# ── (1) one fill ────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_shallow_window_before_the_series_settles_on_its_first_fill(win, monkeypatch):
    probes = _vendor(monkeypatch, False)
    r, b = _ask("ONEFILL", SHALLOW)
    assert _settled_empty(r, b), (r.status_code, b)
    assert probes == [("ONEFILL", "60", TO_KEY)]                      # asked AT the cutoff: the window holds nothing
    n = len(win)
    r2, b2 = _ask("ONEFILL", SHALLOW)
    assert _settled_empty(r2, b2) and len(win) == n and len(probes) == 1    # settled: no refetch, no reprobe


def test_control_the_vendor_holding_earlier_bars_keeps_the_window_warming(win, monkeypatch):
    probes = _vendor(monkeypatch, True)
    r, b = _ask("ONEHAS", SHALLOW)
    assert r.status_code == 503 and b.get("error") == "warming" and not b.get("no_data"), (r.status_code, b)
    assert len(probes) == 1                                           # the same probe, answering "has"


# ── (2) every tier ──────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_deep_tiers_settled_answer_is_the_shallow_tiers_with_no_fill_of_its_own(win, monkeypatch):
    probes = _vendor(monkeypatch, True)            # asked, it would keep the shallow tier warming on its own
    r, b = _ask("TIERS", DEEP)
    assert _settled_empty(r, b, "no_provider_data"), (r.status_code, b)        # two 400-day empty rounds: a listing
    n = len(win)
    r2, b2 = _ask("TIERS", SHALLOW)
    assert _settled_empty(r2, b2, "no_provider_data"), (r2.status_code, b2)    # the deep tier's own answer
    assert len(win) == n and probes == []


def test_control_another_window_of_the_same_series_is_not_covered(win, monkeypatch):
    _vendor(monkeypatch, True)
    _ask("TIERS2", DEEP)
    n = len(win)
    r, b = _ask("TIERS2", SHALLOW, to="2016-05-02")
    assert r.status_code == 503 and len(win) > n, (r.status_code, b)


def test_a_none_verdict_covers_every_earlier_cutoff_never_a_later_one(win, monkeypatch):
    probes = _vendor(monkeypatch, False)
    _ask("THROUGH", SHALLOW)
    n = len(win)
    r, b = _ask("THROUGH", SHALLOW, to="2015-03-02")
    assert _settled_empty(r, b) and len(win) == n and len(probes) == 1, (r.status_code, b, len(probes))
    _ask("THROUGH", SHALLOW, to="2016-09-01")                         # (control) after the proven cutoff: asked
    assert len(win) > n and len(probes) == 2


def test_a_none_verdict_never_answers_a_window_whose_store_holds_rows(win, monkeypatch):
    """Rows PREPENDED below a settled cutoff leave `history_rev` where it was (bars_sqlite `_history_keys`): the
    verdict still stands, and rows at or before an earlier cutoff are that window's answer, never "all there is"."""
    _vendor(monkeypatch, False)
    _later_rows("GRAFT")
    r0, b0 = _ask("GRAFT", SHALLOW)
    assert _settled_empty(r0, b0), (r0.status_code, b0)
    rev = bars_sqlite.series_meta("GRAFT", "60")["history_rev"]
    early = _dt.date(2015, 3, 2)
    bars_sqlite.put_bars("GRAFT", "60", _hourly(early))
    assert bars_sqlite.series_meta("GRAFT", "60")["history_rev"] == rev        # (the case this rail is about)
    n = len(win)
    r, b = _ask("GRAFT", SHALLOW, to=early.isoformat())
    assert b.get("bars") and b.get("window_complete") is not True and len(win) > n, (r.status_code, b)


# ── (2) survives a restart ─────────────────────────────────────────────────────────────────────────────────────────

def test_a_settled_verdict_survives_a_restart(win, persist, monkeypatch):
    probes = _vendor(monkeypatch, False)
    _ask("RESTART", SHALLOW)
    _restart()
    n = len(win)
    r, b = _ask("RESTART", DEEP)                                       # another tier, after the restart
    assert _settled_empty(r, b) and len(win) == n and len(probes) == 1, (r.status_code, b)
    r, b = _ask("RESTART", SHALLOW, to="2015-03-02")                  # and an earlier cutoff, from the store
    assert _settled_empty(r, b) and len(win) == n and len(probes) == 1, (r.status_code, b)


def test_control_without_the_store_a_restart_refills(win, monkeypatch):
    monkeypatch.setenv("BARS_TO_WINDOW_VERDICT_PERSIST", "0")
    probes = _vendor(monkeypatch, False)
    _ask("NOSTORE", SHALLOW)
    _restart()
    n = len(win)
    _ask("NOSTORE", SHALLOW)
    assert len(win) > n and len(probes) == 2


def _later_rows(sym):
    """Two stored sessions AFTER the cutoff (the series' start), so a delete can move its `history_rev`."""
    rows = [b for d in (_dt.date(2020, 6, 18), _dt.date(2020, 9, 1)) for b in _hourly(d)]
    bars_sqlite.put_bars(sym, "60", rows)
    return rows


def _move_history(sym, rows):
    rev = bars_sqlite.series_meta(sym, "60")["history_rev"]
    bars_sqlite.delete_rows(sym, "60", [rows[0]["t"]])
    assert bars_sqlite.series_meta(sym, "60")["history_rev"] > rev    # (the control is about a MOVED rev)


@pytest.mark.parametrize("restart", [False, True], ids=["in-memory", "persisted"])
def test_control_a_verdict_is_void_once_history_rev_moves(win, persist, monkeypatch, restart):
    """The SHARED verdict (memory and bars.db) is read at the series' `history_rev`. (The settling tier's own `towin_`
    marker is the existing one, unchanged: it is not read at a rev, so the other tier is what this rail asks.)"""
    _vendor(monkeypatch, False)
    rows = _later_rows("MOVED")
    r, b = _ask("MOVED", SHALLOW)
    assert _settled_empty(r, b), (r.status_code, b)
    _move_history("MOVED", rows)
    if restart:
        _restart()
    n = len(win)
    _ask("MOVED", DEEP)
    assert len(win) > n                                               # re-earned, never served from a stale rev


# ── (3) a window that holds rows: two passes, the first one persisted ──────────────────────────────────────────────

def _first_session(sym):
    rows = _rth(END)
    bars_sqlite.put_bars(sym, "15", rows)
    return rows


@pytest.mark.parametrize("persisted", [True, False], ids=["persisted", "control-memory-only"])
def test_a_window_that_holds_rows_needs_two_passes_which_may_straddle_a_restart(win, monkeypatch, persisted):
    monkeypatch.setenv("BARS_TO_WINDOW_VERDICT_PERSIST", "1" if persisted else "0")
    rows = _first_session("THIN")
    probes = _vendor(monkeypatch, False)
    r1 = bars_fetch._get_bars_to_response("THIN", "15", ASK, TO)
    _settled_jobs()
    assert _body(r1).get("filling") is True and probes == []         # one pass never settles a window holding rows
    _restart()
    bars_fetch._get_bars_to_response("THIN", "15", ASK, TO)
    _settled_jobs()
    if not persisted:
        assert probes == []                                           # memory only: the restart lost the first pass
        return
    assert len(probes) == 1 and probes[0][2] == rows[0]["t"] - 1, probes
    r3 = bars_fetch._get_bars_to_response("THIN", "15", ASK, TO)
    b = _body(r3)
    assert r3.status_code == 200 and b.get("window_complete") is True and len(b["bars"]) == len(rows)
    assert not b.get("no_data")
