"""SOMETHING NEW IN ITS OWN PANE, ASKED OF A SCRIPT, IS PART OF THAT SCRIPT (2027-01-01, long_conversation-015).

One output can name its own pane, so "plot a stochastic in its own pane" on a JavaScript indicator is an edit of it. Until today the
door wrote it apart, as a second indicator (2026-12-04, from before an output could name a pane), and said "one indicator
draws in one place": the writer had built both in one, and the next change to the bands drew without it. No paid calls.
"""
from __future__ import annotations

import pytest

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


@pytest.mark.parametrize("words", ["also add the VIX in its own pane", "plot a stochastic in its own pane", "plot the MACD in a new pane"])
def test_THE_CASE_a_new_pane_is_an_edit_of_the_working_script(conv, clean_env, model, lane, words):
    client = model([js_writes("Advancing issues", "Added it in a pane of its own.")])
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=ACCEPTS_JS, script=WORKING)
    assert r["ok"] is True and r["turn"] == "js", (r.get("gate"), r.get("reason"))
    assert "the advancing issues indicator" in str(client.calls[0]["messages"])       # the working script is edited
    assert dc.SECOND_INDICATOR_LINE not in r["reply"]
    assert not r["script"].get("companion")


def test_CONTROL_moving_the_script_itself_is_still_an_edit_of_it(conv, clean_env, model, lane):
    client = model([js_writes("Advancing issues", "Moved it to its own pane.")])
    r = conv.converse("move it to its own pane", user_id="u1", view=empty_view(0), chart=DAILY, admin=True,
                      accepts=ACCEPTS_JS, script=WORKING)
    assert "the advancing issues indicator" in str(client.calls[0]["messages"])       # the working script is edited
    assert dc.SECOND_INDICATOR_LINE not in str(r.get("reply"))
