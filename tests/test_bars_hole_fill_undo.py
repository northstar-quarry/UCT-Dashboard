"""AN UNDO BY NAME, ASKED FOR BY A SETTING (BARS_HOLE_FILL_UNDO=<run>:TICKER,TICKER[;<run>:...]; api/services/
bars_hole_fill.py `undo_named`, bars_gap_sweep.py `_loop`): bars-api's leader does it once, at its start, before the
stage of the same start works on anything, and a slip of the pen never undoes more than is named. And the undo itself:
a bar that only the packs' adoption touched since is taken back too, and one series is in memory at a time.
Synthetic store, fake provider."""
from __future__ import annotations

import json
import logging
import threading
import time

import pytest

from api.services import bars_api_roles, bars_fetch, bars_gap_sweep as gs, bars_hole_fill as hf, bars_sqlite
from api.services import pack_reconcile as pr, proven_span_store as pss
from tests.test_bars_gap_sweep import MAIN, SAT, armed  # noqa: F401 -- fixture + helpers
from tests.test_bars_hole_fill import AFTER_MARCH, _Vendor, _cut, _gap_rows, _held, _logged, _stored
from tests.test_bars_no_splice import store  # noqa: F401 -- fixture

NEW = len(_gap_rows())


@pytest.fixture
def filled(armed, monkeypatch):  # noqa: F811
    """AAA and BBB were filled by run `one`, CCC by run `two`: {ticker: its rows before}."""
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows()))
    before = {}
    for t, run in (("AAA", "one"), ("BBB", "one"), ("CCC", "two")):
        old, new = _held(t, quiet=(AFTER_MARCH,))
        before[t] = _stored(t)
        assert hf.run_job(t, "60", old[-1]["t"], new[0]["t"], run=run)["proved"] == 1
    yield before
    bars_fetch.set_background_caller(False)                 # (`_loop` marks its thread; here it is the test's own)


class _Over(BaseException):
    """The process ends."""


def _start(monkeypatch, value, looks=1, sweep="1", run="three", undo=None):
    """bars-api starts with BARS_HOLE_FILL_UNDO=`value`: the thread's own loop, until it has slept `looks` times. What
    it did, in order."""
    did, slept, real_undo, real_step = [], [], undo or hf.undo, gs.step

    class _Clock:
        def __getattr__(self, name):
            return getattr(time, name)

        def sleep(self, s):
            if len(slept) == looks:
                raise _Over
            slept.append(s)
            did.append("look")
    with monkeypatch.context() as m:
        m.setenv("BARS_GAP_SWEEP", sweep)
        m.setenv("BARS_GAP_SWEEP_RUN", run)
        if value is None:
            m.delenv(hf.UNDO_ENV, raising=False)
        else:
            m.setenv(hf.UNDO_ENV, value)
        m.setattr(hf, "undo", lambda r, syms=(): did.append((r, list(syms))) or real_undo(r, syms))
        m.setattr(gs, "step", lambda: did.append("sweep") or real_step(SAT, main=MAIN, sleep=lambda s: None))
        m.setattr(gs, "time", _Clock())
        try:
            gs._loop()
            did.append("ended")
        except _Over:
            pass
    return did


def _said(caplog):
    """The lines of undos by name: [(their words, their json)]."""
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("[hole-fill] undo by name")]
    return [(x[:x.index(": {")], json.loads(x[x.index("{"):])) for x in lines]


# ---- N: by name -----------------------------------------------------------------------------------------------------

