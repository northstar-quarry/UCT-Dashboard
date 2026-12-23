"""US:R5 / US:R10 had no 2026-12-03 while that day's up-4% / down-4% counts were stored (alerted daily)."""
import pytest

from api.services import breadth_daily_ohlc as store
from api.services import breadth_symbols as bs

DAYS = ["2026-11-24", "2026-11-25", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]
UP = [500, 600, 700, 871, 949, 751, 606, 351]
DN = [300, 310, 320, 451, 407, 439, 629, 981]


@pytest.fixture
def stored(monkeypatch):
    rows = {"up_4pct_today": dict(zip(DAYS, map(float, UP))), "down_4pct_today": dict(zip(DAYS, map(float, DN))),
            "ratio_5day": {"2026-12-01": 2.03, "2026-12-02": 2.01, "2026-12-04": 1.21}}
    asked = []

    def history(metric, universe=None, with_source=False, **_):
        asked.append(universe)
        return {d: {"o": v, "h": v, "l": v, "c": v} for d, v in rows.get(metric, {}).items() if v is not None}
    monkeypatch.setattr(store, "history", history)
    monkeypatch.setattr(store, "begin_read_check", lambda: None)
    monkeypatch.setattr(store, "read_failed", lambda: False)
    return rows, asked


def _served(universe="us"):
    return {b["t"]: b["c"] for b in bs._build_breadth_series("US:R5", "ratio_5day", universe)}


def test_the_missing_session_is_derived_from_its_own_counts(stored):
    got = _served()
    assert got["2026-12-03"] == round(sum(UP[2:7]) / sum(DN[2:7]), 2)
    assert got["2026-12-02"] == 2.01 and got["2026-12-04"] == 1.21       # a stored value is never replaced
    assert set(stored[1]) == {"us"}                                       # its own universe's counts only


def test_nothing_is_added_outside_the_stored_history(stored):
    stored[0]["ratio_5day"].pop("2026-12-04")
    assert max(_served()) == "2026-12-02"                                 # not yet produced is not a gap
    assert min(_served()) == "2026-12-01"


@pytest.mark.parametrize("metric", ["up_4pct_today", "down_4pct_today"])
def test_an_incomplete_window_stays_blank(stored, metric):
    stored[0][metric]["2026-11-30"] = None
    assert "2026-12-03" not in _served()
