"""T199 (live re-check of 2026-12-02): THE SAHM RULE COUNTED A MONTH'S RELEASE ONLY WHEN THE RATE CHANGED.

The build read the unemployment rate (EV-FUR-D0, one release a month, held on every session between) as
valuewhenOccurrence(r != r[1], r, k): a release is found only on the bar the rate CHANGES, so a month whose release
repeated the rate is skipped, the "3-month average" spans three distinct values over four months or more, and the
reply called them "the latest release and the two before it". No UCT read marks a release day, so a release is
counted the way `release_event` writes it: on the bar the value changes, and once for a month that passed with no
change. `check_release_changes` (`envelope:release-changes`) refuses the change-only count of a monthly or weekly
release, unless the build says it reads the figure's CHANGES (and never releases or months).

The value rail runs the refused shape and the repaired shape through the server's evaluator on hand-built daily bars,
and the expected values are written out by hand.
"""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import ast_interpret
from api.services import definition_conversation as dc
from tests.test_door_final_sweep_reads_dec2 import _release_trees
from tests.test_door_l1_rules import DAILY, N, back, call, create, op, patch, refused_by, sym

MONTHLY = {"sym": "AAPL", "tf": "M"}
UR = sym("EV-FUR-D0")
CLAIMS = sym("EV-FIC-D0")


def change_only(r, k):
    return call("valuewhenOccurrence", op("!=", r, back(1, r)), r, N(k))


def sahm(r, kth):
    """(R0 + R1 + R2) / 3 - lowest of that over 252 bars, R_k the k-th latest release by `kth`."""
    avg = op("/", op("+", op("+", kth(r, 0), kth(r, 1)), kth(r, 2)), N(3))
    return op("-", avg, call("lowest", avg, N(252)))


SAID = "The 3-month average of the latest release and the two before it, minus its lowest over the past year."


def built(tree, reply=SAID, label="Sahm rule"):
    return patch(create([{"key": "sahm", "label": label, "tree": tree}], placement="pane"), reply=reply)


# ── the gate ─────────────────────────────────────────────────────────────────

def test_THE_FINDING_T199_a_monthly_release_counted_only_where_it_changes_is_refused():
    got = refused_by(dc.check_release_changes, built(sahm(UR, change_only)), DAILY)
    assert got is not None and got.gate == "envelope:release-changes"
    assert "released once a month" in got.detail and "valuewhenOccurrence(E, V, k)" in got.detail
    parts = dc.release_event("EV-FUR-D0", "M", "D")
    assert parts["Q"] in got.detail and parts["V"] in got.detail
    assert "say 'changes'" in got.detail


def test_the_weekly_release_too_and_the_other_way_round():
    flipped = call("valuewhenOccurrence", op("!=", back(1, CLAIMS), CLAIMS), CLAIMS, N(1))
    got = refused_by(dc.check_release_changes, built(flipped, reply="The weekly claims release before the latest."),
                     DAILY)
    assert got is not None and "released once a week" in got.detail


def test_CONTROL_releases_counted_once_each_pass():
    p = dc.release_event("EV-FUR-D0", "M", "D")
    assert p["E"] == "C || Q || (Q[1] && C[1])"            # the shape the repair names, as `release_event` writes it
    e_v = call("valuewhenOccurrence", op("||", N(1), N(0)), UR, N(0))     # any condition that is not r != r[1]
    assert refused_by(dc.check_release_changes, built(sahm(UR, lambda r, k: e_v)), DAILY) is None


def test_CONTROL_a_build_that_says_changes_passes():
    said = built(sahm(UR, change_only), reply="The average of the unemployment rate's last three changes.",
                 label="Average of the last 3 changes")
    assert refused_by(dc.check_release_changes, said, DAILY) is None
    # ... and saying changes while still calling them releases does not
    both = built(sahm(UR, change_only), reply="The last three changes: the latest release and the two before it.")
    assert refused_by(dc.check_release_changes, both, DAILY) is not None


def test_CONTROL_a_monthly_chart_a_quarterly_figure_and_a_daily_series_pass():
    assert refused_by(dc.check_release_changes, built(sahm(UR, change_only)), MONTHLY) is None   # one bar IS one release
    quarterly = built(change_only(sym("EV-FNI-Q0"), 1), reply="The net income release before the latest.")
    assert refused_by(dc.check_release_changes, quarterly, DAILY) is None                      # one per report
    nightly = built(change_only(sym("EV-FRR-D0"), 1), reply="The prior release.")
    assert refused_by(dc.check_release_changes, nightly, DAILY) is None


def test_the_gate_runs_at_the_door():
    got = None
    try:
        dc.check_formula_shapes(built(sahm(UR, change_only)), "sahm rule recession indicator", DAILY)
    except dc._Refused as refused:
        got = refused
    assert got is not None and got.gate == "envelope:release-changes"


# ── the value rail: what each shape reads on hand-built bars ─────────────────

#: Jan's release moves the rate to 4.0, Feb repeats it, Mar moves it to 4.2, Apr repeats it, May moves it to 4.3
RATES = {"init": 3.9, "2026-01-09": 4.0, "2026-03-06": 4.2, "2026-05-08": 4.3}


def _bars():
    bars, v, day = [], RATES["init"], dt.date(2025, 11, 3)
    while day <= dt.date(2026, 5, 29):
        if day.weekday() < 5:
            v = RATES.get(day.isoformat(), v)
            bars.append({"t": day.isoformat(), "o": v, "h": v, "l": v, "c": v, "v": 1})
        day += dt.timedelta(days=1)
    return bars


def _kth(cond, value, k):
    return ast_interpret.interpret(call("valuewhenOccurrence", cond, value, N(k)), _bars(), {}, None, None,
                                   {"tf": "D"})[-1]


def test_THE_VALUE_RAIL_the_change_only_count_reaches_past_the_unchanged_months():
    close = {"type": "series", "name": "close"}
    c = op("!=", close, back(1, close))
    got = [_kth(c, close, k) for k in range(3)]
    assert got == [4.3, 4.2, 4.0]                   # May, March, January: April and February are skipped
    assert sum(got) / 3 == pytest.approx(12.5 / 3)  # the "3-month average" over five months


def test_THE_VALUE_RAIL_the_repaired_count_reads_one_release_a_month():
    close = {"type": "series", "name": "close"}
    _c, _q, e, v = _release_trees(close, "monthfirst", 60)
    got = [_kth(e, v, k) for k in range(5)]
    assert got == [4.3, 4.2, 4.2, 4.0, 4.0]         # May, April (a repeat), March, February (a repeat), January
    assert sum(got[:3]) / 3 == pytest.approx(12.7 / 3)