def test_N1_the_named_are_taken_back_first_and_the_stage_of_the_same_start_leaves_them_out(filled, monkeypatch, caplog):
    whole = _cut("BBB")
    with caplog.at_level(logging.WARNING):
        did = _start(monkeypatch, "one:aaa")
    assert did == [("one", ["AAA"]), "look", "sweep"], "the undo before the first look, which is five minutes later"
    assert _stored("AAA") == filled["AAA"] and _cut("AAA") < whole, "its rows and its proof are gone"
    assert _cut("BBB") == whole == _cut("CCC"), "nobody else's"
    st = gs.load_state()
    assert st["run"] == "three" and st["done"] and st["tfs"]["60"]["refused"] == {"undone": 1}
    assert st["calls_day"] == 0 and _logged("hole_fill_rows", "three") == [], "the stage did not fill it again"
    assert _said(caplog) == [("[hole-fill] undo by name", {
        "undone": {"one": {"tickers": ["AAA"], "spans": 1, "rows": NEW, "kept": 0, "not_forgotten": 0}},
        "before": {}, "not_undone": {}, "stays_out": ["AAA"]})]


def test_N2_a_later_start_with_the_same_value_does_nothing_and_says_so(filled, monkeypatch, caplog):
    _start(monkeypatch, "one:AAA")
    late = {"t": _gap_rows()[0]["t"], "o": 9.0, "h": 9.0, "l": 9.0, "c": 9.0, "v": 9}
    bars_sqlite.put_bars("AAA", "60", [late])
    now = _stored("AAA")
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        assert _start(monkeypatch, "one:AAA", run="four") == ["look", "sweep"]
    assert _said(caplog) == [("[hole-fill] undo by name, nothing done", {
        "undone": {}, "before": {"one": ["AAA"]}, "not_undone": {}, "stays_out": ["AAA"]})] and _stored("AAA") == now
    caplog.clear()
    with caplog.at_level(logging.WARNING):                 # the list grew: the new names alone
        assert _start(monkeypatch, "one:AAA,BBB;two:CCC", run="five")[:2] == [("one", ["BBB"]), ("two", ["CCC"])]
    (_words, line), = _said(caplog)
    assert line["before"] == {"one": ["AAA"]} and sorted(line["undone"]) == ["one", "two"]
    assert _stored("BBB") == filled["BBB"] and _stored("CCC") == filled["CCC"] and _stored("AAA") == now


@pytest.mark.parametrize("text, plan, no", [
    ("w1:AAA,BBB", {"w1": ["AAA", "BBB"]}, {}),
    (" w1 : aaa , BBB,AAA ; w2:CCC; ", {"w1": ["AAA", "BBB"], "w2": ["CCC"]}, {}),
    ("w1:AAA;w1:BBB,AAA", {"w1": ["AAA", "BBB"]}, {}),
    ("w1:", {}, {"w1:": "no ticker is named"}),
    ("w1:, ,;;", {}, {"w1:, ,": "no ticker is named"}),
    ("w1", {}, {"w1": "no run is named"}),
    (":AAA", {}, {":AAA": "no run is named"}),
    ("AAA,BBB;w1:CCC", {"w1": ["CCC"]}, {"AAA,BBB": "no run is named"}),
    ("ALL", {}, {"ALL": "no run is named"}),
    ("all:AAA", {}, {"all:AAA": "ALL is not a run"}),
    ("ALL:ALL", {}, {"ALL:ALL": "ALL is not a run"}),
    ("w1:all", {}, {"w1:ALL": "ALL is not a ticker here"}),
    ("w1:AAA,ALL", {"w1": ["AAA"]}, {"w1:ALL": "ALL is not a ticker here"}),
])
def test_N3_how_the_setting_is_read(text, plan, no):
    assert hf.undo_plan(text) == (plan, no)


