"""(2027-01-02) A question about a formula indicator is answered from its own run; what a question's figures hold; and no part is
called missing on a guess."""
import json

import pytest

from api.services import definition_conversation as dconv
from api.services import door_formula_reading as fr
from api.services import door_run_reading as rr
from api.services import output_budget
from tests.test_answer_with_the_run import _bars as chart_bars
from tests.test_door_verify_lanes import CHART, MOVING, N, SOMETIMES, _ok, engine  # noqa: F401 -- fixture by name

WORKING = {"meta": {"name": "Average cross"}, "plots": [{"key": "m", "style": "line"}], "compute": {"kind": "ast"}}
VIEW = {"empty": False, "revision": 3}


def _ready(engine):  # noqa: F811
    engine["answer"] = _ok({"meta": {"pane": "price", "outputs": {"m": {"type": "line", "label": "Average"},
                                                                  "buy": {"type": "marker", "label": "Cross up"}}},
                            "columns": {"m": MOVING, "buy": SOMETIMES}})


def test_a_question_reads_the_formula_as_it_stands(engine):  # noqa: F811
    _ready(engine)
    got = fr.notes("when did it last go off?", VIEW, CHART, WORKING)[fr.NOTE]
    assert "Cross up 6 times" in got["figures"] and "The chart itself: close" in got["figures"]
    assert f"newest {MOVING[-1]:.4g}"[:10] in got["figures"] and "Add no table" in got["how"]
    sent = engine["requests"][0]
    assert sent["working"] == WORKING and sent["envelope"]["ops"] == [{"op": "rename_definition", "name": "Average cross"}]


@pytest.mark.parametrize("message, view, working", [
    ("make the line thicker", VIEW, WORKING), ("when did it last go off?", {"empty": True}, WORKING), ("when did it last go off?", VIEW, None)])
def test_nothing_is_run_for_a_change_an_empty_bench_or_a_formula_not_sent(engine, message, view, working):  # noqa: F811
    _ready(engine)
    assert fr.notes(message, view, CHART, working) == {} and not engine["requests"]


def test_off_runs_nothing(engine, monkeypatch):  # noqa: F811
    _ready(engine)
    monkeypatch.setenv(fr.ENV, "off")
    assert fr.notes("when did it last go off?", VIEW, CHART, WORKING) == {} and not engine["requests"]


def test_the_figures_reach_the_formula_writer():
    import inspect
    said = inspect.getsource(dconv)
    assert "figures = door_formula_reading.notes(message, view, chart, working)" in said and "notes = {**notes, **figures}" in said


def test_a_question_is_handed_the_newest_close_and_the_bar_before():
    bars = chart_bars(40)
    line = [b["c"] - 1 for b in bars]
    said = rr.text({"outputs": {"a": {"type": "line", "label": "Average"}}}, {"a": line}, bars, None, "D")
    assert f"close {bars[-1]['c']:g}" in said and f"the bar before closed at {bars[-2]['c']:g}" in said
    assert f"newest {line[-1]:g}, the bar before {line[-2]:g}" in said.replace(",0", "0")


@pytest.mark.parametrize("ask, wants", [("draw the levels, then tell me if price is near one", True), ("show me where it last turned", True),
                                        ("show me the 50 day average", False), ("mark the days it turned", False)])
def test_tell_me_if_is_a_question(ask, wants):
    assert rr.asks(ask) is wants


SPEC = ("Follow this spec exactly. Smooth it the Wilder way, no centred windows, a fast line, a slow line, a histogram of the gap, a marker "
        "on each cross, alerts on both, a table of the last five, whichever comes first, a legend reading")


def test_no_part_is_called_missing_on_a_guess(monkeypatch):
    built = {"ok": True, "reply": "Built as written."}
    answer = {"source": "indicator({ outputs: { a: { type: 'line', label: 'Fast' } }, compute(bar) { return { a: bar.close } } })"}
    join = lambda reply, line: f"{reply} {line}"                 # noqa: E731
    assert output_budget.next_parts(dict(built), answer, join, SPEC) == built
    own = output_budget.next_parts(dict(built), {**answer, "later": ["the table of the last five"]}, join, SPEC)
    assert "Not added yet: the table of the last five." in own["reply"]        # what the writer says itself is still said
    monkeypatch.setenv(output_budget.BY_NAME_ENV, "on")
    assert "Not added yet" in output_budget.next_parts(dict(built), answer, join, SPEC)["reply"]


@pytest.mark.parametrize("said, heard", [("Nothing on the chart was changed.", True), ("Nothing about the indicator has changed.", True),
                                         ("Nothing on the chart marks that day.", False)])
def test_nothing_changed_is_heard_however_it_is_put(said, heard):
    from api.services import reply_says_once
    assert bool(reply_says_once._NOTHING_CHANGED.search(said)) is heard
