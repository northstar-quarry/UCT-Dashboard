"""⭐⭐ (2026-12-19, edit-fidelity baseline: 13 of 85 saved edits were whole rewrites, about 10 changed something nobody
asked for) AN EDIT OF THE WORKING SCRIPT CAN BE A PATCH (`script_js_conversation.apply_edits`, `EDIT_TOOL`,
`EDIT_PATCH_NOTE`): a few exact replacements the door applies, so every character the member did not mention stays.
Offered only on an edit turn; a first build is sent `TOOL` and the prompt it always was. DOOR_JS_EDIT_PATCH=off: as before."""
import json
from types import SimpleNamespace

import pytest

from api.services import definition_concierge as dc
from api.services import door_call_shape as shape
from api.services import door_self_verify as dsv
from api.services import script_js_conversation as sjs
from api.services.catalyst import cost_guard

PRIOR_SOURCE = """indicator({
  name: 'Fast and slow average',
  pane: 'price',
  inputs: {
    fast: { type: 'int', default: 10, label: 'Fast length' },
    slow: { type: 'int', default: 50, label: 'Slow length' },
  },
  outputs: {
    fast: { label: 'Fast', color: '#2962ff' },
    slow: { label: 'Slow', color: '#ff9800' },
  },
  compute(bar) {
    const fast = bar.sma(bar.close, bar.inputs.fast)
    const slow = bar.sma(bar.close, bar.inputs.slow)
    return { fast, slow }
  },
})
"""
PRIOR = {"lane": "js", "name": "Fast and slow average", "source": PRIOR_SOURCE}
ASK = "change the fast length to 21 and the slow length to 55"
EDITS = [{"old": "default: 10,", "new": "default: 21,"}, {"old": "default: 50,", "new": "default: 55,"}]
PATCHED = PRIOR_SOURCE.replace("default: 10,", "default: 21,").replace("default: 50,", "default: 55,")


# ---- apply_edits: the pure function ----
def test_two_edits_apply_and_every_other_character_stays():
    out, problem = sjs.apply_edits(PRIOR_SOURCE, EDITS)
    assert problem is None and out == PATCHED
    before, after = PRIOR_SOURCE.split("\n"), out.split("\n")
    assert len(before) == len(after)
    assert [i for i, (a, b) in enumerate(zip(before, after)) if a != b] == [4, 5]      # only the two lines named


def test_an_old_that_is_not_there_names_its_edit():
    out, problem = sjs.apply_edits(PRIOR_SOURCE, [EDITS[0], {"old": "default: 51,", "new": "default: 55,"}])
    assert out is None and problem.startswith("edit 2: its `old` text is not in the working script")


def test_an_old_that_is_there_twice_names_its_edit_and_the_count():
    out, problem = sjs.apply_edits(PRIOR_SOURCE, [{"old": "type: 'int'", "new": "type: 'float'"}])
    assert out is None and problem.startswith("edit 1: its `old` text occurs 2 times in the working script")
    assert "include more of the surrounding line" in problem


def test_no_fuzzy_match_a_different_space_is_not_there():
    out, problem = sjs.apply_edits(PRIOR_SOURCE, [{"old": "default:  10,", "new": "default: 21,"}])
    assert out is None and "edit 1" in problem and "not in the working script" in problem


@pytest.mark.parametrize("edits", [[], None, "default: 10,", {}])
def test_no_edits_is_a_problem(edits):
    assert sjs.apply_edits(PRIOR_SOURCE, edits) == (None, "`edits` holds no replacement")


def test_more_edits_than_the_list_takes_is_a_problem():
    many = [{"old": "default: 10,", "new": "default: 10,"}] * (sjs.EDITS_MAX + 1)
    out, problem = sjs.apply_edits(PRIOR_SOURCE, many)
    assert out is None and str(sjs.EDITS_MAX + 1) in problem and f"at most {sjs.EDITS_MAX}" in problem
    assert sjs.apply_edits(PRIOR_SOURCE, many[:sjs.EDITS_MAX])[1] is None                 # CONTROL: the most it takes