@pytest.mark.parametrize("value, no", [
    ("one:", {"one:": "no ticker is named"}),
    ("one", {"one": "no run is named"}),
    ("one:ALL", {"one:ALL": "ALL is not a ticker here"}),
    ("ALL", {"ALL": "no run is named"}),
    ("ALL:AAA", {"ALL:AAA": "ALL is not a run"}),
    ("oen:AAA,BBB", {"oen:AAA,BBB": "no such run"}),
    ("one:AAAA", {"one:AAAA": "the run never wrote it"}),
    ("one:CCC,XYZ", {"one:CCC": "the run never wrote it", "one:XYZ": "the run never wrote it"}),
    ("one:AAA BBB", {"one:AAA BBB": "the run never wrote it"}),
])
def test_N4_a_slip_of_the_pen_undoes_nothing_and_is_named(filled, monkeypatch, caplog, value, no):
    now = {t: _stored(t) for t in filled}
    with caplog.at_level(logging.WARNING):
        assert _start(monkeypatch, value) == ["look", "sweep"], "the undo is not even called"
    assert _said(caplog) == [("[hole-fill] undo by name, nothing done", {
        "undone": {}, "before": {}, "not_undone": no, "stays_out": []})]
    assert {t: _stored(t) for t in filled} == now and hf.stays_out() == {}, "nor is anybody kept out of the stage"


def test_N5_a_slip_beside_a_right_name_does_not_hold_the_right_one_up(filled, monkeypatch, caplog):
    with caplog.at_level(logging.WARNING):
        did = _start(monkeypatch, "one:AAA,AAAA,ALL;oen:BBB;two")
    assert did[0] == ("one", ["AAA"]) and _stored("AAA") == filled["AAA"] and _cut("BBB") == _cut("CCC")
    (_words, line), = _said(caplog)
    assert line["not_undone"] == {"one:AAAA": "the run never wrote it", "one:ALL": "ALL is not a ticker here",
                                  "oen:BBB": "no such run", "two": "no run is named"} and line["stays_out"] == ["AAA"]


def test_N6_before_anything_was_ever_filled_no_run_is_known(armed, monkeypatch, caplog):  # noqa: F811
    with caplog.at_level(logging.WARNING):
        assert _start(monkeypatch, "one:AAA") == ["look", "sweep"]
    assert _said(caplog)[0][1]["not_undone"] == {"one:AAA": "no such run"} and hf.stays_out() == {}
    bars_fetch.set_background_caller(False)


@pytest.mark.parametrize("value", [None, "", "  ", "0", "off", "none"])
def test_N7_nothing_asked_for_is_nothing_at_all(filled, monkeypatch, caplog, value):
    with caplog.at_level(logging.WARNING):
        assert _start(monkeypatch, value) == ["look", "sweep"]
        assert hf.undo_named() is None
    assert _said(caplog) == [] and hf.stays_out() == {}


def test_N8_with_the_sweep_off_the_thread_starts_for_the_undo_alone_and_ends(filled, monkeypatch):
    made = []

    class _T:
        def __init__(self, target=None, daemon=None, name=None):
            made.append(name)

        def start(self):
            made.append("started")
    monkeypatch.setattr(threading, "Thread", _T)
    monkeypatch.setenv("BARS_GAP_SWEEP", "0")
    for value, starts in ((None, False), ("0", False), ("one:AAA", True)):
        monkeypatch.setattr(gs, "_started", threading.Event())
        if value is None:
            monkeypatch.delenv(hf.UNDO_ENV, raising=False)
        else:
            monkeypatch.setenv(hf.UNDO_ENV, value)
        assert gs.start() is starts, value
    assert made == ["bars-gap-sweep", "started"]
    assert _start(monkeypatch, "one:AAA", sweep="0") == [("one", ["AAA"]), "ended"] and _stored("AAA") == filled["AAA"]


def test_N9_an_undo_that_fails_holds_the_stage_back_until_it_went_through(filled, monkeypatch, caplog):
    left = [1]

    def undo(run, syms, real=hf.undo):
        if left:
            raise RuntimeError(f"the store is locked {left.pop()}")
        return real(run, syms)
    with caplog.at_level(logging.WARNING):
        did = _start(monkeypatch, "one:AAA", looks=2, undo=undo)
    assert did == [("one", ["AAA"]), "look", ("one", ["AAA"]), "look", "sweep"], "no sweep at the first look"
    assert _stored("AAA") == filled["AAA"] and gs.load_state()["tfs"]["60"]["refused"] == {"undone": 1}
    assert any("nothing is swept before it goes through" in r.getMessage() for r in caplog.records)


