"""A quarter whose figures change after they were first shown says so (earnings_first)."""
from __future__ import annotations

from datetime import date

import pytest

from api.services import earnings_first as ef
from api.services import fundamentals_snapshot_store as store


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))


def q(end="2026-09-30", **over):
    return {"period_end": end, "reported": True, "eps_actual": 1.73, "eps_gaap": 1.70,
            "revenue_actual": 320_937_000, **over}


D1, D2 = date(2026, 10, 22), date(2026, 11, 30)


def test_the_first_figures_are_kept_and_an_unchanged_quarter_is_not_marked():
    qs = [q()]
    ef.note("X", qs, D1)
    assert store.get(ef._KIND, "X")[0]["2026-09-30"] == {"eps": 1.73, "eps_gaap": 1.70, "rev": 320_937_000, "on": "2026-10-22"}
    again = [q()]
    ef.note("X", again, D2)
    assert "revised" not in again[0]


def test_a_figure_that_moves_is_marked_with_what_it_first_was():
    ef.note("X", [q()], D1)
    qs = [q(eps_actual=1.78, revenue_actual=330_000_000)]
    ef.note("X", qs, D2)
    assert qs[0]["revised"] == {"eps": 1.73, "rev": 320_937_000, "on": "2026-10-22"}
    assert store.get(ef._KIND, "X")[0]["2026-09-30"]["eps"] == 1.73         # the first stays first


@pytest.mark.parametrize("over", [
    {"eps_actual": 1.734},                 # under half a cent
    {"revenue_actual": 321_000_000},       # under a tenth of a percent
])
def test_rounding_is_not_a_revision(over):
    ef.note("X", [q()], D1)
    qs = [q(**over)]
    ef.note("X", qs, D2)
    assert "revised" not in qs[0]


def test_a_figure_that_arrives_later_is_first_shown_then_not_revised():
    ef.note("X", [q(revenue_actual=None)], D1)
    qs = [q()]
    ef.note("X", qs, D2)
    assert "revised" not in qs[0]
    assert store.get(ef._KIND, "X")[0]["2026-09-30"]["rev"] == 320_937_000
    later = [q(revenue_actual=330_000_000)]
    ef.note("X", later, D2)
    assert later[0]["revised"] == {"rev": 320_937_000, "on": "2026-10-22"}


def test_a_figure_that_goes_blank_is_not_a_revision():
    ef.note("X", [q()], D1)
    qs = [q(eps_actual=None)]
    ef.note("X", qs, D2)
    assert "revised" not in qs[0]


@pytest.mark.parametrize("over", [{"reported": False}, {"preliminary": True}, {"period_end": None},
                                  {"eps_actual": None, "eps_gaap": None, "revenue_actual": None}])
def test_only_reported_quarters_with_figures_are_kept(over):
    ef.note("X", [q(**over)], D1)
    assert store.get(ef._KIND, "X") is None


def test_each_company_and_quarter_is_its_own():
    ef.note("X", [q(), q("2026-06-30", eps_actual=1.60)], D1)
    ef.note("Y", [q(eps_actual=9.0)], D1)
    qs = [q(), q("2026-06-30", eps_actual=1.60)]
    ef.note("X", qs, D2)
    assert not any("revised" in x for x in qs)
