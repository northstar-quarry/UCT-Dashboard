"""The plan-level `dates` bound on company periods (read_periods / period_change): the 2026-12-03 date-leak family
(tests/test_uct_agent_study_dates.py) on the fundamentals datasets. A period is REPORTED only when its period end is
inside the bound; the earlier periods a year-over-year change needs are read as warm-up, never shown. Invented
statements (tests/test_uct_agent_study_fundamentals.py's fixture); no real company figure appears here.
"""
from __future__ import annotations

import pytest

from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study.datasets import fundamentals as F
from tests.test_uct_agent_study_fundamentals import Q_ENDS, SYM, world  # noqa: F401 — fixture used by name


def _plan(dates, last=8):
    return {"v": 1, "nodes": [
        {"id": "n1", "op": "read_periods", "args": {"ds": F.QUARTERLY, "symbols": [SYM], "fields": ["revenue"], "last": last}},
        {"id": "n2", "op": "period_change", "in": {"t": "$n1"}, "args": {"fields": ["revenue"], "basis": "yoy"}}],
        "show": {"tables": ["$n2"], "summary": "period_change.v1"}, "dates": dates}


def _run(plan):
    norm, why = P.validate(plan)
    assert why is None, why
    return X.run(norm, user_id=7, turn_id="t-dp")


def test_periods_inside_the_bound_are_reported_and_the_year_before_is_warm_up_only(world):
    res = _run(_plan({"from": "2025", "to": "2025"}))
    assert [(n["status"], n.get("code")) for n in res["nodes"]] == [("ok", None), ("ok", None)]
    want = [e for e in Q_ENDS if e.startswith("2025")]
    for nid in ("n1", "n2"):
        assert [r["period_end"] for r in res["tables"][nid].rows] == want, nid
    # 2025-01-31's year-over-year base (2024-01-31) is outside the bound: read as warm-up, so the change is computed
    first = res["tables"]["n2"].rows[0]
    assert first["revenue.yoy"] is not None
    assert res["nodes"][1]["counts"]["first_period"] == want[0]
    assert res["window"]["used"] == {"kind": "periods", "first": want[0], "last": want[-1], "n": len(want)}


def test_an_end_bound_applies_before_the_newest_n_are_taken(world):
    res = _run(_plan({"before": "2025"}, last=2))
    assert [r["period_end"] for r in res["tables"]["n2"].rows] == ["2024-07-31", "2024-10-31"]
