"""The door's call shape (`api/services/door_call_shape.py`): auto + strict where the schema allows + an instruction naming
the tool, adaptive thinking, one bounded re-ask, and the model's own blocks (thinking first) replayed through a repair.

The suite pins `DOOR_CALL_SHAPE=forced` (conftest) for the door tests written against the forced call; every test here
sets the shape it means."""
from types import SimpleNamespace as NS

import json
import pytest

from api.services import door_call_shape as shape


@pytest.fixture
def auto(monkeypatch):
    monkeypatch.setenv(shape.SHAPE_ENV, "auto")
    for k in shape.STATS:
        shape.STATS[k] = 0
    shape._REPLAY.clear()
    shape._FLOOR.clear()
    yield


TOOL = {"name": "emit_x", "description": "d",
        "input_schema": {"type": "object", "required": ["a", "b"],
                         "properties": {"a": {"type": "integer", "minimum": 0}, "b": {"type": "string", "maxLength": 9}}}}


def request():
    return {"model": "claude-opus-5", "max_tokens": 100, "system": "s", "tools": [TOOL],
            "tool_choice": {"type": "tool", "name": "emit_x"}, "messages": [{"role": "user", "content": "build it"}]}


def tool_msg(i="tu_1", inp=None, thinking=True):
    blocks = ([NS(type="thinking", thinking="why", signature="sig-1")] if thinking else []) + \
             [NS(type="tool_use", id=i, name="emit_x", input=inp or {"a": 1})]
    return NS(content=blocks, usage=NS(input_tokens=10, output_tokens=20, cache_read_input_tokens=0,
                                       cache_creation_input_tokens=0))


def text_msg():
    return NS(content=[NS(type="text", text="Here is what I would build")],
              usage=NS(input_tokens=5, output_tokens=7, cache_read_input_tokens=0, cache_creation_input_tokens=0))


def test_default_is_auto_and_forced_is_the_kill_switch(monkeypatch):
    monkeypatch.delenv(shape.SHAPE_ENV, raising=False)
    assert shape.shape() == "auto"
    monkeypatch.setenv(shape.SHAPE_ENV, "nonsense")
    assert shape.shape() == "auto"
    monkeypatch.setenv(shape.SHAPE_ENV, "forced")
    r = request()
    assert shape.prepare(r) is r                   # byte for byte today's forced call


def test_auto_request_names_the_tool_thinks_and_is_strict(auto):
    sent = shape.prepare(request())
    assert sent["tool_choice"] == {"type": "auto"}
    assert sent["thinking"] == {"type": "adaptive"}
    t = sent["tools"][0]
    assert t["strict"] is True
    assert t["input_schema"]["additionalProperties"] is False
    assert "minimum" not in t["input_schema"]["properties"]["a"]          # strict refuses numeric constraints
    assert "maxLength" not in t["input_schema"]["properties"]["b"]
    last = sent["messages"][-1]["content"]
    assert last[0] == {"type": "text", "text": "build it"}
    assert last[-1]["text"] == "Answer by calling the `emit_x` tool."
    assert request()["tools"][0]["input_schema"]["properties"]["a"]["minimum"] == 0   # the caller's schema untouched


@pytest.mark.parametrize("schema", [
    {"type": "object", "properties": {"n": {"$ref": "#/$defs/node"}}, "$defs": {
        "node": {"type": "object", "properties": {"kids": {"type": "array", "items": {"$ref": "#/$defs/node"}}}}}},
    {"type": "object", "properties": {"a": {"oneOf": [{"type": "string"}, {"type": "integer"}]}}},
    {"type": "object", "properties": {"m": {"type": "object", "additionalProperties": {"type": "string"}}}},
    {"type": "object", "properties": {f"p{i}": {"type": "string"} for i in range(25)}},
    {"type": "object", "properties": {"a": {"type": "array", "minItems": 2, "items": {"type": "string"}}}},
])
def test_a_schema_strict_cannot_take_is_sent_not_strict(auto, schema):
    assert shape.strict_schema(schema) is None
    sent = shape.prepare(dict(request(), tools=[{"name": "emit_x", "input_schema": schema}]))
    assert "strict" not in sent["tools"][0] and sent["tools"][0]["input_schema"] is schema