def test_N10_a_proof_the_store_would_not_take_back_is_tried_again_by_the_next_start(filled, monkeypatch, caplog):
    with monkeypatch.context() as m, caplog.at_level(logging.WARNING):
        m.setattr(pss, "forget", lambda *a, **k: None)
        assert _start(monkeypatch, "one:AAA")[0] == ("one", ["AAA"])
    assert _said(caplog)[0][1]["undone"]["one"]["not_forgotten"] == 1
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        assert _start(monkeypatch, "one:AAA", run="four")[0] == ("one", ["AAA"])
    assert _said(caplog)[0][1]["undone"] == {"one": {"tickers": ["AAA"], "spans": 1, "rows": 0, "kept": 0,
                                                     "not_forgotten": 0}}
    assert _start(monkeypatch, "one:AAA", run="five") == ["look", "sweep"]


@pytest.mark.parametrize("env, role", [("1", "follower"), ("0", "solo")])
def test_N11_only_bars_apis_leader_undoes(filled, monkeypatch, caplog, env, role):
    monkeypatch.setenv("BARS_API_ENABLED", env)
    monkeypatch.setattr(bars_api_roles, "_role", role)
    with caplog.at_level(logging.WARNING):
        assert _start(monkeypatch, "one:AAA", sweep="0") == ["ended"]
    assert _said(caplog) == [] and _stored("AAA") != filled["AAA"]


def test_N12_a_record_that_cannot_be_written_costs_a_second_look_and_no_row(filled, monkeypatch, tmp_path, caplog):
    (tmp_path / hf._UNDO_FILE).mkdir()                      # (a folder in the place of the file)
    with caplog.at_level(logging.WARNING):
        assert _start(monkeypatch, "one:AAA")[0] == ("one", ["AAA"])
        assert _start(monkeypatch, "one:AAA", run="four")[0] == ("one", ["AAA"])
    assert any("not written down" in r.getMessage() for r in caplog.records)
    assert [x["undone"]["one"]["rows"] for _w, x in _said(caplog)] == [NEW, 0] and _stored("AAA") == filled["AAA"]


# ---- A: the undo itself ---------------------------------------------------------------------------------------------

def _adopt(sym, keys, volume):
    """The packs' adoption over the stored bars at `keys` (`pack_reconcile`'s own writer and log)."""
    held = _stored(sym)
    pr._adopt_undo_prepare(time.time())
    pr._adopt_write(sym, "60", {k: (k, *held[k]) for k in keys}, [[k, *held[k][:4], volume] for k in keys],
                    time.time(), "night")


def test_A1_a_bar_only_the_adoption_touched_since_is_taken_back_and_no_other(filled, monkeypatch):
    k = [b["t"] for b in _gap_rows()]
    _adopt("AAA", k[:6], 111.0)
    _adopt("AAA", k[:2], 222.0)                             # a second night
    with monkeypatch.context() as m:                        # a night killed between its log and its write
        m.setattr(bars_sqlite, "put_bars", lambda *a, **kw: (_ for _ in ()).throw(RuntimeError("killed")))
        with pytest.raises(RuntimeError):
            _adopt("AAA", k[2:4], 333.0)
    _adopt("AAA", k[2:3], 444.0)                            # and the night after it
    held = _stored("AAA")
    assert [held[x][4] for x in k[:7]] == [222.0, 222.0, 444.0, 111.0, 111.0, 111.0, _gap_rows()[6]["v"]]
    theirs = {"o": 7.0, "h": 7.0, "l": 7.0, "c": 7.0, "v": 77}
    bars_sqlite.put_bars("AAA", "60", [{"t": k[5], **theirs}, {"t": k[7], **theirs}])     # somebody else wrote since
    out = hf.undo("one", ["AAA"])
    assert (out["rows"], out["kept"]) == (NEW - 2, 2)
    assert set(_stored("AAA")) - set(filled["AAA"]) == {k[5], k[7]}
    assert all(_stored("AAA")[t] == v for t, v in filled["AAA"].items())


