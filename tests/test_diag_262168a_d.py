"""Grader diagnostics 262168a (2026-12-07), class D: two more drawing limits the formula lane claimed and the script
lanes do not have (a gradient fill, a per-event date label). Each hands the turn to the script lanes like #4158's.
Mutant: `ci/mutants/door-diag-262168a-d.json`.
"""
from __future__ import annotations

import httpx
import pytest

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_door_sweep_final2_classes_dec3 import provider, timed_out  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


LIMITS = ["The shading cannot deepen smoothly with distance, so it is one green and one red at a fixed transparency "
          "rather than a true gradient.",
          "A marker here can carry fixed text or the value of another line, so a per-cross date label is not something "
          "this chart can draw.",
          "A fill here takes one fixed transparency, so the shade cannot deepen as the gap widens."]


@pytest.mark.parametrize("sentence", LIMITS)
def test_D2_a_gradient_or_date_label_limit_is_a_lane_limit(sentence):
    result = {"ok": True, "turn": "patch", "disposition": "change", "reply": f"Shaded it. {sentence}"}
    assert dc.ok_with_lane_limit(result)
    assert sentence not in dc.without_lane_limit(result)["reply"]


@pytest.mark.parametrize("reply", ["A gradient fill from green to red shows the distance.",
                                   "Labels each cross with its date."])
def test_D2_CONTROL_a_built_gradient_is_not_a_limit(reply):
    assert not dc.ok_with_lane_limit({"ok": True, "turn": "patch", "disposition": "change", "reply": reply})


def test_D2_the_gradient_limit_reroutes_to_the_script_lane(conv, clean_env, provider, lane):
    client = provider([emits(env(0, [], disposition="answer", reply=LIMITS[0])),
                       timed_out(httpx.ReadTimeout("read"))])
    conv.converse("shade between price and the 50 SMA, deeper the further apart they are", user_id="u1",
                  view=empty_view(0), chart={"sym": "MSFT", "tf": "D"}, admin=True,
                  accepts=["note.by", "offer", "script", "js"])
    names = [c["tools"][0]["name"] for c in client.calls]
    assert names == [dc.TOOL_NAME, sjs.TOOL_NAME], names
