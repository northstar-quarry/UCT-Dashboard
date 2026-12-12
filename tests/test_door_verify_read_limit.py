"""⭐⭐ (2026-12-12, fix lane G; found by the picture lane on R07a) ONE SLOW READ DOES NOT HOLD THE SELF-CHECK.

A JavaScript build that reads a screener field waited on its store with no limit of its own: 15 s of the member's turn, then the
check's ceiling, and the build went out unchecked (0.2 s without that read). Synthetic reads, no store, no network."""
import threading
import time

import pytest

from api.services import door_self_verify as dsv
from tests.test_door_verify_every_lane import _bars

DATA = ("indicator({ name: 'x', pane: 'own', data: ['SCR:X'], inputs: {}, outputs: { y: { type: 'line' } }, "
        "compute: function(bar) { return { y: bar.data('SCR:X') } } })")
CHART = {"sym": "AAPL", "tf": "D"}


@pytest.fixture(autouse=True)
def bars(monkeypatch):
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(_bars(260)))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(_bars(min(cap, 600))))


def _supplied(monkeypatch, read):
    monkeypatch.setattr(dsv, "js_supply", lambda source, sym, tf: lambda rows: {"data_columns": {"SCR:X": read(rows)}})


def test_A_SLOW_READ_ENDS_AT_THE_LIMIT_and_is_a_named_skip(monkeypatch):
    monkeypatch.setattr(dsv, "LOOKUP_LIMIT_S", 0.3)
    go = threading.Event()
    _supplied(monkeypatch, lambda rows: go.wait(20) and [1.0] * len(rows))
    began = time.monotonic()
    v = dsv.verify_js(DATA, "plot it", CHART)
    go.set()
    assert not v.ran and v.skipped == "supply-missing" and time.monotonic() - began < 3


def test_THE_LIMIT_IS_ONE_over_every_run_of_the_check(monkeypatch):
    asked = []
    supply = dsv.within_limit(lambda rows: (asked.append(1), time.sleep(0.2), {})[-1], limit=0.3)
    supply([])
    with pytest.raises(dsv.ReadsLate):
        supply([])
    with pytest.raises(dsv.ReadsLate):
        supply([])
    assert len(asked) == 2 and supply.late()             # nothing is asked after the limit


def test_A_READ_ASKED_WHILE_THE_SCRIPT_RUNS_is_limited_too(monkeypatch):
    monkeypatch.setattr(dsv, "LOOKUP_LIMIT_S", 0.3)
    go = threading.Event()
    src = ("indicator({ name: 'x', pane: 'own', timeframes: ['W'], inputs: {}, outputs: { y: { type: 'line' } }, "
           "compute: function(bar) { return { y: bar.tf('W', 'close') } } })")
    monkeypatch.setattr(dsv, "js_supply", lambda source, sym, tf: lambda rows: {
        "reads": {"symbols": [], "timeframes": ["W"], "read": lambda key: go.wait(20) and {"v": [1.0] * len(rows)}}})
    v = dsv.verify_js(src, "plot it", CHART)
    go.set()
    assert not v.ran and v.skipped == "supply-missing"


def test_CONTROL_a_quick_read_is_checked_and_a_failing_one_is_not_called_late(monkeypatch):
    _supplied(monkeypatch, lambda rows: [float(i) for i in range(len(rows))])
    v = dsv.verify_js(DATA, "plot it", CHART)
    assert v.ran and not v.skipped and v.facts["lines"] == 1

    def broken(rows):
        raise KeyError("gone")
    with pytest.raises(KeyError):
        dsv.within_limit(broken)([])