def test_the_door_tools_strict_where_they_can_be(auto):
    """The formula and patch tools are recursive: never strict (a 400 on every call). ⛔ The script tools' PROGRAM is an optional
    field, and strict output may end before an optional field: never strict either (2026-12-12, the owner's live table)."""
    from api.services import definition_concierge as dc, definition_conversation as dconv
    from api.services import script_conversation as sc, script_js_conversation as sjs
    assert shape.strict_schema(dc.anthropic_tool()["input_schema"]) is None
    assert shape.strict_schema(dconv.anthropic_tool()["input_schema"]) is None
    for tool, program in ((sc.TOOL, "pine"), (sjs.TOOL, "source")):
        assert program in tool["input_schema"]["properties"] and program not in tool["input_schema"]["required"]
        assert shape.strict_schema(tool["input_schema"]) is None
        sent = shape.prepare(dict(request(), tools=[tool], tool_choice={"type": "tool", "name": tool["name"]}))["tools"][0]
        assert "strict" not in sent and sent["input_schema"] == as_the_rig_measured(tool["input_schema"])
        assert program in sent["input_schema"]["properties"]


_KEPT_FROM_THE_MODEL = {"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength",
                        "maxItems", "uniqueItems", "minProperties", "maxProperties", "patternProperties", "$schema"}


def as_the_rig_measured(schema):
    """The schema every door tool was written to the model as from #4969 to #5055 (read here, never from `door_call_shape`):
    the constraint keywords strict cannot take left out, every object closed."""
    if isinstance(schema, list):
        return [as_the_rig_measured(x) for x in schema]
    if not isinstance(schema, dict):
        return schema
    out = {}
    for k, v in schema.items():
        if k in _KEPT_FROM_THE_MODEL:
            continue
        if k == "properties":
            out[k] = {pk: as_the_rig_measured(pv) for pk, pv in v.items()}
        elif k in ("items", "anyOf", "$defs", "definitions"):
            out[k] = {n: as_the_rig_measured(d) for n, d in v.items()} if k in ("$defs", "definitions") else as_the_rig_measured(v)
        else:
            out[k] = v
    if schema.get("type") == "object" or "properties" in schema:
        out["additionalProperties"] = False
    return out


def test_THE_BISECT_a_not_strict_tool_reads_to_the_model_as_it_did_before_5055(auto):
    """(2026-12-12, blind bisect on 100 fresh ideas) #5055 alone turned 6 passes into fails: it stopped sending strict (right)
    AND put the tool's `maxLength`/`maxItems`/`minLength` words back in front of the model (the harm). Every door tool that
    was strict before #5055 must read to the model exactly as it did then, `strict` or not."""
    for module, tool in door_tools().items():
        if module in ("definition_concierge", "definition_conversation"):
            continue                                                         # recursive: never shaped, sent as written
        sent = shape.prepare(dict(request(), tools=[tool], tool_choice={"type": "tool", "name": tool["name"]}))["tools"][0]
        assert sent["input_schema"] == as_the_rig_measured(tool["input_schema"]), module
        assert "maxLength" not in json.dumps(sent["input_schema"]), module


@pytest.mark.parametrize("schema", [
    {"type": "object", "properties": {"a": {"type": "string"}, "b": {"type": "string"}}, "required": ["a"]},
    {"type": "object", "required": ["a"], "properties": {"a": {"type": "array", "items": {
        "type": "object", "properties": {"b": {"type": "string"}}}}}}])
def test_a_field_the_model_may_leave_out_keeps_the_tool_not_strict(schema):
    assert shape.strict_schema(schema) is None
    full = json.loads(json.dumps(schema))                                   # CONTROL: the same tool with every field required
    for s in (full, full["properties"]["a"].get("items") or {}):
        if "properties" in s:
            s["required"] = list(s["properties"])
    assert shape.strict_schema(full) is not None


def left_out(schema, at="$"):
    """Every field of this schema, at any depth, the model may leave out (read here, never from `strict_schema`)."""
    found = []
    if isinstance(schema, dict):
        for key in schema.get("properties") or {}:
            if key not in (schema.get("required") or []):
                found.append(f"{at}.{key}")
        for key, value in schema.items():
            found += left_out(value, f"{at}/{key}")
    elif isinstance(schema, list):
        for k, value in enumerate(schema):
            found += left_out(value, f"{at}[{k}]")
    return found


