"""ALL THREE LANES DECLINED: THE JAVASCRIPT TURN'S REASON IS THE ONE THE MEMBER HEARS (2026-12-04, matrix A0391).

"colour the background blue when current session of the next scheduled earnings report is above its 20-bar average"
(EV-FNS-D0, a UCT series): the formula lane declined, then the JavaScript lane, then the Pine lane, and the member was
told Pine's "A Pine script here cannot read ... a formula does read it", pointing at the lane that had just declined.
The 2026-11-26 ruling (the script turn's reason over the formula's) predates the JavaScript lane; its reason, the turn
that knows the wider engine says why, is the JavaScript turn's too, and that turn reads UCT data. No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import _B, conv, emits, env, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane, writes  # noqa: F401 -- fixtures by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


ASK = "colour the background blue when current session of the next scheduled earnings report is above its 20-bar average"
ACCEPTS_JS = ["note.by", "offer", "script", "js"]
DAILY = {"sym": "CELH", "tf": "D"}
JS_REASON = ("The next report's session is a code (before the open or after the close), not an amount, so an average "
             "of it has no meaning; a background where the report falls before the open is something I can build.")
PINE_REASON = "A Pine script here cannot read UCT's series; a UCT formula or JavaScript indicator can read it."


def js_declines(reply=JS_REASON):
    answer = {"disposition": "unsupported", "name": "", "source": "", "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=100))


def tools_called(client):
    return [c["tools"][0]["name"] for c in client.calls]


def test_THE_CASE_the_javascript_reason_is_heard_over_pines(conv, clean_env, model, lane):
    client = model([emits(env(0, [], disposition="unsupported", reply="A formula cannot average a session code.")),
                    js_declines(), writes(disposition="unsupported", reply=PINE_REASON)])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME, sc.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is False and r["gate"] == sjs.DECLINED_GATE and r["reason"] == JS_REASON


def test_CONTROL_a_javascript_decline_with_no_words_leaves_pines_reason(conv, clean_env, model, lane):
    model([emits(env(0, [], disposition="unsupported", reply="A formula cannot average a session code.")),
           js_declines(reply=""), writes(disposition="unsupported", reply=PINE_REASON)])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert r["gate"] == sc.DECLINED_GATE and r["reason"] == PINE_REASON
    assert dc.js_said_why({"gate": sjs.DECLINED_GATE, "reason": JS_REASON}) is True
    assert dc.js_said_why({"gate": sjs.DECLINED_GATE, "reason": sjs.DECLINED_GATE}) is False
    assert dc.js_said_why({"gate": "script:rounds", "reason": JS_REASON}) is False
