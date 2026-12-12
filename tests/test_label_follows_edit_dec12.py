"""(2026-12-12, canary breadth-004, 5 of 5 runs) the assistant renamed "NYSE net new highs" when it switched the line to the
Nasdaq series, and the door dropped the rename as one nobody asked for (`unrequested_renames`)."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import call, num, out, view

CLOSE = {"type": "series", "name": "close"}


def _sym(t):
    return {"type": "sym", "value": t, "args": [CLOSE]}


def _hits(old, new, label="Nasdaq net new highs", message="Nasdaq", turns=(), had="NYSE net new highs"):
    v = view(2, [out("net", old, label=had), out("ma", call("sma", CLOSE, num(10)), label="10-day SMA")])
    ops = [{"op": "set_output_tree", "output": "net", "tree": new}, {"op": "rename_output", "output": "net", "label": label}]
    return dc.unrequested_renames({"disposition": "change", "ops": ops}, message, v, turns)


TF = {"type": "tf", "value": "W", "args": [CLOSE]}


@pytest.mark.parametrize("old,new,label", [
    (_sym("NYSE:NETHL"), _sym("NASDAQ:NETHL"), "Nasdaq net new highs"), (_sym("SPY"), _sym("QQQ"), "vs QQQ"),
    (TF, {**TF, "value": "M"}, "Monthly close"), (CLOSE, {"type": "series", "name": "high"}, "High")])
def test_THE_FINDING_a_line_that_reads_something_else_may_be_renamed(old, new, label):
    assert _hits(old, new, label) == []


ACCUM = call("accum", CLOSE, num(300))


@pytest.mark.parametrize("old,new", [(ACCUM, {"type": "op", "name": "?:", "args": [CLOSE, num(0), ACCUM]}),
                                     (call("sma", CLOSE, num(10)), call("ema", CLOSE, num(10)))])
def test_THE_FINDING_a_line_whose_formula_is_replaced_may_be_renamed(old, new):
    assert _hits(old, new, "Gain since latest power move", "reset on the next power move", had="Gain since first power move") == []


def test_CONTROL_a_number_or_a_look_is_no_new_formula():
    ten, twenty = (call("sma", CLOSE, num(n)) for n in (10, 20))
    assert len(_hits(ten, twenty, "My line")) == 1 and len(_hits(ten, ten, "My line")) == 1
    v = view(2, [out("net", ten, label="Average")])
    look = [{"op": "set_style", "output": "net", "color": "#ffffff"}, {"op": "rename_output", "output": "net", "label": "White"}]
    assert len(dc.unrequested_renames({"disposition": "change", "ops": look}, "make it white", v)) == 1


def _note(message, turns=()):
    v = view(2, [out("net", CLOSE, label="NYSE line")])
    ops = [{"op": "set_style", "output": "net", "width": 3}, {"op": "rename_output", "output": "net", "label": "Thick"}]
    env, _ = dc.mend_output_renames({"disposition": "change", "ops": ops, "assumptions": []}, message, v, turns)
    return " ".join(a["text"] for a in env["assumptions"])


def test_a_dropped_rename_says_what_stayed_and_never_what_was_asked():
    plain = _note("make it thicker")
    assert plain.startswith("The line keeps its name") and "request" not in plain and "ask" not in plain
    assert "the name you gave it" in _note("make it thicker", [{"role": "member", "text": "call it NYSE line"}])


def test_CONTROL_a_name_the_member_gave_stays_theirs():
    said = [{"role": "member", "text": "call it NYSE net new highs"}]
    assert len(_hits(_sym("NYSE:NETHL"), _sym("NASDAQ:NETHL"), turns=said)) == 1


def test_the_rule_is_in_the_prompt():
    assert "otherwise makes a label untrue, rename it in the same patch, unless the member chose that name" in str(dc.system_blocks() if hasattr(dc, "system_blocks") else dc.SYSTEM)
