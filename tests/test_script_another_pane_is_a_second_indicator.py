"""SOMETHING NEW IN ITS OWN PANE, ASKED OF A SCRIPT, IS A SECOND INDICATOR (2026-12-04, capability matrix Set H HD026).

With a JavaScript indicator as the working script, "also add the VIX in its own pane" was answered "an indicator draws
everything in one pane, so this script cannot also give the VIX a separate pane", with two ways forward and neither
taken. One indicator draws in one pane: the door writes the new one as an indicator of its own (no prior script), says
so, and the working script is not rewritten. "move it to its own pane" stays an edit of the script. No paid calls.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_p2_truth_server import _B, conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

DAILY = {"sym": "SPY", "tf": "D"}
ACCEPTS_JS = ["note.by", "offer", "script", "js"]
WORKING = {"lane": "js", "source": "// the advancing issues indicator" + chr(10) + RANGE_JS, "name": "Advancing issues"}


def js_writes(name, reply):
    answer = {"disposition": "script", "name": name, "source": RANGE_JS, "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def test_THE_CASE_the_vix_is_written_as_an_indicator_of_its_own(conv, clean_env, model, lane):
    client = model([js_writes("VIX", "Draws the VIX close in its own pane.")])
    r = conv.converse("also add the VIX in its own pane", user_id="u1", view=empty_view(0), chart=DAILY, admin=True,
                      accepts=ACCEPTS_JS, script=WORKING)
    assert r["ok"] is True and r["turn"] == "js", (r.get("gate"), r.get("reason"))
    assert dc.SECOND_INDICATOR_LINE in r["reply"]
    assert "the advancing issues indicator" not in str(client.calls[0]["messages"])   # written fresh, not as an edit


def test_CONTROL_moving_the_script_itself_is_still_an_edit_of_it(conv, clean_env, model, lane):
    client = model([js_writes("Advancing issues", "Moved it to its own pane.")])
    r = conv.converse("move it to its own pane", user_id="u1", view=empty_view(0), chart=DAILY, admin=True,
                      accepts=ACCEPTS_JS, script=WORKING)
    assert "the advancing issues indicator" in str(client.calls[0]["messages"])       # the working script is edited
    assert dc.SECOND_INDICATOR_LINE not in str(r.get("reply"))
