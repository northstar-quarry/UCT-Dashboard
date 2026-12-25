"""The web pod's daily rows from before a split are READ on today's scale; bars.db is never written (2026-12-24, the live
Screener: CBRG +5,622% in a month, its 1-for-40). A real bars.db in a temp dir and the split check's own stubbed vendor."""
from __future__ import annotations

import time
from datetime import datetime

import pytest

from api.services import bars_corrections as cor
from api.services import bars_sqlite as bs
from api.services import split_auto as sa
from api.services import split_read_scale as srs
from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- a fixture
from tests.test_split_auto import DAYS, EX, R, key, old_scale, spoil, tk  # noqa: F401 -- `tk` is a fixture

TODAY = DAYS[-1]


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.setattr(srs, "PAUSE_S", 0)
    monkeypatch.delenv(srs.ENV, raising=False)
    monkeypatch.setattr(cor, "SPLIT_LOOK_S", 0.0)
    monkeypatch.setattr(cor, "_split", {"next": 0.0, "stamp": None, "by": {}})


def go(splits=None, **kw):
    return srs.run(time.time() + 60, today=TODAY, splits=lambda d: splits or {"SMU": EX.isoformat()}, **kw)


def closes(n=400):
    return {r[0]: r[4] for r in bs.get_bars("SMU", "D", n)}


def raw():
    with cor.raw_reads():
        return bs.get_bars("SMU", "D", 400)


def off(t, got):
    want = {b["t"]: b["c"] for b in t["D"]}
    return [k for k, c in got.items() if abs(c / want[k] - 1.0) > 1e-3]


def test_the_days_before_a_split_are_read_on_todays_scale_and_nothing_is_written(tk):
    t, _v = tk
    spoil(t, "D")
    before = raw()
    assert len(off(t, closes())) == 45
    assert go()["scaled"] == 1
    assert off(t, closes()) == [] and raw() == before
    want = {b["t"]: b for b in t["D"]}
    for r in bs.get_bars("SMU", "D", 400):
        assert r[2] == pytest.approx(want[r[0]]["h"], rel=1e-3) and r[5] == pytest.approx(want[r[0]]["v"], rel=1e-3)


def test_every_reader_of_the_store_gets_it_and_a_short_or_past_read_holds_no_jump(tk):
    t, _v = tk
    spoil(t, "D")
    go()
    for n in (3, 17, 22, 60):
        assert off(t, closes(n)) == []
    for cut in (DAYS[44], DAYS[30], DAYS[12]):                      # a read that ends inside the old days
        got = bs.get_bars_before("SMU", "D", 400, key(cut))
        assert off(t, {r[0]: r[4] for r in got}) == []


def test_a_day_rewritten_since_is_never_scaled_twice(tk):
    t, _v = tk
    spoil(t, "D")
    go()
    bs.put_bars("SMU", "D", [b for b in t["D"] if key(DAYS[38]) <= b["t"] < key(EX)])        # the nightly delta: the newest days
    assert off(t, closes()) == []
    bs.put_bars("SMU", "D", t["D"])                                 # the whole store repaired
    assert off(t, closes()) == []
    assert go()["ended"] == "done" and off(t, closes()) == []


def test_a_right_store_is_read_as_it_is(tk):
    t, _v = tk
    got = go()
    assert got["scaled"] == 0 and got["states"] == {"right": 1} and off(t, closes()) == []


def test_a_split_the_vendor_does_not_prove_changes_nothing_and_is_named(tk, monkeypatch):
    t, _v = tk
    spoil(t, "D")
    monkeypatch.setattr(sa, "_daily_plan", lambda *a: (_ for _ in ()).throw(ValueError("2 of the 45 rows agree")))
    assert go()["scaled"] == 0 and len(off(t, closes())) == 45
    assert "agree" in srs.status()["refused"]["SMU"]


def test_a_failed_read_keeps_what_was_proven_and_asks_again(tk):
    t, v = tk
    spoil(t, "D")
    go()
    v["fail"] = True
    st = srs._load()
    st["tickers"]["SMU"]["day"] = DAYS[0].isoformat()
    srs._save(st)
    got = go()
    assert got["states"] == {"failed": 1} and off(t, closes()) == []
    v["fail"] = False
    assert go()["states"] == {"scaled": 1}


def test_another_process_reads_the_file_and_the_switch_takes_it_away(tk, monkeypatch):
    t, _v = tk
    spoil(t, "D")
    go()
    monkeypatch.setattr(cor, "_split", {"next": 0.0, "stamp": None, "by": {}})        # a process that never ran the pass
    assert off(t, closes()) == []
    srs._path().write_text("{torn", encoding="utf-8")
    assert off(t, closes()) == []                                   # an unreadable file leaves what was read
    monkeypatch.setenv(srs.ENV, "0")
    assert go()["ended"] == "off" and len(off(t, closes())) == 45


def test_no_file_no_change_and_one_look_a_minute(tk, monkeypatch):
    t, _v = tk
    spoil(t, "D")
    monkeypatch.setattr(cor, "SPLIT_LOOK_S", 60.0)
    assert len(off(t, closes())) == 45
    go()
    assert len(off(t, closes())) == 45                              # the next look is not due
    cor._split["next"] = 0.0
    assert off(t, closes()) == []


def test_when_a_pass_runs(tk):
    at = lambda h, m=0, d=24: datetime(2026, 12, d, h, m, tzinfo=srs._ET)  # noqa: E731
    assert srs.due(at(14), 60) is None and srs.due(at(14), 700) == at(14).timestamp() + srs.CATCH_UP_S    # never ran
    srs._save({"tickers": {}, "last_at": at(14).timestamp(), "finished_at": 1.0})
    assert srs.due(at(14, 10), 700) is None and srs.due(at(16), 700) is None
    assert srs.due(at(1, 0, 25), 700) == at(2, 50, 25).timestamp() and srs.due(at(2, 50, 25), 700) is None
    srs._save({"tickers": {}, "last_at": at(1, 20, 25).timestamp(), "finished_at": 1.0, "night": "2026-12-25"})
    assert srs.due(at(2, 0, 25), 700) is None and srs.due(at(1, 0, 26), 700)
    srs._save({"tickers": {}, "last_at": at(14).timestamp()})       # the first pass ran out of time
    assert srs.due(at(14, 40), 700)


def test_it_runs_in_the_jobs_process(monkeypatch):
    from api.services import jobs_split as js
    monkeypatch.setenv(js.ENV_ON, "1")
    assert srs.JOB in js.moved() and js.starter(srs.JOB) is srs.start_in_jobs


def test_a_settled_ticker_is_not_asked_every_night(tk):
    st = {"tickers": {"A": {"ex": "2026-06-01", "state": "scaled", "day": "2026-11-20"},
                      "B": {"ex": TODAY.isoformat(), "state": "scaled", "day": DAYS[-2].isoformat()},
                      "C": {"ex": "2026-06-01", "state": "failed", "day": TODAY.isoformat()}}}
    named = {"A": "2026-06-01", "B": TODAY.isoformat(), "C": "2026-06-01", "D": "2026-07-01"}
    assert srs._wanted(st, named, TODAY) == ["B", "D", "C"]


def test_only_daily_rows_are_scaled(tk):
    t, _v = tk
    spoil(t, "D")
    spoil(t, "W")
    before = bs.get_bars("SMU", "W", 50)
    go()
    assert bs.get_bars("SMU", "W", 50) == before
