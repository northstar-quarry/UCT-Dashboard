"""(2027-01-01) What a second blind run of forty requests found: an arrow on every bar beside an alert that fires once, level names gone
in the evening, a part called unbuilt that is a comparison or is drawn, and a question answered without the member's own table."""
import pytest

from api.services import door_after_hours as ah
from api.services import door_build_rules
from api.services import door_self_verify as dsv
from api.services import door_state_marks as sm
from api.services import output_budget
from api.services import script_js_conversation as sj
from api.services import script_server_lane as ssl
from tests.test_door_after_hours import bars, found, needs_engine

OPS = [{"op": "create", "outputs": []}, {"op": "set_marker", "output": "hit"}, {"op": "request_alert", "output": "hit", "triggerPolicy": "becomes_true"}]
FACTS = {"events": [{"key": "hit", "label": "Under the level"}]}


def marks(ops=OPS, stretches=None, ask="warn me if it closes under my level"):
    return sm.findings(ops, FACTS, stretches or {"hit": (95, 6)}, ask)


def test_an_arrow_on_every_bar_of_a_state_is_found():
    got = marks()
    assert [f.code for f in got] == [sm.CODE] and "offset 1" in got[0].detail
    said = dsv.member_sentence(got[0])
    assert "95 bars" in said and dsv.member_safe(said)


def test_CONTROL_marks_that_are_left_alone(monkeypatch):
    assert marks(stretches={"hit": (9, 6)}) == []                                  # it comes and goes: each bar is its own event
    assert marks(ops=OPS[1:]) == []                                                # an edit of a working build is never rewritten
    assert marks(ops=OPS[:2]) == []                                                # no alert was asked for
    assert marks(ask="mark every bar it is under my level") == []
    monkeypatch.setenv(sm.ENV, "off")
    assert marks() == []


HEAD = ("indicator({ name: 'Levels', pane: 'price', inputs: {}, outputs: { v: { type: 'value' } },\n  compute(bar) {\n    const st = bar.state\n")
NAME = "bar.label('n', bar.index, st.hi, 'High', { style: 'left' })\n"
NOON = HEAD + ("    if (bar.inSession('0930-1600')) st.hi = Math.max(st.hi ?? bar.high, bar.high)\n    if (!bar.inSession('0930-1200')) return { v: null }\n"
               "    bar.line('h', 0, st.hi, bar.index, st.hi, {})\n    if (bar.isLast) " + NAME + "    return { v: st.hi }\n  } })")
KEPT = HEAD + ("    if (bar.inSession('0930-1600')) st.hi = Math.max(st.hi ?? bar.high, bar.high)\n    if (bar.isLast && st.hi) " + NAME
               + "    if (!bar.inSession('0930-1200')) return { v: null }\n    return { v: st.hi }\n  } })")


@needs_engine
@pytest.mark.parametrize("rows", [bars(12, 10), bars(60, 9, 35)])               # ends at 10:55; ends at 2:30 PM, after the window
def test_level_names_left_out_of_the_evening_are_found(rows):
    got = found(NOON, rows)
    assert [f.code for f in got] == [ah.LABEL_CODE] and "bar.isLast" in got[0].detail
    assert found(KEPT, rows) == []


@needs_engine
def test_a_shape_is_run_and_counted_as_a_drawing():
    src = HEAD + "    if (bar.isLast) bar.shape('a', bar.index, bar.close, 'circle', { size: 30 })\n    return { v: bar.close }\n  } })"
    assert ssl.run(src, bars(), ticker="SPY")["drawings"]["kinds"] == ["label"]
    assert dsv.js_drawing_families(src) == ["label"]


ASK = ("a recursive average line, upper and lower bands around it, colour it by slope, print the current J, k to 3 decimals, shade the bands, "
       "mark the squeezes, and an earnings countdown")
SRC = "indicator({ outputs: { avg: {}, upper: {}, lower: {} }, compute(bar) { const slope = 1, shade = 1, squeezes = 2, k = J * 2; bar.table('t', null, [['J', J]]) } })"


def test_a_part_named_by_a_letter_the_program_holds_is_not_called_missing():
    parts = output_budget.unbuilt_parts(ASK, SRC)
    assert not any("print" in p for p in parts)
    assert any("countdown" in p for p in parts)                                    # what is missing is still said


@pytest.mark.parametrize("part", ["like a hand pressing on it", "it drifts sideways", "goes nowhere for weeks", "because my friend swears by it"])
def test_a_comparison_or_a_story_is_no_part(part):
    assert output_budget._NO_PART.match(part)


@pytest.mark.parametrize("part", ["an earnings countdown", "print the count", "rows for each sector", "show the gap"])
def test_CONTROL_a_wanted_part_is(part):
    assert not output_budget._NO_PART.match(part)


def test_a_question_reads_the_members_own_table():
    drawn = {"tables": [[["Shares", "14"], ["Capped by position limit", "Yes"]]]}
    facts = {"sym": "AAPL", "tf": "D", "bars": 500, "from": "2024-01-02", "to": "2026-12-31", "table_rows": dsv.table_rows(drawn)}
    assert "Capped by position limit Yes" in dsv.run_facts_text(facts)
    assert dsv.table_rows(None) == [] and dsv.table_rows({"tables": []}) == []
    shown = dsv.public_facts(dsv.Verdict(ran=True, facts=facts))
    assert "table_rows" not in shown and shown["bars"] == 500                      # the lane's own, never sent out


def test_the_assistant_is_told():
    told = sj.contract_text() if hasattr(sj, "contract_text") else open("api/data/script_lane_contract.md", encoding="utf-8").read()
    assert "bar.shape(id, x, y, kind" in told and "EVENING or a pre-market bar" in told
    assert "TRUE ONLY ON THE BAR IT BEGINS" in door_build_rules.FORMULA_ALERT_MARK_RULE


DOTS = HEAD + "    if (bar.isLast) for (let k = 0; k < 5; k++) bar.shape('c' + k, bar.index - k, bar.past('close', k), 'circle', { size: 20 })\n    return { v: bar.close }\n  } })"


def test_a_drawn_dot_is_a_dot_to_every_reader_of_the_build():
    """The tail of a build's sized dots was struck from its reply, and the build sent back for a part it had."""
    from api.services import ask_part_evidence, door_check
    assert "marker" in door_check.from_js(DOTS).visuals
    assert ask_part_evidence.absent("heavy days get big dots", DOTS) == []
    bare = DOTS.replace("bar.shape(", "bar.skip(")
    assert "marker" not in door_check.from_js(bare).visuals and ask_part_evidence.absent("heavy days get big dots", bare)


def test_the_line_a_warning_is_measured_against_is_asked_for():
    ask = "warn me the first time it closes under the 21 EMA"
    assert "A MOVING LINE it is measured against" in door_build_rules.js_gated_text(ask)
    assert "A MOVING LINE it is measured against" not in door_build_rules.js_gated_text("a table of the last six quarters")
