"""WHAT A REFUSED SCRIPT ANSWER HELD is in the log, as codes, field names and lengths (2026-12-12, the owner's live table)."""
from __future__ import annotations

import logging

from api.services import door_repair_log
from api.services import script_js_conversation as sjs
from tests.test_door_append_only import CHART, door, js_writes  # noqa: F401 -- fixture by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name

SCHEMA = sjs.TOOL["input_schema"]


def test_an_answer_with_no_program_says_so(caplog):
    with caplog.at_level(logging.INFO):
        door_repair_log.came_back("js", {"disposition": "script", "reply": "SECRET WORDS", "not_built": [], "odd SECRET key": 1},
                                  "the source is empty", SCHEMA)
    assert "refused: empty | came back disposition:6,reply:12,not_built:0 | left out" in caplog.text
    assert "source" in caplog.text.split("left out")[1] and "unknown keys 1" in caplog.text
    assert "SECRET" not in caplog.text


def test_no_tool_answer_at_all_is_said_and_nothing_breaks(caplog):
    with caplog.at_level(logging.INFO):
        door_repair_log.came_back("script", None, None, None)
        door_repair_log.came_back("script", object(), object(), object())
    assert "came back nothing" in caplog.text and "no tool answer" in caplog.text


def test_a_refused_program_in_a_turn_leaves_the_line(door, monkeypatch, caplog):  # noqa: F811
    from api.services import definition_concierge
    from api.services.catalyst import cost_guard
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(definition_concierge, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(definition_concierge, "_record_spend", lambda *a, **k: None)
    door(js_writes("var x = 1"), js_writes())
    with caplog.at_level(logging.INFO):
        r = sjs.js_turn("plot zones", user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1")
    assert r["ok"] is True and "[converse:js] a script answer was refused: no-indicator-call | came back" in caplog.text
    assert "source:9" in caplog.text and "var x" not in caplog.text


def refusal_sentences():
    """Every sentence the script checks can turn a program down with, read from their source, its filled-in parts as X."""
    import ast
    import inspect
    from api.services import pine_authoring, script_conversation
    funcs = [sjs.shape_problem, sjs.reads_problem, sjs._past_value_problem, sjs._breakout_problem, sjs.timeframe_problem,
             sjs.program_check, sjs.output_problem, pine_authoring.compile_problem, pine_authoring.script_problem]

    def text(node):
        if isinstance(node, ast.Constant):
            return node.value if isinstance(node.value, str) else ""
        if isinstance(node, ast.JoinedStr):
            return "".join(v.value if isinstance(v, ast.Constant) else "X" for v in node.values)
        if isinstance(node, ast.BinOp):
            return text(node.left) + text(node.right)
        return ""
    said = {}
    for fn in funcs:
        for node in ast.walk(ast.parse(inspect.getsource(fn).lstrip())):
            if isinstance(node, ast.Return) and node.value is not None:
                first = node.value.elts[0] if isinstance(node.value, ast.Tuple) else node.value
                for part in ([first.body, first.orelse] if isinstance(first, ast.IfExp) else [first]):
                    if len(text(part)) > 12:
                        said[text(part)] = fn.__name__
    said[script_conversation.CUT_LINE.format(tokens="9,000", what="program")] = "cut_problem"
    said[sjs.FUND_FINANCIAL_WHY.format(sym="SPY", ids="X")] = "fund_financial_problem"
    return said


def test_every_check_that_can_turn_a_script_down_has_its_own_code():
    said = refusal_sentences()
    assert len(said) >= 28, len(said)                                        # the reader still finds them
    assert {fn: s for s, fn in said.items() if door_repair_log.problem_code(s) == "other"} == {}
    assert door_repair_log.problem_code("the program stops with an error when UCT runs it: SECRET") == "throws"
    assert door_repair_log.problem_code("a sentence nobody wrote") == "other"
