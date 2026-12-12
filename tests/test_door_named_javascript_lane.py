"""THE LANE THE MEMBER NAMES IS THE LANE THAT ANSWERS (2026-12-04, capability matrix dev slice 2, B0030 / B0072).

"plot the 20 SMA as crosses as a JavaScript indicator" and "label every new 20-bar high with its price as a JavaScript
indicator" went to the Pine lane (a style word and a label word are script words), which wrote Pine and told the member
"this tool writes Pine only", though the browser had said it runs JavaScript. Held: named JavaScript, on a browser that
runs it, is the JavaScript lane's first; a negated mention ("in Pine, not JavaScript") routes as before.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import _B, conv, emits, env, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name

DAILY = {"sym": "AAPL", "tf": "D"}
ACCEPTS_JS = ["note.by", "offer", "script", "js"]
ASKS = ["plot the 20 SMA as crosses as a JavaScript indicator",
        "label every new 20-bar high with its price as a JavaScript indicator"]


#: (2026-12-12, #4890) the source answers the asked "20-bar" / "20 SMA": a build without the member's number is itself a
#: finding (`door_self_verify.missing_conditions`), which this lane test is not about
SOURCE_20 = RANGE_JS.replace("default: 14", "default: 20")


def js_writes(reply="Plots the 20-bar simple average of the close as crosses."):
    answer = {"disposition": "script", "name": "20 SMA crosses", "source": SOURCE_20, "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def tools_called(client):
    return [c["tools"][0]["name"] for c in client.calls]


@pytest.mark.parametrize("words", ASKS + ["write it in JS", "a js script for the RSI", "use JavaScript for this"])
def test_THE_DETECTOR_names_javascript(words):
    assert dc.asks_for_javascript(words), words


@pytest.mark.parametrize("words", ["plot JS close", "add the JS ticker", "write it in Pine, not JavaScript",
                                   "Pine instead of JS please", "do it without javascript", "plot the 20 SMA", "", None])
def test_CONTROL_a_bare_or_negated_mention_names_nothing(words):
    assert not dc.asks_for_javascript(words), words


@pytest.mark.parametrize("words", ASKS)
def test_THE_CASE_named_javascript_is_answered_by_the_javascript_lane(conv, clean_env, model, lane, words):
    assert sc.wants_script(words)                       # the precondition: a script word sent it to the Pine lane
    client = model([js_writes()])
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js"