@pytest.mark.parametrize("edit", [{"old": "", "new": "x"}, {"old": "default: 10,"}, {"old": 3, "new": "x"}, "default",
                                  {"old": "default: 10,", "new": "x" * (sjs.EDIT_TEXT_MAX_CHARS + 1)},
                                  {"old": "x" * (sjs.EDIT_TEXT_MAX_CHARS + 1), "new": ""}])
def test_an_edit_of_the_wrong_shape_names_itself(edit):
    out, problem = sjs.apply_edits(PRIOR_SOURCE, [EDITS[0], edit])
    assert out is None and problem.startswith("edit 2: ")


def test_no_working_script_is_a_problem():
    assert sjs.apply_edits("", EDITS)[0] is None and sjs.apply_edits(None, EDITS)[0] is None


def test_a_crlf_script_takes_lf_edits_and_keeps_its_line_breaks():
    crlf = PRIOR_SOURCE.replace("\n", "\r\n")
    edit = {"old": "    const fast = bar.sma(bar.close, bar.inputs.fast)\n    const slow",
            "new": "    const fast = bar.ema(bar.close, bar.inputs.fast)\n    // the slow one\n    const slow"}
    out, problem = sjs.apply_edits(crlf, [edit])
    assert problem is None
    assert out == crlf.replace("bar.sma(bar.close, bar.inputs.fast)\r\n",
                               "bar.ema(bar.close, bar.inputs.fast)\r\n    // the slow one\r\n")
    assert "\n" not in out.replace("\r\n", "")                                             # never a lone LF
    # ...and an LF script takes CRLF edits, staying LF
    lf, problem = sjs.apply_edits(PRIOR_SOURCE, [{k: v.replace("\n", "\r\n") for k, v in edit.items()}])
    assert problem is None and "\r" not in lf and lf.replace("\n", "\r\n") == out


def test_edits_apply_in_order_each_on_the_text_as_it_then_stands():
    first = {"old": "default: 10,", "new": "default: 50,"}        # now `default: 50,` is there twice
    second = {"old": "default: 50,", "new": "default: 55,"}
    out, problem = sjs.apply_edits(PRIOR_SOURCE, [first, second])
    assert out is None and problem.startswith("edit 2: its `old` text occurs 2 times")
    assert "as it stands after the edits before it" in problem
    out, problem = sjs.apply_edits(PRIOR_SOURCE, [second, first])  # the other order holds
    assert problem is None and out == PRIOR_SOURCE.replace("default: 50,", "default: 55,").replace("default: 10,", "default: 50,")
    # an edit may replace what the edit before it wrote
    out, problem = sjs.apply_edits(PRIOR_SOURCE, [{"old": "default: 10,", "new": "default: 11,"},
                                                  {"old": "default: 11,", "new": "default: 12,"}])
    assert problem is None and out == PRIOR_SOURCE.replace("default: 10,", "default: 12,")


def test_an_edit_that_changes_nothing_is_returned_as_it_is():
    assert sjs.apply_edits(PRIOR_SOURCE, [{"old": "default: 10,", "new": "default: 10,"}]) == (PRIOR_SOURCE, None)


def test_overlapping_occurrences_count():
    out, problem = sjs.apply_edits("indicator({}) // aaa", [{"old": "aa", "new": "b"}])
    assert out is None and "occurs 2 times" in problem


# ---- the tool: `edits` only where an edit is offered it ----
def test_the_edit_tool_is_the_tool_with_edits_before_source():
    props, edit_props = sjs.TOOL["input_schema"]["properties"], sjs.EDIT_TOOL["input_schema"]["properties"]
    assert "edits" not in props and "edits" not in json.dumps(sjs.TOOL)
    assert [k for k in edit_props if k != "edits"] == list(props)
    assert list(edit_props).index("edits") + 1 == list(edit_props).index("source")
    assert all(edit_props[k] is props[k] for k in props)
    assert {k: v for k, v in sjs.EDIT_TOOL.items() if k != "input_schema"} == {k: v for k, v in sjs.TOOL.items() if k != "input_schema"}
    required = sjs.EDIT_TOOL["input_schema"]["required"]
    assert required == sjs.TOOL["input_schema"]["required"] and "source" not in required and "edits" not in required
    field = edit_props["edits"]
    assert (field["minItems"], field["maxItems"]) == (1, 12) and field["items"]["required"] == ["old", "new"]
    assert field["items"]["properties"]["old"]["maxLength"] == field["items"]["properties"]["new"]["maxLength"] == 4000


