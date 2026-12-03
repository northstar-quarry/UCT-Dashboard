"""Deterministic differential: the study's `period_change` (yoy) against the Financials panel's own Python derivation
(`research.financials._grid_rows`, the function every Financials grid source goes through; READ-ONLY here).

Same INVENTED statements as the seam test (tests.test_uct_agent_study_fundamentals: ticker AAA, round synthetic
figures, quarter 2025-04-30 ABSENT, net income negative early). Nothing is printed.

The two agree on every period whose year-earlier comparison is the same quarter and has a positive base. They are
DESIGNED to differ, and this file pins exactly where:
  * across a missing quarter the panel steps back 4 ROWS, so it compares against the wrong quarter (or, when the
    true year-earlier quarter is missing, against some other quarter); the study steps back by PERIOD-END distance and
    leaves the change blank when the true quarter is not held;
  * over a zero or negative base the panel divides by |base|; the study leaves growth blank (`negative_base`);
  * the panel rounds to 1 decimal; the study does not (compared to 0.05).
"""
from __future__ import annotations

from datetime import date

import pytest

from api.services.research import financials as RF
from tests.test_uct_agent_study_fundamentals import Q_ENDS, _ni, _rev, _run, eight_quarters, world  # noqa: F401

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

FIELDS = {"revenue": "revenue_yoy", "eps_diluted": "eps_yoy"}


def _panel_rows():
    """The panel's grid over the same invented quarters (newest first, as every source hands it)."""
    pts = [{"period": e, "revenue": _rev(i), "gross": None, "opinc": None, "netinc": _ni(i), "eps": _ni(i) / 100.0}
           for i, e in enumerate(Q_ENDS)]
    rows = RF._grid_rows(list(reversed(pts)), len(pts), True)
    return {r["period"]: r for r in rows}


def _true_prior(end: str):
    """The same fiscal quarter one year earlier, if held (the definition both claim)."""
    d = date.fromisoformat(end)
    for j, e in enumerate(Q_ENDS):
        if 350 <= (d - date.fromisoformat(e)).days <= 380:
            return j
    return None


def test_period_change_yoy_equals_the_financials_panel_where_both_define_it(world):
    _n, res = _run(eight_quarters(list(FIELDS)), "t-panel")
    assert all(n["status"] == "ok" for n in res["nodes"]), res["nodes"]
    study = {r["period_end"]: r for r in res["tables"]["n2"].rows}
    panel = _panel_rows()
    assert list(study) == Q_ENDS[-8:]
    matched, gap_differs, base_differs = [], [], []
    for end, r in study.items():
        i = Q_ENDS.index(end)
        jp, jt = i - 4, _true_prior(end)            # the panel's row-back prior; the true year-earlier quarter
        for f, pf in FIELDS.items():
            s, p = r[f"{f}.yoy"], panel[end][pf]
            val = (lambda k: _rev(k)) if f == "revenue" else (lambda k: _ni(k) / 100.0)
            if jt != jp:                             # the panel compares the wrong quarter
                gap_differs.append((end, f))
                assert s is None if jt is None else s == pytest.approx((val(i) - val(jt)) / val(jt) * 100)
                assert p == round((val(i) - val(jp)) / abs(val(jp)) * 100, 1)
            elif val(jt) <= 0:                       # a zero/negative base: blank in the study, |base| in the panel
                base_differs.append((end, f))
                assert s is None and (p is None or p == round((val(i) - val(jt)) / abs(val(jt)) * 100, 1))
            else:
                matched.append((end, f))
                assert s is not None and p is not None and s == pytest.approx(p, abs=0.05)
    # the gap (2025-04-30 absent) moves the panel's comparison for exactly the four quarters after it
    assert sorted({e for e, _ in gap_differs}) == ["2025-07-31", "2025-10-31", "2026-01-31", "2026-04-30"]
    # net income is negative for the first two quarters only: 2023-10-31 is the year-earlier base of 2024-10-31
    assert base_differs == [("2024-10-31", "eps_diluted")]
    assert len(matched) == 2 * 8 - len(gap_differs) - len(base_differs) == 7
