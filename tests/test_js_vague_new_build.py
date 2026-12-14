"""⭐⭐ (2026-12-14, set d ambiguous_clarify-D001/D004/D005/D007) A SHORT NEW ASK THAT SETTLES NOTHING, BUILT STRAIGHT AWAY,
GETS ONE SECOND LOOK (`script_js_conversation.vague_new_build` -> `VAGUE_REPAIR`)."""
import pytest

from api.services import script_js_conversation as sjs

BUILT = {"disposition": "script", "source": "indicator({})"}


@pytest.mark.parametrize("ask", ["show me where the smart money is buying", "show me the oil correlation",
                                 "colour code the volume", "key levels for today please", "draw the base"])
def test_the_four_set_d_asks_and_a_base_are_sent_back(ask):
    assert sjs.vague_new_build(BUILT, ask) is True


@pytest.mark.parametrize("ask", [
    "RSI 14 with 70 and 30 lines",                 # a number
    "plot the MACD",                               # a common name
    "show me the kaufman adaptive moving average",  # a library name
    "correlation of AAPL with SPY",                # tickers
    "key levels, you pick",                        # left to us
    "is it basing?",                               # a question is not a build ask
    "colour the candles blue when the close is above the twenty day average and red below it please",  # long: a rule
    "pivot points for today",
    "colour up bars teal and down bars red",       # a rule in few words
    "plot the close in a pane",                    # no vague idea at all
    "draw the range with a heavy loop",
    "buy signal when price breaks out",
])
def test_CONTROL_asks_that_settle_something_are_not(ask):
    assert sjs.vague_new_build(BUILT, ask) is False


def test_CONTROL_only_a_new_build_is_judged():
    ask = "colour code the volume"
    assert sjs.vague_new_build({"disposition": "clarify"}, ask) is False
    assert sjs.vague_new_build(BUILT, ask, prior="indicator({})") is False
    assert sjs.vague_new_build(BUILT, ask, picture={"b64": "x"}) is False


def test_the_repair_offers_the_way_out_of_a_standard_reading():
    assert "clarify" in sjs.VAGUE_REPAIR and "standard reading" in sjs.VAGUE_REPAIR


# ---- THE TURN: the check is wired where a build would ship, once, and a clarify answer ends the turn as a question ----
from types import SimpleNamespace  # noqa: E402

from api.services.catalyst import cost_guard  # noqa: E402
from api.services import definition_concierge as dc  # noqa: E402

GOOD = "indicator({ name: 'x', outputs: { a: {} }, compute(bar) { return { a: bar.close } } })"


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


def _turn(ask):
    return sjs.js_turn(ask, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1")


def test_THE_TURN_a_vague_build_is_sent_back_once_and_its_question_is_asked(model):
    model["answers"] += [{"disposition": "script", "source": GOOD, "reply": "Built key levels."},
                         {"disposition": "clarify", "reply": "Which levels?",
                          "questions": [{"id": "kind", "text": "Which levels should I draw?",
                                         "choices": ["Prior day high/low/close", "Pivot points", "Swing highs/lows"]}]}]
    r = _turn("key levels for today please")
    assert len(model["messages"]) == 2
    assert "[js:clarify] These few words" in str(model["messages"][1][-1]["content"])
    assert r.get("turn") == "question" and r.get("disposition") == "clarify"


def test_THE_TURN_the_same_build_again_ships_the_second_time(model):
    model["answers"] += [{"disposition": "script", "source": GOOD, "reply": "Built it."},
                         {"disposition": "script", "source": GOOD, "reply": "Built it."}]
    r = _turn("colour code the volume")
    assert len(model["messages"]) == 2 and r.get("ok") and r.get("turn") != "question"


def test_CONTROL_THE_TURN_a_settled_ask_ships_on_the_first_call(model):
    model["answers"] += [{"disposition": "script", "source": GOOD, "reply": "Built it."}]
    r = _turn("colour up bars teal and down bars red")
    assert len(model["messages"]) == 1 and r.get("ok")


@pytest.mark.parametrize("text, yes_no", [
    ("Which levels should I draw?", False),
    ("What should I build for smart money?", False),
    ("How should I colour the volume?", False),
    ("Want me to build the 20-day correlation with USO?", True),
    ("I can plot prior-day levels. Shall I build that?", True),
    ("Which one? Should I draw the pivots?", True),
])
def test_a_choice_question_using_should_I_is_not_a_yes_no_offer(text, yes_no):
    assert sjs.offers_yes_no(text) is yes_no