#: every tool the door sends, by the module whose call sends it; `script_reply` sends none
def door_tools():
    from api.services import definition_concierge, definition_conversation, door_spec, picture_compare, picture_parts
    from api.services import script_conversation, script_js_conversation
    return {"definition_concierge": definition_concierge.anthropic_tool(), "definition_conversation": definition_conversation.anthropic_tool(),
            "door_spec": door_spec.tool(), "picture_compare": picture_compare.tool(), "picture_parts": picture_parts.plan_tool(),
            "script_conversation": script_conversation.TOOL, "script_js_conversation": script_js_conversation.TOOL}


def test_THE_PAYLOAD_no_tool_goes_out_strict_with_a_field_the_model_may_leave_out(auto):
    for module, tool in door_tools().items():
        sent = shape.prepare(dict(request(), tools=[tool], tool_choice={"type": "tool", "name": tool["name"]}))["tools"][0]
        assert not sent.get("strict") or left_out(sent["input_schema"]) == [], module
        if not sent.get("strict"):                                          # not strict = the tool's words as the rig measured
            assert sent == dict(tool, input_schema=shape.model_schema(tool["input_schema"])), module
            assert set(sent["input_schema"].get("required") or []) == set(tool["input_schema"].get("required") or []), module


def test_the_payload_rail_reads_every_module_that_sends_a_door_call():
    """A new lane's tool joins `door_tools` or this fails."""
    import re
    from pathlib import Path
    root = Path(shape.__file__).parent
    sends = {p.stem for p in root.glob("*.py") if re.search(r"door_create\(|door_call_shape\.create\(", p.read_text(encoding="utf-8"))}
    assert sends == set(door_tools()) | {"script_reply"}


def test_a_reply_with_the_tool_is_one_call(auto):
    sent = []
    m = shape.create(lambda **r: sent.append(r) or tool_msg(), request(), lambda: 60.0)
    assert len(sent) == 1 and shape.called(m, "emit_x") and shape.STATS["no_tool_first"] == 0


def test_no_tool_call_is_re_asked_once_naming_the_tool_and_both_calls_are_charged(auto):
    sent = []
    replies = iter([text_msg(), tool_msg()])
    m = shape.create(lambda **r: sent.append(r) or next(replies), request(), lambda: 60.0)
    assert len(sent) == 2 and shape.called(m, "emit_x")
    assert sent[1]["messages"][-2]["role"] == "assistant"
    assert sent[1]["messages"][-1]["content"].startswith("Call the `emit_x` tool now")
    assert (m.usage.input_tokens, m.usage.output_tokens) == (15, 27)
    assert shape.STATS == {**shape.STATS, "no_tool_first": 1, "retries": 1, "no_tool_after_retry": 0}


def test_no_re_ask_without_room_in_the_turn(auto):
    sent = []
    m = shape.create(lambda **r: sent.append(r) or text_msg(), request(), lambda: shape.RETRY_MIN_LEFT_S - 1)
    assert len(sent) == 1 and not shape.called(m, "emit_x") and shape.STATS["no_tool_after_retry"] == 1


def test_a_second_reply_without_the_tool_reaches_the_lane_as_it_is(auto):
    m = shape.create(lambda **r: text_msg(), request(), lambda: 60.0)
    assert not shape.called(m, "emit_x") and shape.STATS["no_tool_after_retry"] == 1


