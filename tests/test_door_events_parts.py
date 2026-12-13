"""⭐⭐ (2026-12-13, path-69-to-99 ranks 6 and 8) A multi-part ask's parts as a checklist (`ask_parts`), and a shape failure
on the JavaScript lane's last call repaired once inside the member's budget (`script_js_conversation.shape_extra_fits`)."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import ask_parts
from api.services import definition_concierge as dc
from api.services import definition_conversation as dconv
from api.services import door_self_verify
from api.services import script_js_conversation as sjs
from api.services.catalyst import cost_guard

ASK_030 = "Plot price's 52-week high line, 52-week low line, and the percent off the high as a separate pane output"
HI_LO = ("indicator({ name: '52w', pane: 'price', inputs: { len: { type: 'int', default: 252 } }, outputs: { "
         "hi: { type: 'line', label: '52-week high' }, lo: { type: 'line', label: '52-week low' } }, compute(bar) { "
         "return { hi: bar.ta.highest('high', bar.input.len), lo: bar.ta.lowest('low', bar.input.len) } } })")
WITH_PCT = HI_LO.replace("lo: { type: 'line', label: '52-week low' } }",
                         "lo: { type: 'line', label: '52-week low' }, off: { type: 'line', label: 'Percent off high' } }"
                         ).replace("lo: bar.ta.lowest('low', bar.input.len) }",
                                   "lo: bar.ta.lowest('low', bar.input.len), off: 0 }")


# ── the checklist ────────────────────────────────────────────────────────────────────────────────────────────────────
def test_a_multi_part_ask_is_listed_in_the_members_words():
    assert ask_parts.checklist(ASK_030) == ["Plot price's 52-week high line", "52-week low line",
                                            "the percent off the high as a separate pane output"]
    assert ask_parts.checklist("RSI 14, MACD histogram and stochastic K in one pane") == [
        "RSI 14", "MACD histogram", "stochastic K in one pane"]
    text = ask_parts.checklist_text(ASK_030)
    assert text.startswith("\n\nPARTS ASKED") and "\n3. the percent off the high" in text


@pytest.mark.parametrize("ask, kw", [
    ("Plot the 50 day moving average", {}),                                             # one thing
    ("Remember the low of the most recent earnings gap-up day and mark any later close below it with an X", {}),
    ("10 EMA, 20 EMA, 50 SMA, 100 SMA, 200 SMA, VWAP, RSI, MACD, ATR, ADX, OBV", {}),   # big: the big-ask path names it
    (ASK_030, {"prior": {"source": HI_LO}}),                                            # an edit
    (ASK_030, {"picture": {"ref": "R1"}}),                                              # a picture's parts are its own
])
def test_no_checklist_where_it_does_not_belong(ask, kw):
    assert ask_parts.checklist(ask, **kw) == [] and ask_parts.checklist_text(ask, **kw) == ""


def test_the_checklist_has_a_kill_switch(monkeypatch):
    monkeypatch.setenv("DOOR_PARTS_CHECKLIST", "off")
    assert ask_parts.checklist(ASK_030) == [] and ask_parts.missing(HI_LO, ASK_030) == []


# ── after the build: each part maps to something the program declares ─────────────────────────────────────────────────
def test_a_dropped_part_is_a_finding_and_a_built_one_is_not():
    found = ask_parts.missing(HI_LO, ASK_030)
    assert [f.code for f in found] == ["part-missing"]
    assert found[0].key == "the percent off the high as a separate pane output" and "not_built" in found[0].detail
    assert ask_parts.missing(WITH_PCT, ASK_030) == []


def test_a_part_said_only_in_a_comment_is_still_missing():
    assert ask_parts.missing(HI_LO.replace("compute(bar) {", "compute(bar) { // percent off high: later"), ASK_030)


def test_a_part_spelled_by_its_initials_or_too_short_to_judge_is_never_flagged():
    ask = "Chaikin money flow, accumulation/distribution line and its 21 MA all in one pane, with the CMF scaled to fit"
    src = ("indicator({ outputs: { cmf: { type: 'line', label: 'CMF' }, ad: { type: 'line' }, "
           "adma: { type: 'line', label: 'A/D 21 MA' } }, compute(bar) { return {} } })")
    assert ask_parts.missing(src, ask) == []


# ── in the turn: the list goes to the writer, a dropped part rides the ONE self-check repair ────────────────────────────
def _msg(answer):
    block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=10, output_tokens=20,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


@pytest.fixture
def model(monkeypatch):
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        return _msg(seen["answers"].pop(0)), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(door_self_verify, "verify_js", lambda *a, **k: door_self_verify.Verdict(ran=True))
    return seen


def _turn(message, trace=None):
    return sjs.js_turn(message, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def _answer(source, reply="Draws the 52-week high and low."):
    return {"disposition": "script", "name": "52w", "source": source, "reply": reply}


def _said_to_model(messages):
    return " ".join(str(m["content"]) for m in messages)


def test_the_writer_reads_the_list_and_a_dropped_part_gets_the_one_repair(model):
    model["answers"] += [_answer(HI_LO), _answer(WITH_PCT, "Draws the 52-week high and low, and the percent off the high.")]
    trace = {}
    out = _turn(ASK_030, trace)
    assert out["ok"] and out["script"]["source"] == WITH_PCT
    assert "PARTS ASKED" in _said_to_model(model["messages"][0])
    assert "the percent off the high as a separate pane output" in _said_to_model(model["messages"][1][-1:])
    assert trace["js"]["verify_repaired"] == ["part-missing"]


def test_a_build_with_every_part_is_never_sent_back(model):
    model["answers"] += [_answer(WITH_PCT)]
    out = _turn(ASK_030)
    assert out["ok"] and len(model["messages"]) == 1


# ── rank 8: a shape failure on the last call, after a repair of something else ───────────────────────────────────────
BROKEN = "var x = 1"


@pytest.fixture
def first_needs_another_repair(monkeypatch):
    """The first answer is sent back for something that is not its shape (a proprietary name's approximation line)."""
    asked = {"n": 0}

    def owned(message, reply):
        asked["n"] += 1
        return "say it is an approximation" if asked["n"] == 1 else None
    monkeypatch.setattr(sjs, "proprietary_problem", owned)


def test_a_late_shape_failure_gets_one_more_call(model, first_needs_another_repair):
    model["answers"] += [_answer(WITH_PCT), _answer(BROKEN), _answer(WITH_PCT)]
    trace = {}
    out = _turn("plot the 52-week high", trace)
    assert out["ok"] and len(model["messages"]) == 3
    assert trace["js"]["shape_extra"] is True
    assert "[js:shape]" in _said_to_model(model["messages"][2][-1:])


def test_CONTROL_without_it_the_same_turn_ends_with_nothing(model, first_needs_another_repair, monkeypatch):
    monkeypatch.setenv("DOOR_SHAPE_EXTRA", "off")
    model["answers"] += [_answer(WITH_PCT), _answer(BROKEN), _answer(WITH_PCT)]
    out = _turn("plot the 52-week high")
    assert not out["ok"] and out["gate"] == sjs.SHAPE_GATE and len(model["messages"]) == 2


def test_never_past_the_members_budget(model, first_needs_another_repair, monkeypatch):
    # 50 s of the 90 s turn gone: a JavaScript repair's median (15 s) would end at 65 s, past the 60 s budget
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: dconv.turn_ceiling_s() - 50.0)
    assert not sjs.shape_extra_fits()
    model["answers"] += [_answer(WITH_PCT), _answer(BROKEN), _answer(WITH_PCT)]
    out = _turn("plot the 52-week high")
    assert not out["ok"] and len(model["messages"]) == 2
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: dconv.turn_ceiling_s() - 30.0)
    assert sjs.shape_extra_fits()


def test_two_shape_failures_in_a_row_still_get_only_their_one_repair(model):
    model["answers"] += [_answer(BROKEN), _answer(BROKEN), _answer(WITH_PCT)]
    out = _turn("plot the 52-week high")
    assert not out["ok"] and out["gate"] == sjs.SHAPE_GATE and len(model["messages"]) == 2