def test_the_edit_tool_goes_out_not_strict_like_the_tool():
    assert shape.strict_schema(sjs.EDIT_TOOL["input_schema"]) is None
    sent = shape.prepare({"model": dc.MODEL, "max_tokens": 100, "messages": [], "tools": [sjs.EDIT_TOOL],
                          "tool_choice": {"type": "tool", "name": sjs.TOOL_NAME}})["tools"][0]
    assert "strict" not in sent and "edits" in sent["input_schema"]["properties"]


@pytest.mark.parametrize("value,on", [(None, True), ("", True), ("on", True), ("1", True), ("0", False), ("false", False),
                                      ("off", False), ("no", False), (" OFF ", False)])
def test_the_switch(monkeypatch, value, on):
    monkeypatch.delenv(sjs.EDIT_PATCH_ENV, raising=False)
    if value is not None:
        monkeypatch.setenv(sjs.EDIT_PATCH_ENV, value)
    assert sjs.edit_patch_on() is on and sjs.offers_edit_patch(PRIOR) is on


def test_only_an_edit_of_a_source_is_offered_it(monkeypatch):
    monkeypatch.delenv(sjs.EDIT_PATCH_ENV, raising=False)
    assert sjs.offers_edit_patch(PRIOR)
    for prior in (None, {}, {"lane": "js", "name": "x", "source": ""}, {"lane": "js", "source": "  \n"}, {"source": None}):
        assert not sjs.offers_edit_patch(prior)
    assert not sjs.offers_edit_patch(PRIOR, {"source": "x", "errors": ["boom"], "round": 1})   # a sandbox-refused round


# ---- the prompt ----
CHART = {"sym": "AAPL", "tf": "D"}


def test_an_edit_prompt_says_it_once_after_the_edit_task_and_off_is_as_before(monkeypatch):
    monkeypatch.setenv(sjs.EDIT_PATCH_ENV, "off")
    off = sjs._messages(ASK, CHART, None, None, PRIOR)
    assert sjs._tool() is sjs.TOOL and sjs.EDIT_PATCH_NOTE not in json.dumps(off)
    monkeypatch.delenv(sjs.EDIT_PATCH_ENV)
    on = sjs._messages(ASK, CHART, None, None, PRIOR)
    assert sjs._tool() is sjs.EDIT_TOOL
    text, was = on[0]["content"], off[0]["content"]
    assert text.count(sjs.EDIT_PATCH_NOTE) == 1 and text.replace(sjs.EDIT_PATCH_NOTE, "") == was     # nothing else moved
    from api.services import script_conversation as sc
    task = sc.edit_text(PRIOR, "js")
    assert task + sjs.EDIT_PATCH_NOTE in text                                                # right after the edit task
    assert len(on) == len(off) == 1


@pytest.mark.parametrize("ask", ["a 20 day average of the close", "mark each new 50 day high with a green triangle"])
def test_a_first_build_prompt_is_byte_identical_on_and_off(monkeypatch, ask):
    monkeypatch.setenv(sjs.EDIT_PATCH_ENV, "off")
    off = json.dumps(sjs._messages(ask, CHART, None), sort_keys=True)
    off_tool, off_system = sjs._tool(), json.dumps(sjs.system_blocks(sjs._NAMED.get()), sort_keys=True)
    monkeypatch.delenv(sjs.EDIT_PATCH_ENV)
    sjs._messages(ASK, CHART, None, None, PRIOR)                   # an edit turn before it leaves nothing behind
    on = json.dumps(sjs._messages(ask, CHART, None), sort_keys=True)
    assert on == off and "`edits`" not in on
    assert sjs._tool() is sjs.TOOL is off_tool
    assert json.dumps(sjs.system_blocks(sjs._NAMED.get()), sort_keys=True) == off_system
    assert "edits" not in off_system                               # the system text never names it, on any turn


