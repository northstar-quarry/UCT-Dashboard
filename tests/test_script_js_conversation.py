"""⭐⭐ The script lane's authoring turn (2026-11-29): the assistant writes a UCT JavaScript indicator (model faked)."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services.catalyst import cost_guard
from api.services import definition_concierge as dc
from api.services import script_js_conversation as sjs

GOOD = ("indicator({ name: 'x', data: ['EV-FRV-Q0'], outputs: { a: {} }, compute(bar) { "
        "return { a: bar.data('EV-FRV-Q0') } } })")


def _msg(answer):
    block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=10, output_tokens=20,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


@pytest.fixture
def model(monkeypatch):
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        return _msg(seen["answers"].pop(0)), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    return seen


def _turn(**kw):
    return sjs.js_turn("plot quarterly revenue", user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[],
                       revision=0, contract_id="uct.authoring.patch/1", **kw)


@pytest.mark.parametrize("source, says", [
    ("", "empty"),
    ("var x = 1", "never calls indicator"),
    ("indicator({}); fetch('x')", "fetch"),
    ("indicator({ data: ['NOPE'] })", "is not a UCT data read"),
    ("indicator({ outputs: {}, compute(bar) { return { a: bar.data('EV-FRV-Q0') } } })", "without listing it"),
])
def test_shape_problems_are_named(source, says):
    assert says in (sjs.shape_problem(source) or "")


def test_a_good_program_has_no_shape_problem_and_its_data_is_read_off_the_source():
    assert sjs.shape_problem(GOOD) is None
    assert sjs.declared_data(GOOD) == ["EV-FRV-Q0"]


def test_the_request_lists_the_data_reads_of_this_chart(model):
    model["answers"].append({"disposition": "script", "name": "Rev", "source": GOOD, "reply": "Revenue."})
    r = _turn()
    assert r["ok"] and r["turn"] == "js" and r["script"]["data"] == ["EV-FRV-Q0"] and r["envelope"]["ops"] == []
    first = model["messages"][0][0]["content"]
    assert "EV-FRV-Q0" in first and "<member_request>" in first


def test_a_shape_problem_gets_one_repair_inside_the_turn(model):
    model["answers"] += [{"disposition": "script", "source": "var x = 1", "reply": ""},
                         {"disposition": "script", "source": GOOD, "reply": "ok"}]
    r = _turn()
    assert r["ok"] and len(model["messages"]) == 2
    assert "[js:shape]" in model["messages"][1][-1]["content"][0]["content"]


def test_a_decline_is_the_models_own_words(model):
    model["answers"].append({"disposition": "unsupported", "reply": "UCT has no tick data."})
    r = _turn()
    assert not r["ok"] and r["gate"] == sjs.DECLINED_GATE and r["reason"] == "UCT has no tick data."


def test_the_sandbox_refusal_is_repaired_with_its_own_words(model):
    model["answers"].append({"disposition": "script", "source": GOOD, "reply": "fixed"})
    r = _turn(refused={"round": 1, "source": "indicator({ x", "errors": ["SyntaxError: unexpected end"]})
    assert r["ok"] and r["script"]["round"] == 1
    sent = model["messages"][0]
    assert "[sandbox:refused]" in sent[-1]["content"][0]["content"] and "SyntaxError" in sent[-1]["content"][0]["content"]


def test_repair_rounds_are_bounded_and_spend_caps_hold(model, monkeypatch):
    assert _turn(refused={"round": sjs.MAX_REPAIR_ROUNDS + 1, "source": "x", "errors": []})["gate"] == sjs.ROUNDS_GATE
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 99.0)
    assert _turn()["gate"] == "cost:user"


def test_a_pine_script_on_unserved_data_says_so_in_ucts_words():
    from api.services import script_conversation as sc
    line = sc.DATA_NOT_SERVED_LINE.format(what=sc.DATA_CAPABILITY_WORDS["request-events"])
    out = sc.said_with_line("Here is a script.", line)
    assert "does not run earnings" in out and out.startswith("Here is a script.")


# ⭐⭐ (2026-12-10, house gallery round 2) THE GALLERY'S READINGS, IN THE JS LANE'S OWN TERMS (Pine's rules 3, 4 and 9 went in
# with #4592; on the rig anchored-vwap-earnings was built on THIS lane and anchored on the first report it read).
def test_the_js_contract_carries_the_gallery_readings():
    text = sjs.contract()
    rules = text[text.index("## Rules"):]
    assert "17. " in rules and "the MOST RECENT bar where the event fires" in rules     # latest event
    assert "draw nothing and say so" in rules                                            # honest no-event fallback
    assert "18. " in rules and "INCLUDES this bar" in rules and "bar.ta.highest('high', 252)" in rules
    assert "19. " in rules and "`hline`" in rules and "0 * close" in rules              # a fixed guide is a level
    assert "20. " in rules and "PRICE swings" in rules
    assert "21. " in rules and "EVERY condition" in rules
