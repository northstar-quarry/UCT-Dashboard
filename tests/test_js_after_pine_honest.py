"""2026-12-09 frontier run (lane_specific-018): a JavaScript answer after the Pine lane declined never says UCT has no
Pine. The note rides on the JS request only when the turn was handed on from a Pine decline."""
import pytest
from api.services import script_js_conversation as sjs


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


def _content(**kw):
    return sjs._messages("Pine: use varip to count intrabar ticks", {"sym": "SPY", "tf": "5"}, None, **kw)[0]["content"]


def test_after_a_pine_decline_the_js_request_carries_the_honest_note():
    text = _content(after_pine=True)
    assert sjs.AFTER_PINE_NOTE.strip() in text
    assert "never say or imply that UCT has no Pine" in text


def test_CONTROL_an_ordinary_js_request_carries_no_such_note():
    assert "UCT does write Pine" not in _content()


#: a Pine name the note could give as an example of what UCT does not support, and the capability that serves it
_EXAMPLE_NAMES = {"`varip`": "varip", "`map.": "collections:map", "`matrix.": "collections:matrix",
                  "`polyline.": "obj:polyline", "`enum`": "enum", "`calc_bars_count`": "calc-bars"}


def test_the_note_never_gives_an_admitted_pine_feature_as_unsupported():
    """(2026-12-23, engine 145) `varip`, maps, polylines, enums and `calc_bars_count` run for a member's own script, so
    the note's example of what UCT does not support is never one of them while the engine admits it."""
    import json
    from api.services import runtime_definitions
    with open(runtime_definitions.ALLOWLIST_PATH, encoding="utf-8") as f:
        caps = json.load(f)["capabilities"]
    admitted = {k for k, v in caps.items() if isinstance(v, dict) and v.get("admitted") is True}
    assert "varip" in admitted                    # CONTROL: the rail reads the engine's own list, which names it
    for name, cap in _EXAMPLE_NAMES.items():
        assert not (cap in admitted and name in sjs.AFTER_PINE_NOTE), name


# ── end to end: the hand-off's JavaScript call carries the note; a JavaScript call that is not a hand-off does not ──
from tests.test_door_pine_decline_to_js import (AAPL, ACCEPTS_JS, ASK, js_writes,  # noqa: E402
                                                pine_declines)
from tests.test_p2_truth_server import conv, empty_view, model  # noqa: E402,F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name
from tests.test_ai_edit_script_indicators import lane  # noqa: E402,F401 -- fixture by name


def test_the_handed_on_javascript_call_carries_the_note(conv, clean_env, model, lane):
    client = model([pine_declines(), js_writes()])
    conv.converse(ASK, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert "UCT does write Pine" in str(client.calls[1]["messages"])
    assert "UCT does write Pine" not in str(client.calls[0]["messages"])


def test_CONTROL_a_javascript_request_by_name_carries_no_note(conv, clean_env, model, lane):
    client = model([js_writes()])
    conv.converse("plot the 20 SMA as crosses as a JavaScript indicator", user_id="u1", view=empty_view(0),
                  chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert len(client.calls) == 1 and "UCT does write Pine" not in str(client.calls[0]["messages"])