def test_a_sandbox_refused_round_of_an_edit_is_not_offered_it(monkeypatch):
    monkeypatch.delenv(sjs.EDIT_PATCH_ENV, raising=False)
    out = sjs._messages(ASK, CHART, {"source": PRIOR_SOURCE, "errors": ["it stopped"], "round": 1}, None, PRIOR)
    assert sjs._tool() is sjs.TOOL and sjs.EDIT_PATCH_NOTE not in json.dumps(out)


# ---- the call itself: which tool the model is sent ----
@pytest.fixture
def wire(monkeypatch):
    """The real `_call_model`, with the client's create captured."""
    from api.services import definition_conversation as dconv, engine
    sent = []

    def create(client, **kwargs):
        sent.append(kwargs)
        return SimpleNamespace(content=[], usage=SimpleNamespace(input_tokens=1, output_tokens=1))
    monkeypatch.setattr(dconv, "door_create", create)
    monkeypatch.setattr(engine, "_get_anthropic_client", lambda: object())
    return sent


def test_THE_CALL_an_edit_is_sent_the_edit_tool_and_a_first_build_the_tool(wire, monkeypatch):
    monkeypatch.delenv(sjs.EDIT_PATCH_ENV, raising=False)
    sjs._call_model(sjs._messages(ASK, CHART, None, None, PRIOR))
    sjs._call_model(sjs._messages("a 20 day average of the close", CHART, None))
    monkeypatch.setenv(sjs.EDIT_PATCH_ENV, "off")
    sjs._call_model(sjs._messages(ASK, CHART, None, None, PRIOR))
    assert [k["tools"] for k in wire] == [[sjs.EDIT_TOOL], [sjs.TOOL], [sjs.TOOL]]
    assert wire[0]["tools"][0] is sjs.EDIT_TOOL and wire[1]["tools"][0] is sjs.TOOL and wire[2]["tools"][0] is sjs.TOOL
    assert all(k["tool_choice"] == {"type": "tool", "name": sjs.TOOL_NAME} for k in wire)
    assert [sjs.EDIT_PATCH_NOTE in json.dumps(k["messages"]) for k in wire] == [True, False, False]


# ---- THE TURN ----
def _msg(answer):
    block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=10, output_tokens=20,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


@pytest.fixture
def model(monkeypatch):
    seen = {"messages": [], "answers": [], "tools": [], "verified": []}

    def fake(messages):
        seen["messages"].append(messages)
        seen["tools"].append([sjs._tool()])                        # what `_call_model` would send on this call
        return _msg(seen["answers"].pop(0)), 10, 20

    def verify(source, message, chart, bars=None):                 # the self-check: ran, found nothing
        seen["verified"].append(source)
        v = dsv.Verdict()
        v.ran = True
        return v
    monkeypatch.delenv(sjs.EDIT_PATCH_ENV, raising=False)
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(dsv, "verify_js", verify)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    return seen


