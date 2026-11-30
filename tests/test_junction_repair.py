"""Junction wick repair (2026-11-30): a mixed-basis extreme replaced by the vendor's adjusted h/l, a close mismatch
refused, the undo restores, a row changed since is left; only an approved digest is written. Synthetic; invented."""
from __future__ import annotations

import random

import pytest

from api.services import bars_sqlite as bs
from api.services import junction_repair as jr
from tests.test_intraday_split_heal_basis import _grid, _sessions, _truth, store  # noqa: F401


@pytest.fixture
def series(store, monkeypatch):
    import api.services.bars_api_roles as roles
    monkeypatch.setattr(roles, "leader_only", lambda *a, **k: None)
    days = _sessions(6)
    truth = _truth(random.Random(3), _grid("5", days))
    i, j = 100, 200
    stored = [dict(b) for b in truth]
    stored[i]["h"] = truth[i]["h"] * 8.0                              # SNDK's shape: the raw high on an adjusted bar
    stored[j]["l"] = truth[j]["l"] / 10.0                             # SXTC's shape: the raw low
    stored[j]["c"] = truth[j]["c"] * 1.02                             # ...but its close does NOT match the vendor
    stored[j]["h"] = max(stored[j]["h"], stored[j]["c"])
    bs.put_bars("JNC", "5", stored)
    by = {b["t"]: b for b in truth}
    vendor = lambda sym, tf, d: {t: b for t, b in by.items() if jr._day(t) == d}
    return truth, i, j, vendor


def _row(t):
    return {r[0]: r for r in bs.get_bars("JNC", "5", 10 ** 6)}[t]


def test_a_mixed_basis_wick_is_replaced_and_a_close_mismatch_refused(series):
    truth, i, j, vendor = series
    p = jr.plan_series("JNC", "5", vendor=vendor)
    assert [r[0] for r in p["rows"]] == [truth[i]["t"]]
    assert p["refused"] == [[truth[j]["t"], "close-mismatch"]]
    r = jr.apply_series("JNC", "5", p)
    assert r["rows"] == 1
    got = _row(truth[i]["t"])
    assert got[2] == pytest.approx(truth[i]["h"]) and got[1] == truth[i]["o"] and got[4] == truth[i]["c"]
    assert _row(truth[j]["t"])[3] == pytest.approx(truth[j]["l"] / 10.0)   # refused: untouched


def test_the_undo_restores_and_leaves_a_row_changed_since(series):
    truth, i, j, vendor = series
    before = _row(truth[i]["t"])
    jr.apply_series("JNC", "5", jr.plan_series("JNC", "5", vendor=vendor))
    assert jr.undo("JNC", "5")["restored"] == 1
    assert _row(truth[i]["t"]) == before
    # again, then a later write to that row: the undo leaves it
    jr.apply_series("JNC", "5", jr.plan_series("JNC", "5", vendor=vendor))
    bs.put_bars("JNC", "5", [dict(truth[i], h=truth[i]["h"] * 1.001)])
    u = jr.undo("JNC", "5")
    assert u["restored"] == 0 and u["skipped"] == 1
    assert _row(truth[i]["t"])[2] == pytest.approx(truth[i]["h"] * 1.001)


def test_a_row_changed_after_the_plan_is_not_written(series):
    truth, i, j, vendor = series
    p = jr.plan_series("JNC", "5", vendor=vendor)
    p["rev"] = bs.series_meta("JNC", "5")["rev"]
    bs._conn().execute("UPDATE ohlcv SET h = h * 1.0001 WHERE ticker='JNC' AND tf='5' AND ts=?", (truth[i]["t"],))
    bs._conn().commit()
    r = jr.apply_series("JNC", "5", p)
    assert r["rows"] == 0 and r["skipped"] == 1


def test_only_an_approved_digest_is_written(series):
    truth, i, j, vendor = series
    one = lambda s: jr.plan_symbol(s, vendor=vendor, tfs=("5",))
    d = one("JNC")["tfs"]["5"]["digest"]
    assert jr.run(["JNC"], ["0" * 16], plan_one=one)["written"] == []
    assert _row(truth[i]["t"])[2] == pytest.approx(truth[i]["h"] * 8.0)
    out = jr.run(["JNC"], [d], plan_one=one)
    assert len(out["written"]) == 1 and _row(truth[i]["t"])[2] == pytest.approx(truth[i]["h"])