def test_A2_an_adoption_of_a_bar_that_stood_before_is_none_of_the_undos_business(filled):
    old = min(filled["BBB"])
    _adopt("BBB", [old], 5.0)
    hf.undo("one", ["BBB"])
    assert _stored("BBB")[old][4] == 5.0 and set(_stored("BBB")) == set(filled["BBB"])


def test_A3_one_series_is_in_memory_at_a_time(filled):
    seen, c = [], bars_sqlite._conn()
    c.set_trace_callback(seen.append)
    try:
        assert hf.undo("one")["rows"] == 2 * NEW
    finally:
        c.set_trace_callback(None)
    loads = [q for q in seen if "hole_fill_rows" in q and "o, h, l" in q and q.lstrip().startswith("SELECT")]
    assert len(loads) == 2 and all("AND ticker=" in q for q in loads)
    assert _cut("CCC") > _cut("AAA"), "the other run's stands"


def test_A5_a_stretch_two_runs_have_read_comes_back_to_what_stood_before_both(armed, monkeypatch):  # noqa: F811
    """`undo(None, [name])`: every run of the series, the newest proof first, each down to what it was laid over. Run `one`
    could prove the newer part of the stretch only (a hole before it), run `two` the rest, up to it. The first run's proof
    was among what stood for the second, and is itself taken back: written down again at the end it would call a gap proven
    whose rows are gone."""
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows()))
    old, new = _held("TWICE", quiet=(AFTER_MARCH,))
    stood = (old[0]["t"], _gap_rows()[10]["t"])             # a proof from before both: it reaches into the gap
    bars_fetch.note_provider_span("TWICE", "60", *stood)
    before, part = _stored("TWICE"), _gap_rows()[40:]
    hf._log_rows(bars_fetch, "one", "TWICE", "60", part)     # what `_fill` writes, in its order
    with bars_fetch._provider_write(time.time()):
        bars_fetch._put_bars_bounded("TWICE", "60", part, date_tf=False, on_conflict="ignore")
    hf._log_span(bars_fetch, "one", "TWICE", "60", part[0]["t"], new[0]["t"])
    bars_fetch.note_provider_span("TWICE", "60", part[0]["t"], new[0]["t"])
    assert _cut("TWICE") == NEW - 40 + len(new), "CONTROL: the newer part"
    got = hf.run_job("TWICE", "60", old[-1]["t"], part[0]["t"], run="two")
    assert (got["proved"], got["new_rows"]) == (1, 40) and _cut("TWICE") == len(old) + NEW + len(new), "CONTROL: all of it"
    out = hf.undo(None, ["TWICE"])
    assert (out["spans"], out["rows"], out["kept"], out["not_forgotten"]) == (2, NEW, 0, 0)
    assert _stored("TWICE") == before and _cut("TWICE") == len(new)
    assert bars_fetch.proven_spans("TWICE", "60") == [stood]


def test_A4_a_job_that_waited_for_the_vendor_writes_nothing_behind_the_undo(filled, monkeypatch):
    old, new = _held("RACE", quiet=(AFTER_MARCH,))
    before, vendor = _stored("RACE"), _Vendor(_gap_rows())

    def slow(*a, **k):
        hf.undo("one", ["RACE"])                            # asked for while the answer is on its way
        return vendor(*a, **k)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", slow)
    got = hf.run_job("RACE", "60", old[-1]["t"], new[0]["t"], run="two")
    assert (got["rounds"], got["new_rows"], got["proved"], got["why"]) == (1, 0, 0, "undone")
    assert _stored("RACE") == before and bars_fetch.proven_spans("RACE", "60") == []
    assert all(r[1] != "RACE" for r in _logged("hole_fill_rows") + _logged("hole_fill_spans"))