def _turn(ask=ASK, prior=PRIOR, trace=None):
    return sjs.js_turn(ask, user_id="u1", chart=dict(CHART), cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", prior=dict(prior) if prior else None, trace=trace)


REPLY = "The fast length is now 21 and the slow length is now 55."


def test_THE_TURN_an_edit_answered_with_edits_ships_the_patched_script(model):
    model["answers"] += [{"disposition": "script", "reply": REPLY, "name": "Fast and slow average", "not_built": [],
                          "edits": [dict(e) for e in EDITS]}]
    trace = {}
    r = _turn(trace=trace)
    assert r.get("ok") and r.get("turn") == "js", r
    assert r["script"]["source"] == PATCHED
    kept = [line for line in PRIOR_SOURCE.split("\n") if "default:" not in line]
    assert [line for line in r["script"]["source"].split("\n") if "default:" not in line] == kept   # byte for byte
    assert len(model["messages"]) == 1 and model["tools"] == [[sjs.EDIT_TOOL]]
    assert trace["js"]["edit_patch"] == 2 and "edit_patch_failed" not in trace["js"] and trace["js"]["edit"] is True
    assert model["verified"] and set(model["verified"]) == {PATCHED}        # the self-check ran on the WHOLE patched program
    assert sjs.EDIT_PATCH_NOTE in model["messages"][0][0]["content"]


def test_THE_TURN_a_patch_that_does_not_apply_gets_one_repair_and_a_whole_program_ships(model):
    model["answers"] += [{"disposition": "script", "reply": REPLY, "not_built": [],
                          "edits": [{"old": "default: 12,", "new": "default: 21,"}]},
                         {"disposition": "script", "reply": REPLY, "not_built": [], "source": PATCHED}]
    trace = {}
    r = _turn(trace=trace)
    assert r.get("ok") and r["script"]["source"] == PATCHED, r
    assert len(model["messages"]) == 2 and model["tools"] == [[sjs.EDIT_TOOL], [sjs.EDIT_TOOL]]
    second = model["messages"][1]
    assert len(second) == len(model["messages"][0]) + 2
    repairs = [b for m in second for b in (m["content"] if isinstance(m["content"], list) else [])
               if b.get("type") == "tool_result"]
    assert len(repairs) == 1 and repairs[0]["is_error"] is True
    said = repairs[0]["content"]
    assert said.startswith("[js:edit-patch] edit 1: its `old` text is not in the working script")
    assert said.endswith("Send the corrected `edits`, or the whole program in `source`.")
    assert "Return the whole corrected program" not in said                 # one ask, never two that disagree
    replay = second[-2]["content"][0]
    assert replay["type"] == "tool_use" and replay["input"]["edits"] == [{"old": "default: 12,", "new": "default: 21,"}]
    assert "source" not in replay["input"]
    assert trace["js"]["edit_patch_failed"].startswith("edit 1: ") and "edit_patch" not in trace["js"]


def test_THE_TURN_a_failed_patch_then_corrected_edits_ships_too(model):
    model["answers"] += [{"disposition": "script", "reply": REPLY, "not_built": [],
                          "edits": [{"old": "type: 'int'", "new": "type: 'float'"}]},
                         {"disposition": "script", "reply": REPLY, "not_built": [], "edits": [dict(e) for e in EDITS]}]
    trace = {}
    r = _turn(trace=trace)
    assert r.get("ok") and r["script"]["source"] == PATCHED, r
    assert "occurs 2 times" in model["messages"][1][-1]["content"][0]["content"]
    assert trace["js"]["edit_patch"] == 2


def test_THE_TURN_a_failed_patch_on_the_last_call_ends_as_a_shape_failure(model, monkeypatch):
    monkeypatch.setattr(sjs, "shape_extra_fits", lambda: False)
    bad = {"disposition": "script", "reply": REPLY, "not_built": [], "edits": [{"old": "nowhere", "new": "x"}]}
    model["answers"] += [dict(bad), dict(bad)]
    trace = {}
    r = _turn(trace=trace)
    assert r.get("ok") is False and r.get("gate") == sjs.SHAPE_GATE, r
    assert len(model["messages"]) == 2
    assert "the `edits` did not apply (edit 1: " in trace["js"]["shape"]


def test_THE_TURN_a_whole_source_beside_edits_wins(model):
    whole = PRIOR_SOURCE.replace("default: 10,", "default: 21,")
    model["answers"] += [{"disposition": "script", "reply": "The fast length is now 21.", "not_built": [], "source": whole,
                          "edits": [{"old": "default: 50,", "new": "default: 99,"}]}]
    trace = {}
    r = _turn("change the fast length to 21", trace=trace)
    assert r.get("ok") and r["script"]["source"] == whole, r
    assert "edit_patch" not in trace["js"]


def test_THE_TURN_edits_that_change_nothing_are_an_unchanged_answer(model):
    model["answers"] += [{"disposition": "script", "reply": "What would you like changed?", "not_built": [],
                          "edits": [{"old": "default: 10,", "new": "default: 10,"}]}]
    trace = {}
    r = _turn("hmm", trace=trace)
    assert trace["js"].get("unchanged") is True and "script" not in r, r
    assert len(model["messages"]) == 1


def test_THE_TURN_a_question_about_the_script_never_applies_edits(model):
    model["answers"] += [{"disposition": "answer", "reply": "It does not repaint: every value is final at the bar's close.",
                          "not_built": [], "edits": [dict(e) for e in EDITS]}]
    trace = {}
    r = _turn("does it repaint?", trace=trace)
    assert trace["js"].get("answered") is True and "edit_patch" not in trace["js"] and "script" not in r, r


def test_THE_TURN_a_later_repair_replays_the_edits_never_a_program_the_writer_did_not_write(model, monkeypatch):
    """A patched answer sent back for something else (here: the reply left empty) is replayed as the writer sent it."""
    monkeypatch.setattr(sjs.script_reply, "model_reply", lambda *a, **k: {"usd": 0.0, "input": 0, "output": 0, "reply": ""})
    model["answers"] += [{"disposition": "script", "reply": " ", "not_built": [], "edits": [dict(e) for e in EDITS]},
                         {"disposition": "script", "reply": REPLY, "not_built": [], "edits": [dict(e) for e in EDITS]}]
    trace = {}
    r = _turn(trace=trace)
    assert r.get("ok") and r["script"]["source"] == PATCHED, r
    assert trace["js"].get("empty_reply") is True and len(model["messages"]) == 2
    replay, repair = model["messages"][1][-2]["content"][0], model["messages"][1][-1]["content"][0]
    assert replay["input"]["edits"] == EDITS and "source" not in replay["input"]
    assert repair["content"].endswith(sjs.PATCHED_REPAIR_TAIL) and "Return the whole corrected program" not in repair["content"]


def test_THE_TURN_switched_off_it_is_the_turn_it_was(model, monkeypatch):
    monkeypatch.setenv(sjs.EDIT_PATCH_ENV, "off")
    monkeypatch.setattr(sjs, "shape_extra_fits", lambda: False)
    patch = {"disposition": "script", "reply": REPLY, "not_built": [], "edits": [dict(e) for e in EDITS]}
    model["answers"] += [dict(patch), dict(patch)]
    trace = {}
    r = _turn(trace=trace)
    assert model["tools"] == [[sjs.TOOL], [sjs.TOOL]]
    assert all(sjs.EDIT_PATCH_NOTE not in json.dumps(m) and "[js:edit-patch]" not in json.dumps(m) for m in model["messages"])
    assert r.get("ok") is False and r.get("gate") == sjs.SHAPE_GATE         # `edits` is not read: no program came
    assert trace["js"]["shape"] == "the source is empty" and "edit_patch" not in trace["js"]
    assert model["messages"][1][-1]["content"][0]["content"] == "[js:shape] the source is empty. Return the whole corrected program."
    # CONTROL: a whole program ships as it always did
    model["answers"] += [{"disposition": "script", "reply": REPLY, "not_built": [], "source": PATCHED}]
    assert _turn()["script"]["source"] == PATCHED and model["tools"][-1] == [sjs.TOOL]


def test_THE_TURN_a_first_build_is_sent_the_tool_and_the_prompt_it_always_was(model, monkeypatch):
    ask = "a 10 day and a 50 day simple average of the close, each length a setting"
    built = {"disposition": "script", "reply": "A 10 day and a 50 day average of the close; each length is a setting.", "not_built": [],
             "source": PRIOR_SOURCE, "edits": [dict(e) for e in EDITS]}
    monkeypatch.setenv(sjs.EDIT_PATCH_ENV, "off")
    model["answers"] += [dict(built)]
    off = _turn(ask, None)
    monkeypatch.delenv(sjs.EDIT_PATCH_ENV)
    model["answers"] += [dict(built)]
    trace = {}
    on = _turn(ask, None, trace)
    assert model["tools"] == [[sjs.TOOL], [sjs.TOOL]] and len(model["messages"]) == 2      # one call each
    assert json.dumps(model["messages"][0], sort_keys=True) == json.dumps(model["messages"][1], sort_keys=True)
    assert sjs.EDIT_PATCH_NOTE not in json.dumps(model["messages"][1])
    assert on.get("ok") and off.get("ok") and on["script"]["source"] == off["script"]["source"] == PRIOR_SOURCE
    assert "edit_patch" not in trace["js"]                                   # `edits` on a first build is never read
