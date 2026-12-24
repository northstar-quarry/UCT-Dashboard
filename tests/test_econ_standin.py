"""FRED's copy of an agency's number, beside it, only while the agency's own is behind (invented values)."""
from __future__ import annotations

import pytest

from api.services import econ_standin as X
from api.services import fred_series

COLS = 6      # publish.VINTAGE_COLUMNS: ps, pe, t, v, pit, r
LATE = {"state": "VALIDATION_FAILED", "latest_period": "2026-12-09", "expected_period": "2026-12-22"}
ROWS = [["2026-12-09", "2026-12-09", 100, 3.89, "U", 1], ["2026-12-10", "2026-12-10", 110, 4.10, "U", 2],
        ["2026-12-10", "2026-12-10", 115, 4.14, "U", 3], ["2026-12-11", "2026-12-11", 120, 4.14, "U", 4],
        ["2026-12-12", "2026-12-12", 121, 4.14, "U", 5], ["2026-12-14", "2026-12-14", 130, None, "U", 6]]
HELD = [[90, 3.89, "2026-12-08", "2026-12-08", "U"], [100, 3.89, "2026-12-09", "2026-12-09", "U"]]


@pytest.fixture
def fred(monkeypatch):
    calls = []
    monkeypatch.setattr(fred_series, "licence_refusal", lambda sid: None)
    monkeypatch.setattr(fred_series, "read_doc", lambda sid: calls.append(sid) or {"rows": ROWS, "meta": {"notice": "N"}})
    return calls


def test_a_late_rate_gets_freds_newest_business_days(fred):
    got = X.standin("USEFFR", HELD, LATE, 3)
    assert got["id"] == "DFF" and got["notice"] == "N" and "St. Louis" in got["source"]
    # each period's newest vintage, no weekend copy, no empty reading
    assert [(p[2], p[1]) for p in got["points"]] == [("2026-12-09", 3.89), ("2026-12-10", 4.14), ("2026-12-11", 4.14)]


def test_nothing_stands_in_for_a_series_that_is_not_behind(fred):
    assert X.standin("USEFFR", HELD, {**LATE, "state": "CURRENT"}, 3) is None
    assert X.standin("USEFFR", HELD, {**LATE, "latest_period": "2026-12-22"}, 3) is None      # only a revision was refused
    assert X.standin("USEFFR", HELD, None, 3) is None
    assert X.standin("USCPI", HELD, LATE, 3) is None
    assert fred == []


def test_an_older_copy_or_no_copy_or_no_licence_is_no_standin(fred, monkeypatch):
    newer = HELD + [[140, 4.14, "2026-12-15", "2026-12-15", "U"]]
    assert X.standin("USEFFR", newer, LATE, 3) is None
    monkeypatch.setattr(fred_series, "read_doc", lambda sid: None)
    assert X.standin("USEFFR", HELD, LATE, 3) is None
    monkeypatch.setattr(fred_series, "licence_refusal", lambda sid: "not cleared")
    assert X.standin("USEFFR", HELD, LATE, 3) is None


def test_every_standin_is_a_series_the_service_reads():
    from api.services.econ import fred as F, registry
    held = set(F.SERIES) | set(F.BACKUPS)
    names = {e["symbol"] for e in registry.load_registry()}
    assert set(X.STANDINS.values()) <= held and set(X.STANDINS) <= names
    assert not set(F.BACKUPS) & set(F.SERIES)
