"""The stored W/M backlog finalizer (2026-11-30): plan the completed periods the overlay would rewrite, write only an
approved digest through the overlay's undo-logged write. Synthetic data."""
from datetime import date

import pytest

from api.services import bars_fetch, bars_sqlite, wm_finalize as wf
from tests.test_bars_wm_completed_periods import _partialize
from tests.test_bars_wm_from_live_daily import _seed_through, clock, store  # noqa: F401

FRI = date(2026, 11, 27)


@pytest.fixture
def leader(monkeypatch):
    import api.services.bars_api_roles as roles
    monkeypatch.setattr(roles, "leader_only", lambda *a, **k: None)


def test_the_plan_lists_the_frozen_completed_weeks_and_only_an_approved_digest_is_written(store, monkeypatch, clock,
                                                                                        leader):
    clock(2026, 11, 28, 12, 0)
    daily, derived, stored = _seed_through("W", FRI, monkeypatch)
    want = {int(p["t"].replace("-", "")): p for p in derived}
    for key in (20261113, 20261120):
        _partialize("AAA", "W", key)
    p = wf.plan_symbol("AAA")
    assert [r[0] for r in p["tfs"]["W"]] == [20261113, 20261120] and p["digest"]
    before = {r[0]: r for r in bars_sqlite.get_bars("AAA", "W", 400)}
    assert wf.run(["AAA"], ["0" * 16])["written"] == []
    assert {r[0]: r for r in bars_sqlite.get_bars("AAA", "W", 400)} == before
    out = wf.run(["AAA"], [p["digest"]])
    assert out["written"] and out["written"][0].startswith("AAA:W:2:")
    now = {r[0]: r for r in bars_sqlite.get_bars("AAA", "W", 400)}
    for key in (20261113, 20261120):
        assert now[key][4] == pytest.approx(want[key]["c"]) and now[key][5] == want[key]["v"]
    assert bars_fetch.wm_undo("AAA", "W")["restored"] == 2
    assert {r[0]: r for r in bars_sqlite.get_bars("AAA", "W", 400)} == before


def test_an_up_to_date_symbol_plans_nothing(store, monkeypatch, clock, leader):
    clock(2026, 11, 28, 12, 0)
    _seed_through("W", FRI, monkeypatch)
    assert "digest" not in wf.plan_symbol("AAA")
