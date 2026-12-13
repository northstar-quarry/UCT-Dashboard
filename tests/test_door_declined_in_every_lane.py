"""⭐⭐ (2026-12-12, gate audit) A DECLINED REQUEST GETS ITS ANSWER IN EVERY LANE.

Merging two branches left the Pine lane's decline path reading a variable the other branch had removed: every Pine request the
model declined stopped with an error. No canary arm had a declined Pine turn, so none could have shown it. Held here for each
lane and each kind of decline: the turn ends with the assistant's own sentence, refused by name, and never raises. Stubs only."""
import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_capability_registry import _js, _pine, js_model, pine_model  # noqa: F401 -- fixtures by name
from tests.test_door_capable_lane import ask, bench, declines
from tests.test_door_pine_decline_to_js import tools_called
from tests.test_p2_truth_server import conv, model  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401
from tests.test_ai_edit_script_indicators import lane  # noqa: F401


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


SAID = "That needs tomorrow's close, which nobody has yet."
#: a plain decline, one that claims a limit the registry reads as false, and an empty one
REPLIES = [SAID, "Candles take at most four colours, so a gradient can't be drawn.", ""]


def _decline(reply):
    return {"disposition": "unsupported", "reply": reply, "not_built": []}


@pytest.mark.parametrize("reply", REPLIES)
@pytest.mark.parametrize("words", ["predict tomorrow's close", "build it in Pine with a map of every level",
                                   "a Pine script strategy that buys tomorrow's low"])
def test_PINE(pine_model, words, reply):                                              # noqa: F811
    pine_model["answers"] += [_decline(reply) for _ in range(4)]                      # (a member who names Pine gets one repair)
    trace: dict = {}
    r = _pine(words, trace)
    assert r["ok"] is False and r["gate"] == sc.DECLINED_GATE and trace["script"]["declined"] is True
    assert 1 <= len(pine_model["messages"]) <= sc.MAX_SCRIPT_CALLS
    assert not reply or r["reason"] or r.get("reply")


def test_PINE_named_by_the_member_is_asked_once_more_and_the_second_decline_stands(pine_model):  # noqa: F811
    pine_model["answers"] += [_decline(SAID), _decline(SAID)]
    trace: dict = {}
    r = _pine("build it in Pine with a map of every level", trace)
    assert len(pine_model["messages"]) == 2 and trace["script"]["named_pine_repaired"] is True and not r["ok"]


@pytest.mark.parametrize("reply", REPLIES)
@pytest.mark.parametrize("words", ["predict tomorrow's close", "colour candles with a gradient", "use JavaScript for a footprint"])
def test_JAVASCRIPT(js_model, words, reply):                                          # noqa: F811
    js_model["answers"] += [_decline(reply) for _ in range(4)]
    r = _js(words, {})
    assert r["ok"] is False and r.get("gate") and 1 <= len(js_model["messages"]) <= sjs.MAX_CALLS


@pytest.mark.parametrize("reply", REPLIES[:2])
@pytest.mark.parametrize("view", [None, "bench"])
def test_FORMULA_then_any_script_lane(conv, clean_env, model, lane, reply, view):     # noqa: F811
    client = model([declines(None, reply) for _ in range(4)])
    r = ask(conv, "predict tomorrow's close", bench() if view else None)
    assert isinstance(r, dict) and r.get("gate") != "model:unavailable"
    assert (r.get("reply") or r.get("reason") or "").strip()                          # the member reads something
    assert tools_called(client)[0] == dc.TOOL_NAME
