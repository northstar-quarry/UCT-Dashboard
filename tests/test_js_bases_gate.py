"""(2026-12-21, P5599 driven six times on five ideas: 13 of 30 passes without `bar.ta.bases`, 8 of 30 with it)
WHAT THE WRITER IS TOLD WITH THE BASE HELPER, AND WHO IS TOLD IT.

Read off the saved builds, the first cut's words did three things: "Draw a base as one box" turned every cup and double
bottom the member asked to see into a rectangle; `last` ("the newest breakout's base") was read as the newest base, so
trade plans hung off a pivot two years old; and "never a hand-written N-bar window test" rode with asks whose tight
five-bar ranges are exactly that, and with an ask about the bases of supply and demand zones, which the helper does not find.
"""
import json

import pytest

from api.services import door_build_rules as rules
from api.services import js_examples
from api.services import script_js_conversation as js


@pytest.mark.parametrize("ask", [
    "find flat bases, double bottoms and cups with handles, draw each shape and mark the buy point",
    "show cup and handle bases with a trade plan drawn from the pivot",
    "box the deeper bases and arrow the breakout bar",
    "a table that grades trend, momentum and base formation",
    "is the stock basing after its run? mark the base breakout",
])
def test_an_ask_about_bases_is_handed_the_helper_its_steer_and_its_example(monkeypatch, ask):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    assert "bases" in js.gated_tools(ask)
    text, _ = js.gated_tools_text(ask)
    assert "`bases({" in text and "r.status" in text and "bar.polyline(id, r.points" in text


@pytest.mark.parametrize("ask", [
    # the bases of supply and demand zones are a few small candles between two strong moves: another tool's subject
    "find the bases between two strong moves, rally-base-drop as supply in red and drop-base-rally as demand in green",
    "supply and demand zones from the base candles before each strong move",
    # 'base' as an everyday word, or another indicator's own term
    "an ichimoku cloud with the conversion line and the base line",
    "plot the ratio to a base of 100 on the first bar",
    "a moving average based on volume",
])
def test_CONTROL_a_base_that_is_not_a_growth_stock_base_does_not_name_the_helper(ask):
    assert "bases" not in js.gated_tools(ask)


def test_the_steer_keeps_the_asked_shape_the_asked_parts_and_never_points_at_an_older_base():
    gate = js._helper_doc()["gated"]["bases"]
    row = next(r for r in js._helper_doc()["ta"] if r[0].startswith("bases("))
    said = gate["say"]
    for text in (said, row[2]):
        assert "one box" not in text                                       # the words that drew every cup as a rectangle
        assert ".last" not in text and "last =" not in text                # nothing to fall back to
        assert "bar.polyline" in text
    assert "never as a box" in said and "r.age" in said
    assert "every other part of the ask" in said and "still built in full" in said
    assert "tight ranges" in said                                          # a five-bar range the member asks for is not a base test
    assert "status" in row[1] and "points" in row[1] and "last" not in row[1].replace("lowIndex", "")


def test_the_example_is_the_one_the_gate_names_and_reads_the_status_and_the_shape():
    progs = {p["id"]: p["source"] for p in json.loads(js_examples.EXEMPLARS.read_text(encoding="utf-8"))["programs"]}
    src = progs[js._helper_doc()["gated"]["bases"]["example"]]
    assert "bar.ta.bases()" in src and "r.status" in src and "bar.polyline(id, r.points" in src and "r.last" not in src
    text, _ = js.gated_tools_text("find flat bases and cups with handle")
    assert src.strip() in text
