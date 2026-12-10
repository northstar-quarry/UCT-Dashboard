"""⭐⭐ (2026-12-09, plan D2) BIG IDEAS BUILT IN PARTS: the parts a script build CAN do but left for the next turn for size
are `deferred`, data the turn result carries (the dock asks for them by itself). `not_built` keeps meaning "cannot be
built here". Each rail carries its CONTROL. No paid calls: every model call is a scripted stub."""
from __future__ import annotations

import pytest

from api.services import output_budget as ob
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import _B, conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import CHART, GOOD, TABLE_REQUEST, lane  # noqa: F401 -- fixtures by name
from tests.test_script_js_conversation import GOOD as JS_GOOD, _turn as js_turn, model as js_model  # noqa: F401


# ── 1. the schema ────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("tool", [sc.TOOL, sjs.TOOL])
def test_both_script_tools_offer_an_optional_deferred_list(tool):
    schema = tool["input_schema"]
    d = schema["properties"]["deferred"]
    assert d["type"] == "array" and d["maxItems"] == 4 and d["items"] == {"type": "string", "maxLength": 140}
    assert "deferred" not in schema["required"]                        # optional
    assert "not_built" in schema["required"]                           # CONTROL: the old field is untouched
    assert "CAN build" in d["description"] and "not_built" in d["description"]


def test_the_two_lanes_hold_ONE_schema():
    assert sjs.TOOL["input_schema"]["properties"]["deferred"] is sc.DEFERRED_PROPERTY


def test_the_formula_patch_contract_is_untouched():
    from api.services import definition_conversation as dconv
    assert "deferred" not in str(dconv.anthropic_tool()["input_schema"])


# ── 2. the cleaning ──────────────────────────────────────────────────────────────────────────────────────────────
def test_deferred_is_cleaned_like_not_built():
    long = "x" * 300
    got = sc.deferred_of({"deferred": ["  the stage\n table. ", None, "exit markers;", long]})
    assert got == ["the stage table", "exit markers", "x" * 140]
    assert sc.deferred_of({"deferred": ["exit markers", "Exit markers."]}) == ["exit markers"]   # never said twice
    # at most four kept items are read, as `not_built_of` reads them
    assert sc.deferred_of({"deferred": list("abcdefg")}) == list("abcd")


@pytest.mark.parametrize("answer", [None, {}, {"deferred": []}, {"deferred": "a part"}, {"deferred": [None, 7, " "]},
                                    "not a dict", {"not_built": ["send a text"]}])
def test_no_deferred_parts_is_an_empty_list_and_never_raises(answer):
    assert sc.deferred_of(answer) == []
    assert "deferred" not in sc.with_deferred({"ok": True}, answer)


def test_CONTROL_a_named_part_is_carried():
    assert sc.with_deferred({"ok": True}, {"deferred": ["the table"]}) == {"ok": True, "deferred": ["the table"]}


# ── 3. the budget note ───────────────────────────────────────────────────────────────────────────────────────────
def test_the_budget_note_puts_postponed_parts_in_deferred_and_names_them_in_one_sentence():
    note = ob.budget_note()
    for part in ("CORE only", "`deferred`", "`not_built`", "ONE short sentence", "offer to add them next turn",
                 "Never answer with nothing"):
        assert part in note, part
    assert "`deferred`" in ob.CORE_ONLY_NOTE and "next turn" in ob.CORE_ONLY_NOTE


def test_CONTROL_a_light_ask_carries_no_note_at_all():
    assert ob.budget_text("plot the 20 EMA") == ""


# ── 4. the route result ──────────────────────────────────────────────────────────────────────────────────────────
def _pine_writes(deferred=None):
    answer = {"disposition": "script", "reply": "Marks stage 1.", "name": "Stages", "pine": GOOD, "not_built": []}
    if deferred is not None:
        answer["deferred"] = deferred
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def _ask(conv):
    return conv.converse(TABLE_REQUEST, user_id="u1", view=empty_view(0), chart=CHART, admin=True,
                         accepts=["note.by", "offer", "script"])


def test_a_pine_build_returns_its_deferred_parts_as_data(conv, clean_env, model, lane):
    model([_pine_writes(["the stage table", "exit markers."])])
    r = _ask(conv)
    assert r["ok"] is True and r["turn"] == "script" and r["deferred"] == ["the stage table", "exit markers"]


def test_CONTROL_a_pine_build_with_nothing_deferred_has_no_key(conv, clean_env, model, lane):
    model([_pine_writes([])])
    r = _ask(conv)
    assert r["ok"] is True and r["turn"] == "script" and "deferred" not in r


def test_a_js_build_returns_its_deferred_parts_as_data(js_model):
    js_model["answers"].append({"disposition": "script", "name": "Rev", "source": JS_GOOD, "reply": "Revenue.",
                                "not_built": [], "deferred": ["a growth table", "  "]})
    r = js_turn()
    assert r["ok"] and r["turn"] == "js" and r["deferred"] == ["a growth table"]


def test_CONTROL_a_js_build_with_no_deferred_field_has_no_key(js_model):
    js_model["answers"].append({"disposition": "script", "name": "Rev", "source": JS_GOOD, "reply": "Revenue."})
    r = js_turn()
    assert r["ok"] and "deferred" not in r


def test_a_decline_carries_no_deferred_parts(js_model):
    js_model["answers"].append({"disposition": "unsupported", "reply": "UCT has no tick data.", "deferred": ["x"]})
    r = js_turn()
    assert not r["ok"] and "deferred" not in r
