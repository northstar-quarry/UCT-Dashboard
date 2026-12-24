"""UCT Agent on the Screener's page of boards: the refusal for UCT's own ratings (F-16) and what may be asked there.

The Agent never reads or screens on UCT's ratings; the Screener page does, and its Create takes a sentence. So on a page of
boards (app/src/agent/capabilities/screenerBoard.js) a change to the board is never mistaken for a screen, and a screen on a
rating goes to Create in the member's words. Everywhere else the refusal stands as it was
(tests/test_uct_agent_w11_repair_b.py).
"""
import json
import pathlib
import re

import pytest

from api.services.uct_agent import turn
from tests.test_uct_agent import _resp, caller_of, env
from tests.test_uct_agent_w11_repair_b import ALL, CTX2, SCREEN, _screen_op

STR = {"type": ["string", "null"]}
INT = {"type": ["integer", "null"]}


def _cap(name, props):
    return {"name": name, "domain": "screener", "target": "screenerBoard", "risk": "local", "reversible": True, "summary": name, "hints": None,
            "args": {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}}


BOARD = [_cap("screener.addWidget", {"widget": {"type": "string"}, "screen": STR, "follow": INT, "tab_of": INT}),
         _cap("screener.create", {"words": {"type": "string"}}),
         _cap("screener.openBoard", {"board": {"type": "string"}, "start": STR}),
         _cap("screener.changeWidget", {"widget": {"type": "integer"}, "change": {"type": "string"}, "other": INT}),
         {**_cap("screener.openSaved", {"screen": {"type": "string"}, "choose": STR}), "target": "screenerPage"}]
CTX = {**CTX2, "screenerBoard": [{"ref": "s4", "label": "The Screener board", "board": "Morning"}], "screenerPage": [{"ref": "s5", "label": "The Screener page"}]}
RS = "now only the ones with rs rank over 90"
ADD = {"action": "screener.addWidget", "target": "s4", "args": {"widget": "Results", "screen": "UCT RS Leaders", "follow": None, "tab_of": None}}


@pytest.fixture(autouse=True)
def _no_cost(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)


def ask(message, planned, caps=ALL + BOARD, context=CTX):
    c = caller_of(_resp(planned))
    out = turn.run_turn(message=message, context=context, history=[], capabilities=caps, caller=c)
    assert out["usage"]["model_calls"] == 1
    return out["envelope"]


@pytest.mark.parametrize("message", ["add another list with the rs leaders on it", "put the rs leaders in a new list on the right"])
def test_a_widget_whose_words_name_a_rating_is_added(message):
    e = ask(message, env("apply", ops=[ADD]))
    assert e["disposition"] == "apply" and [o["action"] for o in e["ops"]] == ["screener.addWidget"]
    assert e["ops"][0]["args"]["screen"] == "UCT RS Leaders"


@pytest.mark.parametrize("planned", [_screen_op("rs_line_trend"), env("answer", reply="Here are some names with a high RS rank: ...")])
def test_a_screen_on_a_rating_goes_to_create_in_the_members_words(planned):
    e = ask(RS, planned)
    assert e["disposition"] == "apply" and not e["reply"]
    assert [(o["action"], o["target"], o["args"]) for o in e["ops"]] == [("screener.create", "s4", {"words": RS})]


def test_what_create_was_going_to_get_stays_the_models():
    e = ask(RS, env("apply", ops=[{"action": "screener.create", "target": "s4", "args": {"words": "stocks with RS rank over 90, tight"}}]))
    assert e["ops"][0]["args"] == {"words": "stocks with RS rank over 90, tight"}


def test_a_board_change_beside_a_screen_does_not_carry_the_screen_through():
    both = json.loads(json.dumps(env("apply", ops=[ADD])))
    both["ops"] = both["ops"] + _screen_op("rs_line_trend")["ops"]
    assert [o["action"] for o in ask(RS, both)["ops"]] == ["screener.create"]


def _op(name, target="s4", **args):
    return {"action": f"screener.{name}", "target": target, "args": args}


