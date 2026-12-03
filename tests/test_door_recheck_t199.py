"""T199 (live re-check of 2026-12-02): THE SAHM RULE COUNTED A MONTH'S RELEASE ONLY WHEN THE RATE CHANGED.

The build read the unemployment rate (EV-FUR-D0, one release a month, held on every session between) as
valuewhenOccurrence(r != r[1], r, k): a release is found only on the bar the rate CHANGES, so a month whose release
repeated the rate is skipped, the "3-month average" spans three distinct values over four months or more, and the
reply called them "the latest release and the two before it". No UCT read marks a release day, so a release is
counted the way `release_event` writes it: on the bar the value changes, and once for a month that passed with no
change. `check_release_changes` (`envelope:release-changes`) refuses the change-only count of a monthly or weekly
release (every way of writing the change, review of #3788 F2), unless the member did not ask for releases, an
average or months and the build calls its reads the figure's CHANGES (and never releases), review F1 / F4.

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

SAHM_ASKED = "sahm rule recession indicator"


def refused(envelope, chart=DAILY, message=SAHM_ASKED):
    return refused_by(dc.check_release_changes, envelope, chart, message)


def test_THE_FINDING_T199_a_monthly_release_counted_only_where_it_changes_is_refused():
    got = refused(built(sahm(UR, change_only)))
    assert got is not None and got.gate == "envelope:release-changes"
    assert "released once a month" in got.detail and "valuewhenOccurrence(E, V, k)" in got.detail
    parts = dc.release_event("EV-FUR-D0", "M", "D")
    assert parts["Q"] in got.detail and parts["V"] in got.detail
    # (review of #3788, F1) the member asked for the Sahm rule: the repair never invites a relabel as changes
    assert "changes of the" not in got.detail and "say 'changes'" not in got.detail


def test_the_weekly_release_too_and_the_other_way_round():
    flipped = call("valuewhenOccurrence", op("!=", back(1, CLAIMS), CLAIMS), CLAIMS, N(1))
    got = refused(built(flipped, reply="The weekly claims release before the latest."), message="claims last week")
    assert got is not None and "released once a week" in got.detail


def _r1(r):
    return back(1, r)


#: (review of #3788, F2) every way of writing "the rate changed", each found
CHANGE_SHAPES = {
    "r != r[1]": lambda r: op("!=", r, _r1(r)),
    "change(r) != 0": lambda r: op("!=", call("change", r), N(0)),
    "change(r) alone": lambda r: call("change", r),
    "r != nz(r[1])": lambda r: op("!=", r, call("nz", _r1(r))),
    "r - r[1] != 0": lambda r: op("!=", op("-", r, _r1(r)), N(0)),
    "r > r[1] || r < r[1]": lambda r: op("||", op(">", r, _r1(r)), op("<", r, _r1(r))),
    "(r != r[1]) && close > 0": lambda r: op("&&", op("!=", r, _r1(r)), op(">", {"type": "series", "name": "close"},
                                                                               N(0))),
    "!(r == r[1])": lambda r: op("!", op("==", r, _r1(r))),
    "r[1] - r alone": lambda r: op("-", _r1(r), r),
    "r[1] < r || r[1] > r": lambda r: op("||", op("<", _r1(r), r), op(">", _r1(r), r)),
    # (re-review of #3788, optional) how far it moved
    "abs(r - r[1]) > 0": lambda r: op(">", call("abs", op("-", r, _r1(r))), N(0)),
    "0 < abs(change(r))": lambda r: op("<", N(0), call("abs", call("change", r))),
    "abs(r - r[1]) != 0": lambda r: op("!=", call("abs", op("-", r, _r1(r))), N(0)),
}


@pytest.mark.parametrize("shape", sorted(CHANGE_SHAPES))
def test_F2_each_way_of_writing_a_change_is_found(shape):
    cond = CHANGE_SHAPES[shape](UR)
    tree = call("valuewhenOccurrence", cond, UR, N(1))
    assert dc._change_only_read(cond) == "EV-FUR-D0", shape
    got = refused(built(tree, reply="The unemployment rate's release before the latest."))
    assert got is not None and got.gate == "envelope:release-changes", shape


@pytest.mark.parametrize("cond", [
    op(">", UR, _r1(UR)),                                     # one direction only: a rise, not every change
    op("||", op(">", UR, _r1(UR)), op(">", UR, N(5))),        # not the two directions
    op("!=", UR, back(2, UR)),                                # two bars back
    op("!=", UR, N(4)),                                       # a level
    op("||", op("!=", UR, _r1(UR)), N(1)),                    # OR-ed with something true: not only the changes
])
def test_CONTROL_F2_a_condition_that_is_not_only_the_change_is_not_one(cond):
    assert dc._change_only_read(cond) is None


def test_CONTROL_releases_counted_once_each_pass():
    p = dc.release_event("EV-FUR-D0", "M", "D")
    assert p["E"] == "C || Q || (Q[1] && C[1])"            # the shape the repair names, as `release_event` writes it
    e_v = call("valuewhenOccurrence", op("||", N(1), N(0)), UR, N(0))     # any condition that is not a change test
    assert refused(built(sahm(UR, lambda r, k: e_v))) is None


CHANGES_ASKED = "show the last 3 changes in the unemployment rate"


@pytest.mark.parametrize("reply, label", [
    ("The average of the unemployment rate's last three changes.", "Average of the last 3 changes"),
    ("The last three changes of the unemployment rate.", "Unemployment rate"),
    ("The changes in the unemployment rate, the newest three.", "Unemployment rate"),
    ("The last 3 times the unemployment rate moved.", "Unemployment rate"),                       # F4: moved
    ("The last three different values of the unemployment rate.", "Unemployment rate"),          # F4: different value
    ("It prints a label at each of the last 3 changes of the unemployment rate.", "UR"),          # F4: prints
    ("It changed 5 times in the past 12 months; this marks the last 3 changes.", "UR"),           # F4: the past N months
])
def test_CONTROL_a_build_of_the_figures_changes_passes_when_the_member_asked_for_changes(reply, label):
    tree = call("valuewhenOccurrence", op("!=", UR, _r1(UR)), UR, N(1))
    assert refused(built(tree, reply=reply, label=label), message=CHANGES_ASKED) is None, reply


@pytest.mark.parametrize("reply", [
    "The Sahm rule on the unemployment rate. No changes to your other indicators.",               # F1
    "The Sahm rule on the unemployment rate; it updates whenever the rate changes.",              # F1
    "The Sahm rule; it updates whenever the unemployment rate changes.",
])
def test_F1_a_change_word_that_does_not_name_the_reads_lets_nothing_through(reply):
    tree = sahm(UR, change_only)
    for message in (SAHM_ASKED, None, CHANGES_ASKED):
        assert refused(built(tree, reply=reply), message=message) is not None, (reply, message)


def test_F1_a_request_for_the_sahm_rule_an_average_or_months_never_escapes():
    says = built(sahm(UR, change_only), reply="The average of the unemployment rate's last three changes.",
                 label="Average of the last 3 changes")
    for message in (SAHM_ASKED, "3 month average of unemployment", "3-month moving average of unemployment",
                    "average of the unemployment releases", "average of the last 3 releases",
                    "average of the past six months of unemployment"):
        assert refused(says, message=message) is not None, message
    assert refused(says, message=CHANGES_ASKED) is None                   # CONTROL: the member asked for changes


def test_F1_the_repair_offers_changes_only_when_the_member_asked_for_them():
    vague = built(call("valuewhenOccurrence", op("!=", UR, _r1(UR)), UR, N(1)), reply="The figure before.")
    asked = refused(vague, message=CHANGES_ASKED)
    assert asked is not None and "call them the last changes of the unemployment rate" in asked.detail
    for message in (SAHM_ASKED, None, "the unemployment rate a month ago"):
        got = refused(vague, message=message)
        assert got is not None and "call them the last changes" not in got.detail, message


def test_CONTROL_saying_changes_while_calling_them_releases_is_refused():
    both = built(sahm(UR, change_only), reply="The last three changes: the latest release and the two before it.")
    assert refused(both, message=CHANGES_ASKED) is not None


def test_CONTROL_a_monthly_chart_a_quarterly_figure_and_a_daily_series_pass():
    assert refused(built(sahm(UR, change_only)), chart=MONTHLY) is None                       # one bar IS one release
    quarterly = built(change_only(sym("EV-FNI-Q0"), 1), reply="The net income release before the latest.")
    assert refused(quarterly) is None                                                         # one per report
    nightly = built(change_only(sym("EV-FRR-D0"), 1), reply="The prior release.")
    assert refused(nightly) is None


def test_the_gate_runs_at_the_door_with_the_members_words():
    got = None
    try:
        dc.check_formula_shapes(built(sahm(UR, change_only), reply="The average of the last three changes.",
                                      label="Average of the last 3 changes"), SAHM_ASKED, DAILY)
    except dc._Refused as exc:
        got = exc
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


# ── (re-review of #3788, N1) a request for changes that says "average" or "3 month" elsewhere is still one ─────────

BEFORE_LAST_CHANGE = call("valuewhenOccurrence", op("!=", UR, back(1, UR)), UR, N(1))


@pytest.mark.parametrize("message", [
    "no, I mean the unemployment rate before it last changed",
    "average of the last 3 changes in the unemployment rate",
    "the unemployment rate before its last change, on the 3 month chart",
    "the unemployment rate before its last change (I averaged it by hand)",
])
def test_CONTROL_N1_a_changes_request_with_average_or_months_in_it_passes(message):
    env = built(BEFORE_LAST_CHANGE, reply="The unemployment rate before its last change.",
                label="Rate before last change")
    assert refused(env, message=message) is None, message


# ── (re-review of #3788, N2) the figure is named by its meaning, never by its ticker ─────────────────────────────────

@pytest.mark.parametrize("read, reply", [
    ("FRED:PAYEMS", "The changes in nonfarm payrolls, the newest one."),
    ("ECON:USCPIYOY", "Changes in CPI YoY, the one before the latest."),
    ("FRED:ICSA", "The latest change in initial jobless claims."),
])
def test_CONTROL_N2_a_fred_or_econ_figure_is_named_by_its_meaning(read, reply):
    r = sym(read)
    env = built(call("valuewhenOccurrence", op("!=", r, back(1, r)), r, N(1)), reply=reply, label="Figure")
    assert refused(env, message="show the changes in " + read) is None, reply
    # CONTROL: the same reply about another figure is not a name for this one
    other = built(call("valuewhenOccurrence", op("!=", UR, back(1, UR)), UR, N(1)), reply=reply, label="Figure")
    assert refused(other, message="show the changes") is not None, reply


def test_N2_the_hint_names_the_figure_not_its_ticker():
    r = sym("FRED:PAYEMS")
    vague = built(call("valuewhenOccurrence", op("!=", r, back(1, r)), r, N(1)), reply="The figure before.")
    got = refused(vague, message="show the last changes in payrolls")
    assert got is not None and "the last changes of the nonfarm payrolls" in got.detail
    assert "of the fred:payems" not in got.detail.lower()
