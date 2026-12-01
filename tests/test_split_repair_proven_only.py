"""The store's split repair writes ONLY a vendor-proven plan, and never twice (2026-12-01).

Measured on bars-api: the serve hand-off (`bars_sanitize._schedule_store_repair`) planned from the declared splits with
no vendor proof and, re-run over an already-repaired series, wrote again, so a factor COMPOUNDED (NVDA M 2008-01 x1.5
twice, AUOTY M 0.8 twice, HPE M). Synthetic stores; invented prices.
"""
from __future__ import annotations

import pytest

from api.services import bars_sanitize as san
from api.services import bars_split_repair as bsr
from api.services import bars_sqlite as bs
from api.services import split_repair_sweep as srs
from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- fixture
from tests.test_split_repair_sweep import _closes, _days, _raw, _store, _truth, _vendor, leader  # noqa: F401


def _log_rows(tk):
    try:
        return bs._conn().execute("SELECT COUNT(*) FROM split_repair_log WHERE ticker=?", (tk,)).fetchone()[0]
    except Exception:  # noqa: BLE001 - no table yet: nothing logged
        return 0


@pytest.fixture
def raw_series(store):
    days = _days(120)
    truth = _truth(days)
    split = days[90].isoformat()
    _store("QUAL", _raw(truth, split, 4.0))
    return truth, split


def test_an_unproven_plan_is_never_written(raw_series):
    _truth_, split = raw_series
    before = _closes("QUAL")
    s = bsr.repair_ticker("QUAL", "D", splits=[(split, 4.0)], apply=True)
    assert s["changed"] > 80                               # it still DETECTS
    assert s["written"] == 0 and s["applied"] is False and s["skipped"] == "unproven-plan"
    assert _closes("QUAL") == before and _log_rows("QUAL") == 0


def test_the_serve_hand_off_never_asks_for_a_write(raw_series, monkeypatch):
    _truth_, split = raw_series
    calls = []
    real = bsr.repair_ticker

    def spy(*a, **k):
        calls.append(k.get("apply"))
        return real(*a, **k)

    monkeypatch.setattr(bsr, "repair_ticker", spy)
    monkeypatch.setattr(san, "_meta_cached", lambda t: {"ipo": None, "splits": [(split, 4.0)]})

    class _Now:
        def submit(self, fn):
            fn()

    monkeypatch.setattr(san, "_warm_pool", _Now())
    before = _closes("QUAL")
    san._schedule_store_repair("QUAL", "D")
    assert calls == [False]
    assert _closes("QUAL") == before and _log_rows("QUAL") == 0


def test_the_proven_sweep_writes_once_and_a_second_run_writes_nothing(raw_series, leader):
    truth, split = raw_series
    one = lambda s: srs.plan_symbol(s, splits=[(split, 4.0)], vendor=_vendor(truth))
    first = srs.run(["QUAL"], plan_one=one)
    assert first["written"] and _log_rows("QUAL") >= 1     # the control: the proven path writes
    after_first, logged = _closes("QUAL"), _log_rows("QUAL")
    second = srs.run(["QUAL"], plan_one=one)
    assert all(w.split(":")[2] == "0" for w in second["written"])
    assert _closes("QUAL") == after_first and _log_rows("QUAL") == logged
    # and the hand-off over the repaired series, with the same declared split, changes nothing either
    assert bsr.repair_ticker("QUAL", "D", splits=[(split, 4.0)], apply=True)["written"] == 0
    assert _closes("QUAL") == after_first