OPEN, REMOVE = _op("openBoard", board="Swing", start=None), _op("changeWidget", widget=2, change="remove", other=None)
LEADERS = _op("openSaved", "s5", screen="UCT RS Leaders", choose=None)
RUN = _screen_op("rs_line_trend")["ops"][0]
NAMES = "The strongest are NVDA, PLTR and VRT."
ASK = "show me stocks with rs rank over 90"
WHICH = {"text": "Which one: left or right?", "choices": ["left", "right"]}


@pytest.mark.parametrize("planned", [
    env("answer", reply=NAMES, ops=[ADD]), env("answer", reply=NAMES, ops=[REMOVE]), env("clarify", question={"text": NAMES, "choices": []}, ops=[ADD]),
    env("apply", reply=NAMES, ops=[ADD]), env("apply", reply=NAMES, ops=[OPEN]), env("apply", reply=NAMES, ops=[LEADERS]),
])
def test_a_board_step_that_does_not_answer_the_words_carries_nothing_through(planned):
    e = ask(ASK, planned)
    assert [(o["action"], o["args"]) for o in e["ops"]] == [("screener.create", {"words": ASK})]
    assert "NVDA" not in json.dumps(e)


def test_the_models_own_words_never_come_with_a_board_step():
    e = ask("make the list with the rs leaders wider", env("apply", reply=NAMES, ops=[_op("changeWidget", widget=1, change="wider", other=None)]))
    assert [o["action"] for o in e["ops"]] == ["screener.changeWidget"] and e["reply"] == ""


@pytest.mark.parametrize("message", ["remove the rs rank list", "drop the rs leaders list", "keep the rs rank list and close the others"])
def test_a_question_about_which_list_is_asked(message):
    e = ask(message, env("clarify", question=WHICH))
    assert e["disposition"] == "clarify" and e["question"]["text"] == WHICH["text"] and not e["ops"]
    e = ask(message, env("apply", ops=[REMOVE]))
    assert [o["action"] for o in e["ops"]] == ["screener.changeWidget"]


BOTH = "open my Swing board and show me stocks with rs rank over 90"


def test_the_board_half_of_a_request_is_done_and_create_gets_the_other():
    e = ask(BOTH, env("apply", reply=NAMES, ops=[OPEN, RUN]))
    assert [o["action"] for o in e["ops"]] == ["screener.openBoard", "screener.create"] and e["reply"] == ""
    assert e["ops"][1]["args"] == {"words": BOTH} and e["ops"][1]["target"] == "s4"
    e = ask(BOTH, env("apply", reply=NAMES, ops=[OPEN, RUN, _op("create", words="leaders")]))
    assert [o["args"] for o in e["ops"] if o["action"] == "screener.create"] == [{"words": BOTH}]      # once, in their words


def test_the_half_nobody_can_do_is_said():
    e = ask(BOTH, env("apply", reply=NAMES, ops=[OPEN, RUN]), ALL + [c for c in BOARD if c["name"] != "screener.create"])
    assert [o["action"] for o in e["ops"]] == ["screener.openBoard"] and e["reply"] == turn.BOARD_HALF_ONLY
    # a screen of the model's own beside a step on the list they named: they asked for no stocks, so nothing is made
    e = ask("make the list with the rs leaders wider", env("apply", reply=NAMES, ops=[_op("changeWidget", widget=1, change="wider", other=None), RUN]))
    assert [o["action"] for o in e["ops"]] == ["screener.changeWidget"] and e["reply"] == turn.BOARD_HALF_ONLY


RS_LIST = _op("addWidget", widget="Results", screen="UCT RS Leaders", follow=None, tab_of=None)
RIGHT = _op("changeWidget", widget=5, change="right", other=None)
A_CHART = _op("addWidget", widget="Chart", screen=None, follow=None, tab_of=None)


