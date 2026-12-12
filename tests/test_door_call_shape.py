"""The door's call shape (`api/services/door_call_shape.py`): auto + strict where the schema allows + an instruction naming
the tool, adaptive thinking, one bounded re-ask, and the model's own blocks (thinking first) replayed through a repair.

The suite pins `DOOR_CALL_SHAPE=forced` (conftest) for the door tests written against the forced call; every test here
sets the shape it means."""
from types import SimpleNamespace as NS

import pytest

from api.services import door_call_shape as shape


@pytest.fixture
def auto(monkeypatch):
    monkeypatch.setenv(shape.SHAPE_ENV, "auto")
    for k in shape.STATS:
        shape.STATS[k] = 0
    shape._REPLAY.clear()
    yield


TOOL = {"name": "emit_x", "description": "d",
        "input_schema": {"type": "object", "required": ["a"],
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


def test_the_door_tools_strict_where_they_can_be():
    """The formula and patch tools are recursive with many optional fields: never strict (a 400 on every call). The
    Pine and JS tools list their keys: strict."""
    from api.services import definition_concierge as dc, definition_conversation as dconv
    from api.services import script_conversation as sc, script_js_conversation as sjs
    assert shape.strict_schema(dc.anthropic_tool()["input_schema"]) is None
    assert shape.strict_schema(dconv.anthropic_tool()["input_schema"]) is None
    assert shape.strict_schema(sc.TOOL["input_schema"]) is not None
    assert shape.strict_schema(sjs.TOOL["input_schema"]) is not None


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


def test_a_repair_replays_the_models_own_blocks_thinking_first_unmodified(auto):
    first = tool_msg("tu_9", {"a": 1})
    shape.create(lambda **r: first, request(), lambda: 60.0)
    # the lane rebuilds its own assistant turn (another input), as every repair does
    repair = dict(request(), messages=[
        {"role": "user", "content": "build it"},
        {"role": "assistant", "content": [{"type": "tool_use", "id": "tu_9", "name": "emit_x", "input": {"a": 2}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "tu_9", "is_error": True, "content": "no"}]}])
    sent = shape.prepare(repair)
    blocks = sent["messages"][1]["content"]
    assert blocks is not repair["messages"][1]["content"]
    assert [b.type for b in blocks] == ["thinking", "tool_use"]
    assert blocks[0].signature == "sig-1" and blocks[1].input == {"a": 1}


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
