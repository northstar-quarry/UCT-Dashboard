"""(2026-12-12, canary BATCH multi_part-008) a member read UCT's instruction to the assistant: "draw only the series on one
scale ... or leave it out and say so in `reply` and `not_built`". A check's finding is a FACT, and one function
(`door_self_verify.member_sentence`) is the only way its words reach a member."""
from __future__ import annotations

import ast
from pathlib import Path

import pytest

from api.services import door_self_verify as dsv

META = {"outputs": {"pf": {"type": "line"}, "trades": {"type": "line"}}}
PF = [1.0 + 0.02 * i for i in range(30)]
SRC = Path(dsv.__file__).resolve().parent
FACTS = {"bars": 260, "sym": "AAPL", "tf": "D"}
INSTRUCTIONS = ["leave it out and say so in `reply` and `not_built`", "draw only the series on one scale", "use set_levels",
                "pine:collection at line 45", "read EV-FRL-D0 instead", "the member asked for 50", "fix exactly that", ""]


def _tree(name):
    return ast.parse((SRC / f"{name}.py").read_text(encoding="utf-8"))


def _codes(name):
    out = set()
    for c in ast.walk(_tree(name)):
        if isinstance(c, ast.Call) and getattr(c.func, "id", "") in ("Finding", "Lint") and c.args:
            a = c.args[0]
            if isinstance(a, ast.Constant):
                out.add(a.value)
            elif isinstance(a, ast.Name):
                out.add(getattr(dsv, a.id))
    return out


def test_THE_FINDING_a_mixed_scale_is_told_as_a_fact_and_never_as_an_instruction():
    """Advice only (`check_one_scale`): on the canary every repair of it hid or rescaled a line the member asked for."""
    found = dsv.check_one_scale(META, {"pf": PF, "trades": [float(i) for i in range(30)]})
    assert [f.code for f in found] == ["mixed-scale"]
    said = dsv.advice_line(dsv.Verdict(ran=True, advice=found))
    assert "shares a pane with" in said and "looks almost flat there" in said and dsv.member_safe(said)
    assert dsv.NOT_AS_EXPECTED not in said and "not_built" not in said


def test_every_code_a_check_can_raise_is_registered_with_its_member_words():
    raised = _codes("door_self_verify") | _codes("door_lints")
    assert len(raised) > 15 and raised <= set(dsv.MEMBER_FACTS), raised - set(dsv.MEMBER_FACTS)


@pytest.mark.parametrize("code", sorted(dsv.MEMBER_FACTS) + ["a-code-nobody-registered"])
@pytest.mark.parametrize("text", INSTRUCTIONS)
def test_no_code_can_carry_an_instruction_to_a_member(code, text):
    f = dsv.Finding(code, "table", text)
    plain = [dsv.off_line(FACTS, [f]), dsv.advice_line(dsv.Verdict(ran=True, advice=[f]))]
    for said in [p for p in plain if p is not None or f.code not in dsv.NOT_SAID_ADVICE]:   # (advice never said: None)
        assert dsv.member_safe(said), said


def test_a_drawing_loss_and_an_engine_error_lose_the_engines_reasons():
    lost = dsv.Finding("drawings-lost", "", "the chart does not draw all of this script's tables (3 of 7 drawing elements in this "
                                            "script aren't supported yet; line 45: pine:collection)")
    assert dsv.member_sentence(lost) == "the chart does not draw all of this script's tables"
    assert "ReferenceError" not in dsv.off_line(FACTS, [dsv.Finding("runtime-error", "", "it stops with an error (ReferenceError: x)")])


def test_a_refusal_with_a_plain_reason_says_it_and_any_other_says_the_general_one():
    for key, plain in dsv.REFUSED_SAYS.items():
        assert plain in dsv.off_line(FACTS, [dsv.Finding("chart-refuses", key, plain)]), key
    said = dsv.off_line(FACTS, [dsv.Finding("chart-refuses", "pine:state", "the chart refuses to draw it: TO UNBLOCK: seed the var")])
    assert dsv.REFUSED_SAID in said and "UNBLOCK" not in said


def test_an_engine_reason_ends_at_a_whole_sentence():
    why = "This value would differ from TradingView's. Nothing is drawn rather than a guess."
    assert dsv.whole_sentences(why, 60) == "This value would differ from TradingView's."
    assert dsv.whole_sentences("one long reason with no stop at all", 12) == "one long"
    assert dsv.whole_sentences(why, 400) == why and dsv.whole_sentences(None, 10) == ""


@pytest.mark.parametrize("text", ["`Net %` has a value on only 5 of 1499 bars", "its setting `len` changes nothing on the chart",
                                  "`Volume` runs to about 2.8e+06; its axis can read in K / M / B (the output's Format setting: Volume)"])
def test_CONTROL_a_plain_fact_is_told_as_it_was_found(text):
    assert dsv.member_sentence(dsv.Finding("plots-sparse", "x", text)) == text


def test_a_findings_words_are_read_in_one_place_for_members_and_one_for_the_assistant():
    """``.sentence`` of a finding may be read only by the two functions that know who is listening."""
    # (`within_held` narrows an absence to the sessions checked, before either listener is known: it hands words to no one)
    # (`runtime_error_said` gives the engine's refusal to a mend made without a call, which reads one output's name from it:
    # it hands words to no one either)
    allowed = {"member_sentence", "repair_note", "with_lints", "within_held", "runtime_error_said", "<lambda>"}
    readers = set()
    for fn in [n for n in _tree("door_self_verify").body if isinstance(n, ast.FunctionDef)]:
        if any(isinstance(n, ast.Attribute) and n.attr == "sentence" and not (isinstance(n.value, ast.Name) and n.value.id == "refused")
               for n in ast.walk(fn)):
            readers.add(fn.name)
    assert readers <= allowed, readers - allowed
    for other in ("script_conversation", "script_js_conversation", "definition_conversation"):
        text = (SRC / f"{other}.py").read_text(encoding="utf-8")
        assert "findings[0].sentence" not in text and "f.sentence" not in text, other