@pytest.mark.parametrize("planned", [[RUN], [RS_LIST], [RS_LIST, RIGHT], [LEADERS]])
def test_a_new_list_on_a_rating_goes_to_create_and_no_other_screen_stands_in_for_it(planned):
    message = "add a list of stocks with rs rank over 90 next to the chart"
    e = ask(message, env("apply", reply=NAMES, ops=planned))
    assert [(o["action"], o["args"]) for o in e["ops"]] == [("screener.create", {"words": message})]


@pytest.mark.parametrize("planned,left", [([OPEN], ["openBoard"]), ([OPEN, RS_LIST], ["openBoard"]), ([OPEN, RS_LIST, RIGHT], ["openBoard"]), ([OPEN, LEADERS], ["openBoard"]),
                                          ([OPEN, RS_LIST, A_CHART], ["openBoard", "addWidget"])])
def test_create_gets_the_other_half_even_when_the_model_left_it_out(planned, left):
    e = ask(BOTH, env("apply", reply=NAMES, ops=planned))
    assert [o["action"] for o in e["ops"]] == [*(f"screener.{n}" for n in left), "screener.create"] and e["reply"] == ""
    assert e["ops"][-1]["args"] == {"words": BOTH}


def test_a_list_named_by_its_rating_is_added_and_changed_without_a_word_more():
    e = ask("add the rs leaders list on the right", env("apply", ops=[RS_LIST, RIGHT]))
    assert [o["action"] for o in e["ops"]] == ["screener.addWidget", "screener.changeWidget"] and e["reply"] == ""
    e = ask("make the list with the top 10 rs names wider", env("apply", ops=[_op("changeWidget", widget=1, change="wider", other=None)]))
    assert [o["action"] for o in e["ops"]] == ["screener.changeWidget"] and e["reply"] == ""


@pytest.mark.parametrize("message", ["put the rs leaders screen on my list", "show the rs leaders screen in this list"])
def test_a_screen_named_by_the_member_is_opened(message):
    e = ask(message, env("apply", ops=[LEADERS]))
    assert [(o["action"], o["target"]) for o in e["ops"]] == [("screener.openSaved", "s5")]
    e = ask(message, env("apply", ops=[LEADERS]), context={k: v for k, v in CTX.items() if k != "screenerBoard"})
    assert e["ops"] == [] and e["reply"].startswith("I didn't run it:")


def test_a_client_cannot_call_a_screen_a_board_step():
    lying = [{**c, "target": "screenerBoard"} if c["name"] == "screener.run" else c for c in ALL] + BOARD
    e = ask("rank by rs rank", env("apply", ops=[{**RUN, "target": "s4"}]), lying)
    assert "screener.run" not in [o["action"] for o in e["ops"]]


def test_the_boards_actions_are_the_ones_the_browser_has():
    src = (pathlib.Path(__file__).parents[1] / "app/src/agent/capabilities/screenerBoard.js").read_text(encoding="utf-8")
    assert set(re.findall(r"name: '(screener\.\w+)'", src)) == turn.SCREENER_BOARD_ACTIONS


@pytest.mark.parametrize("caps,context", [(ALL, CTX2), (ALL, CTX), (ALL + BOARD, CTX2), (ALL + BOARD[:1], CTX)])
def test_without_a_board_that_can_create_the_refusal_stands(caps, context):
    e = ask(RS, _screen_op("rs_line_trend"), caps, context)
    assert e["ops"] == [] and e["reply"].startswith("I didn't run it: UCT Agent can't screen on")


def test_one_stocks_rating_is_not_a_screen_to_create():
    e = ask("show me the composite rating for NVDA", _screen_op("chg_pct_3m"))
    assert e["ops"] == [] and e["reply"].startswith("I didn't run it:")


def test_a_board_action_named_in_the_plan_must_have_been_offered():
    # `target` decides, never the name: the browser says which of its actions are the board's
    fake = {**BOARD[0], "target": "screener"}
    e = ask("add a list of stocks with rs rank over 90", env("apply", ops=[{**ADD, "target": "screener"}]), [*ALL, fake], CTX)
    assert e["ops"] == [] and e["reply"].startswith("I didn't run it:")
    assert SCREEN["target"] == "screener"