def lane_repair(i="tu_9", first="build it"):
    """A repair as every lane builds it: its own copy of the first message and of the model's tool call."""
    return dict(request(), messages=[
        {"role": "user", "content": first},
        {"role": "assistant", "content": [{"type": "tool_use", "id": i, "name": "emit_x", "input": {"a": 2}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": i, "is_error": True, "content": "no"}]}])


def test_a_repair_is_append_only_the_conversation_as_sent_then_the_models_own_blocks(auto):
    """Opus 5.5 ties a thinking block to the exact conversation before it: an earlier message that differs at all (the
    tool instruction missing from it) can be a 400. The rig could not show this: it flattens a conversation to text."""
    sent = []
    shape.create(lambda **r: sent.append(r) or tool_msg("tu_9", {"a": 1}), request(), lambda: 60.0)
    again = shape.prepare(lane_repair())
    assert again["messages"][:1] == sent[0]["messages"]                    # the first call's own words, instruction included
    assert again["system"] == sent[0]["system"] and again["tools"] == sent[0]["tools"]      # the prefix holds them too
    assert again["messages"][1] == {"role": "assistant", "content": [
        {"type": "thinking", "thinking": "why", "signature": "sig-1"},
        {"type": "tool_use", "id": "tu_9", "name": "emit_x", "input": {"a": 1}}]}
    assert again["messages"][2]["content"][0]["tool_use_id"] == "tu_9"
    assert again["messages"][2]["content"][-1]["text"] == "Answer by calling the `emit_x` tool."


def test_a_repair_after_a_re_ask_keeps_the_re_ask_in_the_conversation(auto):
    sent, replies = [], iter([text_msg(), tool_msg("tu_9")])
    shape.create(lambda **r: sent.append(r) or next(replies), request(), lambda: 60.0)
    again = shape.prepare(lane_repair())["messages"]
    assert again[:3] == sent[1]["messages"] and len(again) == 5           # the lane never knew of the re-ask


def test_the_second_repair_keeps_everything_before_it(auto):
    sent, replies = [], iter([tool_msg("tu_1"), tool_msg("tu_2")])
    shape.create(lambda **r: sent.append(r) or next(replies), request(), lambda: 60.0)
    two = lane_repair("tu_1")
    shape.create(lambda **r: sent.append(r) or next(replies), two, lambda: 60.0)
    three = dict(two, messages=two["messages"] + lane_repair("tu_2")["messages"][1:])
    assert shape.prepare(three)["messages"][:3] == sent[1]["messages"]


def test_what_the_sdk_adds_to_a_block_is_not_sent_back(auto):
    class Block:
        def model_dump(self, **_):
            return {"type": "tool_use", "id": "tu_9", "name": "emit_x", "input": {}, "parsed_output": None}
    shape.remember(NS(content=[Block()]), [{"role": "user", "content": "x"}])
    assert "parsed_output" not in shape.prepare(lane_repair())["messages"][1]["content"][0]


def test_kept_conversations_are_few_and_short_lived(auto, monkeypatch):
    for k in range(shape._REPLAY_MAX + 5):
        shape.remember(tool_msg(f"t{k}"), [])
    assert len(shape._REPLAY) == shape._REPLAY_MAX
    monkeypatch.setattr(shape, "_REPLAY_AGE_S", -1.0)
    shape.remember(tool_msg("new"), [])
    assert len(shape._REPLAY) == 0


def test_a_fabricated_tool_use_is_sent_as_written(auto):
    fab = [{"type": "tool_use", "id": "never_returned", "name": "emit_x", "input": {"a": 3}}]
    sent = shape.prepare(dict(request(), messages=[{"role": "user", "content": "x"}, {"role": "assistant", "content": fab},
                                                   {"role": "user", "content": "y"}]))
    assert sent["messages"][1]["content"] == fab


def test_door_create_takes_the_shape(auto, monkeypatch):
    from api.services import definition_conversation as dconv
    replies = iter([text_msg(), tool_msg()])
    sent = []

    class Client:
        timeout = 60.0

        def with_options(self, **_):
            return self

        @property
        def messages(self):
            return NS(create=lambda **r: sent.append(r) or next(replies))

    m = dconv.door_create(Client(), **request())
    assert len(sent) == 2 and shape.called(m, "emit_x") and sent[0]["tool_choice"] == {"type": "auto"}


def test_opus_5_5_is_compatible_under_auto_and_refused_when_forced(monkeypatch):
    from api.services import definition_concierge as dc, forced_tool_choice as ftc
    monkeypatch.setattr(dc, "MODEL", "claude-opus-5-5")
    monkeypatch.setenv(shape.SHAPE_ENV, "auto")
    assert ftc.ASSISTANT not in ftc.incompatible() and not dc.forced_tool_choice_unsupported()
    monkeypatch.setenv(shape.SHAPE_ENV, "forced")
    assert ftc.ASSISTANT in ftc.incompatible() and dc.forced_tool_choice_unsupported()


def test_the_per_call_deadline_falls_back_once_at_low_effort(auto, monkeypatch):
    from api.services import definition_conversation as dconv
    monkeypatch.setenv(shape.DEADLINE_ENV, "0.5")
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: 60.0)
    sent, caps = [], []

    def once(shared, **r):
        sent.append(r)
        caps.append(dconv._CALL_CAP_S.get())
        if len(sent) == 1:
            dconv._CALL_CAP_FIRED.set(True)
            raise TimeoutError("cut at the call's deadline")
        return tool_msg()

    monkeypatch.setattr(dconv, "_door_create_once", once)
    m = dconv.door_create(object(), **request())
    assert shape.called(m, "emit_x") and len(sent) == 2
    assert caps[0] == 0.5 * dconv.TURN_CEILING_S and caps[1] is None          # the re-ask runs on the turn's bound
    assert sent[1]["output_config"]["effort"] == "low" and shape.STATS["deadline_fallbacks"] == 1


def test_the_turns_own_cut_is_not_re_asked(auto, monkeypatch):
    from api.services import definition_conversation as dconv
    monkeypatch.setenv(shape.DEADLINE_ENV, "0.5")
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: 60.0)

    def once(shared, **r):
        dconv._CALL_CAP_FIRED.set(False)
        raise TimeoutError("the turn's bound")

    monkeypatch.setattr(dconv, "_door_create_once", once)
    with pytest.raises(TimeoutError):
        dconv.door_create(object(), **request())


def test_the_deadline_is_off_by_default(monkeypatch):
    monkeypatch.delenv(shape.DEADLINE_ENV, raising=False)
    assert shape.deadline_share() == 0.0


# -- a thinking door follows the prompt's rules literally (re-drives 2026-12-11, six runs per shape)

def test_every_lane_reads_ONE_edit_rule_at_the_head_of_the_build_rules():
    """auto + Opus 5 took a pasted script's `if barstate.islast` out and added a hidden plot in 5 of 6 runs, citing the
    rules for writing a new script; the forced call did neither."""
    from api.services import door_build_rules as rules, script_conversation as sc
    for lane in ("formula", "script", "js"):
        block = rules.text(lane)
        assert block.split("\n")[1] == "- " + rules.EDIT_SCOPE_RULE and block.count(rules.EDIT_SCOPE_RULE) == 1
    for part in ("IN THIS MESSAGE", "`if barstate.islast` of theirs stays", "a hidden plot", "the exact bars it fires on",
                 "a script the member pasted"):
        assert part in rules.EDIT_SCOPE_RULE, part
    assert "WHAT THESE RULES APPLY TO" in sc.EDIT_TASK


def test_a_cross_with_no_direction_is_both_directions_in_every_lane():
    """auto + Opus 5 set only the up-cross for "RSI crossing 50" in 6 of 6 runs (the member counted three alerts)."""
    from api.services import door_build_rules as rules
    for lane in ("formula", "script", "js"):
        assert "A CROSS WITH NO DIRECTION IS BOTH" in rules.text(lane)
    assert "unless their words or the setup imply one side" in rules.DIRECTION_RULE


# -- a reply cut at its cap is not an answer (thinking counts against max_tokens)

def cut_msg(content=(), out=8192):
    return NS(content=list(content), stop_reason="max_tokens",
              usage=NS(input_tokens=5, output_tokens=out, cache_read_input_tokens=0, cache_creation_input_tokens=0))


def test_a_small_cap_gets_room_for_thinking_and_a_writers_cap_is_kept(auto, monkeypatch):
    assert shape.prepare(dict(request(), max_tokens=600))["max_tokens"] == 600 + shape.THINKING_ROOM
    assert shape.prepare(dict(request(), max_tokens=8192))["max_tokens"] == 8192
    monkeypatch.setenv(shape.SHAPE_ENV, "forced")                         # a forced call does not think
    assert shape.prepare(dict(request(), max_tokens=600))["max_tokens"] == 600


def test_a_cut_reply_is_asked_again_from_the_original_request_never_nudged(auto):
    half = NS(type="tool_use", id="tu_cut", name="emit_x", input={})       # half a tool call is not an answer
    for first in (cut_msg([NS(type="thinking", thinking="...", signature="s")]), cut_msg([half])):
        sent, replies = [], iter([first, tool_msg()])
        m = shape.create(lambda **r: sent.append(r) or next(replies),
                         dict(request(), output_config={"effort": "high"}), lambda: 60.0)
        assert len(sent) == 2 and m.content[-1].id == "tu_1"
        assert sent[1]["messages"] == sent[0]["messages"]                  # no cut block goes back
        assert sent[1]["output_config"] == {"effort": "low"} and sent[1]["max_tokens"] == 2 * sent[0]["max_tokens"]
        assert m.usage.output_tokens == 8192 + 20                          # both calls are charged
    assert "tu_cut" not in shape._REPLAY


def test_a_reply_cut_twice_is_returned_cut_and_never_nudged(auto):
    sent = []
    m = shape.create(lambda **r: sent.append(r) or cut_msg(), dict(request(), output_config={"effort": "high"}), lambda: 60.0)
    assert len(sent) == 2 and m.stop_reason == "max_tokens" and shape.STATS["cut"] == 1 and shape.STATS["retries"] == 0


def test_no_second_ask_for_a_cut_reply_without_time(auto):
    sent = []
    shape.create(lambda **r: sent.append(r) or cut_msg(), dict(request(), output_config={"effort": "high"}),
                 lambda: shape.CUT_MIN_LEFT_S - 1)
    assert len(sent) == 1


# -- the API rejects the request: step down in the same turn, never a dead door (2026-12-12)

def api_error(status=400, message="tools.0.custom: Schema is too complex for compilation.", kind="invalid_request_error"):
    """The SDK's own exception, built from the body the API returns (docs, API errors)."""
    import anthropic
    import httpx
    body = {"type": "error", "error": {"type": kind, "message": message}, "request_id": "req_1"}
    cls = {400: anthropic.BadRequestError, 401: anthropic.AuthenticationError, 403: anthropic.PermissionDeniedError,
           429: anthropic.RateLimitError, 500: anthropic.InternalServerError}[status]
    return cls(f"Error code: {status} - {body}", body=body,
               response=httpx.Response(status, request=httpx.Request("POST", "https://api.anthropic.com/v1/messages")))


def bare_error(status):
    e = api_error(status, kind="api_error")
    e.body = None
    return e


def door(answers):
    """A stub client: each entry is raised or returned in turn. -> (call, what was sent)."""
    sent, it = [], iter(answers)

    def call(**r):
        sent.append(r)
        x = next(it)
        if isinstance(x, Exception):
            raise x
        return x
    return call, sent


def new_request():
    return dict(request(), model="claude-opus-5-5", output_config={"effort": "medium"})


def test_a_rejected_strict_schema_is_sent_again_without_strict(auto):
    call, sent = door([api_error(), tool_msg()])
    m = shape.create(call, new_request(), lambda: 60.0)
    assert shape.called(m, "emit_x") and len(sent) == 2
    assert sent[0]["tools"][0]["strict"] is True and "strict" not in sent[1]["tools"][0]
    assert sent[1]["tool_choice"] == {"type": "auto"} and sent[1]["model"] == "claude-opus-5-5"
    assert sent[1]["tools"][0]["input_schema"] == TOOL["input_schema"]


def test_the_last_step_sends_exactly_the_call_production_made_before(auto, monkeypatch):
    from api.services import definition_concierge as dc
    call, sent = door([api_error(), api_error(), tool_msg()])
    shape.create(call, new_request(), lambda: 60.0)
    monkeypatch.setenv(shape.SHAPE_ENV, "forced")
    before, was = door([tool_msg()])
    shape.create(before, dict(new_request(), model=dc.FORCED_DEFAULT_MODEL), lambda: 60.0)
    assert len(sent) == 3 and sent[2] == was[0]
    assert sent[2]["tool_choice"] == {"type": "tool", "name": "emit_x"} and "thinking" not in sent[2]
    assert sent[2]["model"] == "claude-opus-5" and sent[2]["messages"] == request()["messages"]


def test_a_rejected_repair_steps_down_without_the_thinking_blocks(auto):
    call, sent = door([tool_msg("tu_9"), api_error(message="messages.1.content.0: Invalid `signature` in `thinking` "
                                                     "block. The block is bound to a different conversation."), tool_msg("tu_10"),
                       api_error(), api_error(), tool_msg("tu_11")])
    shape.create(call, new_request(), lambda: 60.0)
    repair = dict(lane_repair(), model="claude-opus-5-5")
    shape.create(call, repair, lambda: 60.0)
    assert [b["type"] for b in sent[1]["messages"][1]["content"]] == ["thinking", "tool_use"]
    assert [b["type"] for b in sent[2]["messages"][1]["content"]] == ["tool_use"]
    assert shape._FLOOR == {("emit_x", True): 1}                            # a first call still tries its best shape
    shape._FLOOR.clear()
    shape.create(call, repair, lambda: 60.0)
    assert sent[5]["messages"] == repair["messages"] and sent[5]["model"] == "claude-opus-5"


def test_what_worked_is_remembered_and_only_what_worked(auto):
    call, sent = door([api_error(), tool_msg(), tool_msg()])
    shape.create(call, new_request(), lambda: 60.0)
    shape.create(call, new_request(), lambda: 60.0)
    assert len(sent) == 3 and "strict" not in sent[2]["tools"][0]          # no second rejection is paid for
    assert shape._FLOOR == {("emit_x", False): 1, ("emit_x", True): 1}
    shape._FLOOR.clear()
    call, sent = door([api_error(), api_error(), api_error()])              # nothing worked: nothing is concluded
    with pytest.raises(Exception, match="too complex"):
        shape.create(call, new_request(), lambda: 60.0)
    assert len(sent) == 3 and shape._FLOOR == {}


@pytest.mark.parametrize("error", [
    api_error(401, "invalid x-api-key", "authentication_error"), api_error(403, "no", "permission_error"),
    api_error(429, "rate limited", "rate_limit_error"), api_error(500, "overloaded", "api_error"),
    bare_error(500), bare_error(429),                                      # a proxy's answer: a status and no API body
    api_error(400, "Your credit balance is too low to access the Anthropic API."),
    api_error(400, "You have reached your specified API usage limits. You will regain access on 2026-12-31."),
    api_error(400, "prompt is too long: 1200000 tokens > 1000000 maximum"),
    TimeoutError("the turn's bound")])
def test_an_error_that_is_not_the_shape_is_the_callers_at_once(auto, error):
    call, sent = door([error, tool_msg()])
    with pytest.raises(type(error)):
        shape.create(call, new_request(), lambda: 60.0)
    assert len(sent) == 1 and shape._FLOOR == {} and shape.STATS["rejected"] == 0


def test_no_step_down_without_time_in_the_turn(auto):
    call, sent = door([api_error(), tool_msg()])
    with pytest.raises(Exception):
        shape.create(call, new_request(), lambda: shape.FALLBACK_MIN_S - 1)
    assert len(sent) == 1


def test_a_rejection_is_one_loud_line_with_the_apis_words_and_no_member_text(auto, caplog):
    secret = "my secret setup with NVDA and forty more characters of the members own words"
    call, _ = door([api_error(message=f"tools.0.custom.input_schema: bad value '{secret}' at items"), tool_msg()])
    with caplog.at_level("ERROR"):
        shape.create(call, dict(new_request(), messages=[{"role": "user", "content": secret}]), lambda: 60.0)
    lines = [r.getMessage() for r in caplog.records if "[door-shape-rejected]" in r.getMessage()]
    assert "tool=emit_x" in lines[0] and "tools.0.custom.input_schema: bad value" in lines[0]
    assert not any(secret[:30] in x for x in lines)


def test_a_call_with_no_tool_falls_back_to_the_model_production_ran(auto):
    call, sent = door([api_error(message="thinking: not supported"), NS(content=[NS(type="text", text="ok")])])
    r = {"model": "claude-opus-5-5", "max_tokens": 10, "messages": [{"role": "user", "content": "x"}]}
    shape.create(call, r, lambda: 60.0)
    assert sent == [r, dict(r, model="claude-opus-5")]


def test_anyof_beside_another_keyword_is_never_strict():
    """A 400 on every call (docs, JSON Schema limitations): such a schema is sent not strict."""
    s = {"type": "object", "required": ["a"], "properties": {"a": {"type": "string", "anyOf": [{"type": "string"}, {"type": "null"}]}}}
    assert shape.strict_schema(s) is None
    ok = {"type": "object", "required": ["a"], "properties": {"a": {"description": "d", "anyOf": [{"type": "string"}, {"type": "null"}]}}}
    assert shape.strict_schema(ok) is not None


def test_an_answer_is_charged_to_the_model_that_gave_it():
    """A call that fell back is Opus 5's, 25% dearer than the configured Opus 5.5."""
    assert shape.answered_by(NS(model="claude-opus-5"), "claude-opus-5-5") == "claude-opus-5"
    assert shape.answered_by(NS(model="claude-opus-5-5"), "claude-opus-5") == "claude-opus-5-5"
    for odd in (NS(), NS(model=None), NS(model="something-new")):           # a name we do not price: the configured one
        assert shape.answered_by(odd, "claude-opus-5-5") == "claude-opus-5-5"
