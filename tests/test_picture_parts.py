"""⭐⭐ (2026-12-10, picture round 2) A PICTURE BUILD IS CHECKED AGAINST THE PICTURE'S PARTS.

Held here:
  * MAIN PART FIRST: both script lanes read the core-first rule on a picture turn, and the parts a build leaves for later
    are said in one line and offered as ONE planned follow-up (`next_step`) whose words name every part left;
  * a picture turn's formula call is bounded short of the turn so a script call still fits (`_PICTURE_FORMULA`), and a
    picture's JavaScript build that ran out its time gets one core-only call;
  * COMPLETENESS: a part the build says it draws but whose kind the source never draws costs ONE repair call (an edit
    of the script just written); with no room, the reply names it as not drawn;
  * SHAPES: boxes that run to the right edge and never end, and a channel with one line, are caught (`shape_findings`)
    and both script lanes read the shape rule in their system block;
  * a turn with NO picture is untouched: no `parts`, no review, no repair.

Synthetic picture (`tests/fixtures/g1_picture_turn/`); every model call is scripted.
"""
from __future__ import annotations

import httpx
import pytest

from api.services import definition_conversation as dc
from api.services import door_build_rules
from api.services import picture_parts as pp
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_g1_picture_turn import PICTURE, vision_on  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import _B, conv, emits, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_picture_script_lanes import ACCEPTS, CHART, DECLINE, LINE_ONLY, ask, model  # noqa: F401
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name

BOXES = ("indicator({ name: 'Gaps', outputs: { a: { type: 'line', label: 'Close' } }, compute(bar) { "
         "bar.box('g', bar.index - 2, bar.high, bar.index, bar.low, { border: '#26a69a', extend: 'right' }); "
         "return { a: bar.close } } })")
ENDED = BOXES.replace("{ border: '#26a69a', extend: 'right' }", "{ border: '#26a69a' }") + " // bar.remove('g') when filled"
WITH_TABLE = ENDED + " bar.table('t', 'top_right', [['Trend', 'up']])"


def js_writes(source, parts=None, reply="Gap boxes on price."):
    answer = {"disposition": "script", "name": "Gaps", "source": source, "reply": reply,
              **({"parts": parts} if parts is not None else {})}
    return _B(content=[_B(type="tool_use", id="tu_js", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


GAP = {"part": "gap boxes", "kind": "box", "drawn": True}
TABLE = {"part": "trend table", "kind": "table", "drawn": True}
ZONE_LATER = {"part": "premium and discount zones", "kind": "box", "drawn": False}
LABELS_LATER = {"part": "swing labels", "kind": "label", "drawn": False}


# ── pure reads ──

def test_parts_are_cleaned_and_bounded():
    raw = [GAP, {"part": "x", "kind": "spiral", "drawn": True}, {"part": "", "kind": "box", "drawn": True},
           {"part": "y", "kind": "line"}, "junk"] + [dict(GAP)] * 20
    out = pp.parts_of({"parts": raw})
    assert out[0] == GAP and len(out) == pp.PARTS_MAX and all(p["kind"] in pp.KINDS for p in out)
    assert pp.parts_of({}) == [] and pp.parts_of(None) == []


@pytest.mark.parametrize("kind, drawn_by, not_drawn_by", [
    ("table", "table.new(position.top_right, 2, 2)", "plot(close)"),
    ("table", "bar.table('t', 'top_right', [])", "bar.box('b', 1, 2, 3, 4, {})"),
    ("box", "box.new(1, 2, 3, 4)", "plot(close)"),
    ("label", "label.new(bar_index, high, 'HH')", "plot(close)"),
    ("histogram", "plot(x, style=plot.style_histogram)", "plot(x)"),
    ("histogram", "outputs: { h: { type: 'histogram' } }", "outputs: { h: { type: 'line' } }"),
    ("segment", "line.new(1, 2, 3, 4)", "plot(close)"),
    ("marker", "plotshape(cond)", "plot(close)"),
])
def test_a_part_said_drawn_is_missing_only_when_the_source_never_draws_its_kind(kind, drawn_by, not_drawn_by):
    part = {"part": "p", "kind": kind, "drawn": True}
    assert pp.missing_parts([part], drawn_by) == []
    assert pp.missing_parts([part], not_drawn_by) == [part]
    assert pp.missing_parts([{**part, "drawn": False}], not_drawn_by) == []


def test_boxes_that_run_right_and_never_end_are_a_shape_miss_and_ended_boxes_are_not():
    assert pp.shape_findings(BOXES, "fair value gaps")
    assert pp.shape_findings(ENDED, "fair value gaps") == []
    assert pp.shape_findings("box.new(1, 2, 3, 4, extend=extend.right)", "a session box") == []   # no gap or zone
    assert pp.shape_findings("box.new(1, 2, 3, 4, extend=extend.right)", "order blocks")
    assert pp.shape_findings("b = box.new(1, 2, 3, 4, extend=extend.right)\nbox.set_right(b, filledAt)", "order blocks") == []


def test_a_channel_with_one_line_is_a_shape_miss_and_two_lines_are_not():
    assert pp.shape_findings("line.new(1, 2, 3, 4, extend=extend.right)", "price channel")
    assert pp.shape_findings("line.new(1, 2, 3, 4)\nline.new(1, 1, 3, 3)", "price channel") == []
    assert pp.shape_findings("outputs: { u: { type: 'line' }, l: { type: 'line' } }", "price channel") == []
    assert pp.shape_findings("line.new(1, 2, 3, 4)", "a trend line") == []


def test_the_next_step_names_every_part_left():
    step = pp.next_step([ZONE_LATER, LABELS_LATER])
    assert step["label"] == pp.NEXT_STEP_LABEL
    assert "premium and discount zones (box)" in step["message"] and "swing labels (label)" in step["message"]
    assert pp.next_step([]) is None


def test_both_script_lanes_read_the_shape_rule_and_the_formula_lane_does_not():
    assert door_build_rules.SHAPE_RULE in door_build_rules.text("js")
    assert door_build_rules.SHAPE_RULE in door_build_rules.text()
    assert door_build_rules.SHAPE_RULE not in door_build_rules.text("formula")
    assert door_build_rules.SHAPE_RULE in sjs.system_blocks()[0]["text"]


def test_both_script_tools_take_parts_and_the_picture_note_says_core_first():
    assert sc.TOOL["input_schema"]["properties"]["parts"] is pp.PARTS_FIELD
    assert sjs.TOOL["input_schema"]["properties"]["parts"] is pp.PARTS_FIELD
    assert pp.PICTURE_CORE_RULE in sc.script_picture_note()


# ── through the door ──

def test_a_picture_build_that_leaves_parts_for_later_says_so_and_offers_them_as_one_step(
        conv, clean_env, model, vision_on, lane):
    client = model([emits(DECLINE), js_writes(ENDED, [GAP, ZONE_LATER, LABELS_LATER])])
    r = ask(conv, image=PICTURE)
    assert len(client.calls) == 2, r.get("gate")
    assert r["ok"] is True and r["turn"] == "js"
    assert pp.not_drawn_line([ZONE_LATER, LABELS_LATER]) in r["reply"]
    assert r["envelope"]["reply"] == r["reply"]
    assert r["next_step"] == pp.next_step([ZONE_LATER, LABELS_LATER])


def test_a_part_said_drawn_but_not_drawn_costs_one_repair_that_edits_the_script(conv, clean_env, model, vision_on, lane):
    client = model([emits(DECLINE), js_writes(ENDED, [GAP, TABLE]), js_writes(WITH_TABLE, [GAP, TABLE])])
    r = ask(conv, image=PICTURE)
    assert [c["tools"][0]["name"] for c in client.calls] == [dc.TOOL_NAME, sjs.TOOL_NAME, sjs.TOOL_NAME]
    repair = str(client.calls[2]["messages"])
    assert "trend table" in repair and "draws no table" in repair
    assert "current_script" in repair and "when filled" in repair   # the script just written is the one edited
    assert r["script"]["source"] == WITH_TABLE and "next_step" not in r


def test_a_shape_miss_costs_one_repair(conv, clean_env, model, vision_on, lane):
    client = model([emits(DECLINE), js_writes(BOXES, [GAP]), js_writes(ENDED, [GAP])])
    r = ask(conv, "Recreate these fair value gaps", image=PICTURE)
    assert len(client.calls) == 3, r.get("gate")
    assert "carried to the newest bar" in str(client.calls[2]["messages"])
    assert r["script"]["source"] == ENDED


def test_with_no_room_for_a_repair_the_missing_part_is_said_as_not_drawn(conv, clean_env, model, vision_on, lane,
                                                                         monkeypatch):
    client = model([emits(DECLINE), js_writes(ENDED, [GAP, TABLE])])
    real_fits, real_call = dc.another_call_fits, sjs._call_model
    wrote = []

    def call(messages):
        wrote.append(1)
        return real_call(messages)
    monkeypatch.setattr(sjs, "_call_model", call)
    monkeypatch.setattr(dc, "another_call_fits", lambda: not wrote and real_fits())   # no room after the build
    r = ask(conv, image=PICTURE)
    assert len(client.calls) == 2
    assert pp.not_drawn_line([TABLE]) in r["reply"] and r["next_step"] == pp.next_step([TABLE])


def test_a_turn_with_NO_picture_gets_no_review_and_no_parts(conv, clean_env, model, lane):
    client = model([emits(DECLINE), js_writes(BOXES, [GAP, TABLE])])
    r = ask(conv)
    assert len(client.calls) == 2
    assert "parts" not in r and "next_step" not in r and pp.NOT_DRAWN_LINE.split("{")[0] not in r["reply"]


# ── main part first: the turn budget ──

def test_a_picture_turns_formula_call_leaves_a_script_calls_room(monkeypatch):
    client = _B(timeout=60.0)
    monkeypatch.setattr(dc, "turn_seconds_left", lambda: 100.0)
    plain = dc._call_timeout(client).read
    token = dc._PICTURE_FORMULA.set(True)
    try:
        bounded = dc._call_timeout(client).read
    finally:
        dc._PICTURE_FORMULA.reset(token)
    assert plain == 60.0
    assert bounded == 100.0 - dc.TURN_MARGIN_S - dc.PICTURE_SCRIPT_RESERVE_S
    monkeypatch.setattr(dc, "turn_seconds_left", lambda: 30.0)
    token = dc._PICTURE_FORMULA.set(True)
    try:
        assert dc._call_timeout(client).read == dc.PICTURE_FORMULA_MIN_S
    finally:
        dc._PICTURE_FORMULA.reset(token)
    assert isinstance(dc._call_timeout(client), httpx.Timeout)


def test_the_picture_formula_bound_is_set_only_around_the_formula_call(conv, clean_env, model, vision_on, lane,
                                                                       monkeypatch):
    seen = []
    real = dc._call_timeout

    def spy(client):
        seen.append(dc._PICTURE_FORMULA.get())
        return real(client)
    monkeypatch.setattr(dc, "_call_timeout", spy)
    client = model([emits(DECLINE), js_writes(ENDED, [GAP])])
    ask(conv, image=PICTURE)
    assert len(client.calls) == 2 and seen[0] is True and seen[-1] is False, seen
    seen.clear()
    model([emits(DECLINE), js_writes(ENDED, [GAP])])
    ask(conv)                                   # no picture: never bounded short
    assert seen and not any(seen), seen


def test_a_pictures_javascript_build_that_ran_out_its_time_gets_one_core_only_call(conv, clean_env, model, vision_on,
                                                                                  lane, monkeypatch):
    from api.services import output_budget
    calls = []
    real = sjs._call_model

    def first_times_out(messages):
        calls.append(messages[0]["content"][1]["text"] if isinstance(messages[0]["content"], list) else "")
        if len(calls) == 1:
            raise httpx.ReadTimeout("read timed out")
        return real(messages)
    monkeypatch.setattr(sjs, "_call_model", first_times_out)
    monkeypatch.setattr(output_budget, "core_retry_fits", lambda: True)
    model([emits(DECLINE), js_writes(ENDED, [GAP])])
    r = ask(conv, image=PICTURE)
    assert len(calls) == 2, (r.get("gate"), r.get("reason"))
    assert output_budget.CORE_ONLY_NOTE in calls[1] and output_budget.CORE_ONLY_NOTE not in calls[0]
    assert r["ok"] is True and r["turn"] == "js"


def test_a_pictures_pine_build_that_ran_out_its_time_gets_one_core_only_call_whatever_its_words(
        conv, clean_env, model, vision_on, lane, monkeypatch):
    # "Show a label in the corner like this picture" is not heavy by its words; the picture makes it so
    from api.services import output_budget
    from tests.test_script_conversation import writes
    sent = []
    real = sc._call_model

    def first_times_out(messages):
        sent.append(messages[0]["content"][1]["text"])
        if len(sent) == 1:
            raise httpx.ReadTimeout("read timed out")
        return real(messages)
    monkeypatch.setattr(sc, "_call_model", first_times_out)
    monkeypatch.setattr(output_budget, "core_retry_fits", lambda: True)
    assert not output_budget.is_heavy("Show a label in the corner like this picture")
    model([writes()])
    r = ask(conv, "Show a label in the corner like this picture", image=PICTURE, accepts=["note.by", "offer", "script"])
    assert len(sent) == 2, (r.get("gate"), r.get("reason"))
    assert output_budget.CORE_ONLY_NOTE in sent[1]


# ── round 3: the lane chosen from the picture's parts; never-ended boxes; data honesty ──

ZONES = {"parts": [{"part": "supply and demand zones", "kind": "zone"}, {"part": "a trend line", "kind": "line"}],
         "not_held": []}


def test_a_picture_showing_a_part_no_formula_draws_goes_straight_to_a_script_lane(conv, clean_env, model, vision_on,
                                                                                  lane):
    client = model([js_writes(ENDED, [GAP])], plan=ZONES)
    r = ask(conv, image=PICTURE)
    assert [c["tools"][0]["name"] for c in client.calls] == [sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert len(client.plan_calls) == 1 and r["ok"] is True and r["turn"] == "js"
    text = client.calls[0]["messages"][0]["content"][1]["text"]
    assert pp.plan_text(ZONES) in text and "supply and demand zones (zone)" in text
    plan_call = client.plan_calls[0]
    assert plan_call["messages"][0]["content"][0]["type"] == "image"          # the picture, read once, first
    assert plan_call["tool_choice"] == {"type": "tool", "name": pp.PLAN_TOOL_NAME}


def test_a_picture_of_plots_only_takes_the_ordinary_routes(conv, clean_env, model, vision_on, lane):
    client = model([emits(DECLINE), js_writes(ENDED, [GAP])], plan=LINE_ONLY)
    r = ask(conv, image=PICTURE)
    assert [c["tools"][0]["name"] for c in client.calls] == [dc.TOOL_NAME, sjs.TOOL_NAME]
    assert r["ok"] is True


def test_with_the_javascript_lane_closed_the_script_part_goes_to_the_pine_lane(conv, clean_env, model, vision_on, lane):
    from tests.test_script_conversation import writes
    client = model([writes()], plan=ZONES)
    r = ask(conv, image=PICTURE, accepts=["note.by", "offer", "script"])
    names = [c["tools"][0]["name"] for c in client.calls]
    # (round 6) the Pine build draws no zone the picture shows: its one repair is a Pine call too
    assert set(names) == {sc.TOOL_NAME} and len(names) <= 2, (names, r.get("gate"), r.get("reason"))


def test_no_plan_no_change_and_a_turn_without_a_picture_makes_no_parts_call(conv, clean_env, model, vision_on, lane):
    client = model([emits(DECLINE), js_writes(ENDED, [GAP])], plan={"nonsense": True})
    r = ask(conv, image=PICTURE)
    assert [c["tools"][0]["name"] for c in client.calls] == [dc.TOOL_NAME, sjs.TOOL_NAME] and r["ok"] is True
    client = model([emits(DECLINE), js_writes(ENDED)])
    ask(conv)
    assert client.plan_calls == []


def test_data_the_picture_shows_that_uct_does_not_hold_is_said_in_one_line(conv, clean_env, model, vision_on, lane):
    plan = {**ZONES, "not_held": ["float"]}
    model([js_writes(ENDED, [GAP])], plan=plan)
    r = ask(conv, image=PICTURE)
    line = pp.NOT_HELD_LINE.format(what="float")
    assert r["ok"] is True and r["reply"].count(line) == 1 and r["envelope"]["reply"] == r["reply"]
    model([js_writes(ENDED, [GAP])], plan=ZONES)
    assert pp.NOT_HELD_LINE.split("{")[0] not in ask(conv, image=PICTURE)["reply"]


def test_the_parts_call_is_told_what_uct_holds():
    ask_text = pp.plan_ask()
    assert "float" in ask_text and "Market cap" in ask_text and "ARE held" in ask_text


@pytest.mark.parametrize("source", [
    "bar.box('g' + i, left, top, bar.index, bottom, { bg: '#26a69a33' })",
    "b = box.new(bar_index[2], high, bar_index, low)\nbox.set_right(b, bar_index)",
    "box.new(left=bar_index[2], top=high, right=bar_index, bottom=low)",
])
def test_a_box_carried_to_the_newest_bar_and_never_ended_is_a_shape_miss(source):
    assert pp.shape_findings(source, "fair value gaps")


@pytest.mark.parametrize("source", [
    "bar.box('g' + i, left, top, bar.index, bottom, {})\nif (bar.low < bottom) bar.remove('g' + i)",
    "b = box.new(bar_index[2], high, bar_index, low)\nbox.set_right(b, bar_index)\nif low < box.get_bottom(b)\n    box.delete(b)",
    "b = box.new(bar_index[2], high, bar_index, low)\nif mitigated\n    box.set_right(b, mitigatedAt)",
    "bar.box('g', left, top, end, bottom, {})",
])
def test_a_box_that_ends_is_not(source):
    assert pp.shape_findings(source, "fair value gaps") == []


def test_a_turn_without_a_picture_never_asks_for_its_parts(conv, clean_env, model, lane, monkeypatch):
    asked = []
    monkeypatch.setattr(pp, "read_parts", lambda *a, **k: asked.append(1))
    model([emits(DECLINE), js_writes(ENDED)])
    ask(conv)
    assert asked == []


def test_the_parts_call_is_told_what_is_not_a_part():
    # (round 3 live run) axis tags and guide levels were read as labels and segments, so a plain oscillator went to a
    # script lane and lost its formula build
    assert "value tags on the price scale" in pp.PLAN_SYSTEM and "guide level" in pp.PLAN_SYSTEM
    assert "never a tag on the axis" in pp.PLAN_SYSTEM


# ── round 4: drawn as the picture does; higher timeframes; nothing added; timeframes declared ──

def test_every_picture_lane_reads_the_fidelity_rule():
    from api.services import definition_conversation as dconv
    note = sc.script_picture_note()
    assert pp.PICTURE_FIDELITY_RULE in note
    for words in ("FILL between those two lines", "compute that colour per bar", "`bar.tf`", "request.security",
                  "divergence", "middle bar", "background and text colour", "Build ONLY the parts"):
        assert words in pp.PICTURE_FIDELITY_RULE
    assert "colour switching per bar" in dconv.PICTURE_NOTE and "only the parts the picture shows" in dconv.PICTURE_NOTE


def test_a_higher_timeframe_in_the_picture_goes_to_a_script_lane_and_is_named_in_its_plan():
    plan = {"parts": [{"part": "trend line", "kind": "line"}], "not_held": [], "timeframes": ["W"]}
    assert pp.needs_script(plan) and not pp.needs_script({**plan, "timeframes": []})
    assert "Read on a higher timeframe in the picture: W." in pp.plan_text(plan)
    assert "higher timeframe" not in pp.plan_text({**plan, "timeframes": []})
    assert "timeframes" in pp.plan_tool()["input_schema"]["properties"] and "`timeframes`" in pp.PLAN_SYSTEM


@pytest.mark.parametrize("source,words,kinds,extra", [
    ("outputs: { buy: { type: 'marker' } }", "recreate this", ["band"], True),
    ("plotshape(cross, style=shape.triangleup)", "recreate this", ["line", "fill"], True),
    ("outputs: { buy: { type: 'marker' } }", "recreate this", ["marker"], False),
    ("outputs: { buy: { type: 'marker' } }", "recreate this with buy signals", ["band"], False),
    ("if (bar.isLast) bar.table('t', 'top_right', [['a']])", "recreate this", ["line"], True),
    ("if (bar.isLast) bar.table('t', 'top_right', [['a']])", "recreate this", ["table"], False),
    ("plot(x)", "recreate this", ["line"], False),
])
def test_a_kind_the_picture_does_not_show_is_an_extra(source, words, kinds, extra):
    plan = {"parts": [{"part": k, "kind": k} for k in kinds]}
    assert bool(pp.extra_findings(source, words, plan)) is extra
    assert pp.extra_findings(source, words, None) == []


def test_an_added_part_costs_the_one_repair(conv, clean_env, model, vision_on, lane):
    band = {"parts": [{"part": "trend ribbon", "kind": "band"}], "not_held": [], "timeframes": ["D"]}
    added = ("indicator({ name: 'Ribbon', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [], outputs: {"
             " a: { type: 'line' }, b: { type: 'line' }, buy: { type: 'marker', position: 'below' } },"
             " compute(bar) { return { a: bar.ta.ema(bar.close, 8), b: bar.ta.ema(bar.close, 21), buy: false } } })")
    client = model([js_writes(added, [{"part": "trend ribbon", "kind": "band", "drawn": True}]),
                    js_writes(ENDED, [{"part": "trend ribbon", "kind": "band", "drawn": True}])], plan=band)
    r = ask(conv, image=PICTURE)
    assert len(client.calls) == 2, (r.get("gate"), r.get("reason"))
    assert "markers the picture does not show" in str(client.calls[1]["messages"])


def test_a_timeframe_read_must_be_declared():
    src = "indicator({ timeframes: ['W'], symbols: ['SPY'] }); bar.tf('M', 'close'); bar.symbol('SPY', 'close', 'W')"
    assert "timeframe M" in sjs.reads_problem(src)
    assert sjs.reads_problem(src.replace("['W']", "['W', 'M']")) is None
    assert "timeframe W" in sjs.reads_problem("indicator({ timeframes: [], symbols: ['SPY'] }); bar.symbol(s, 'close', 'W')")


@pytest.mark.parametrize("tf,declared,problem", [
    ("D", "['60', '240', 'D']", True), ("D", "['W', 'M']", False), ("60", "['240', 'D']", False),
    ("60", "['60']", True), ("D", "[]", False), (None, "['60']", False),
])
def test_a_timeframe_not_above_the_charts_own_is_sent_back(tf, declared, problem):
    src = f"indicator({{ symbols: [], timeframes: {declared} }})"
    chart = {"sym": "AAPL", "tf": tf} if tf else None
    got = sjs.timeframe_problem(src, chart)
    assert bool(got) is problem
    if problem:
        assert "not above this chart's own timeframe" in got


def test_the_fidelity_rule_keeps_tables_short_and_timeframes_readable():
    assert "cell helper" in pp.PICTURE_FIDELITY_RULE and "not above THIS chart's own" in pp.PICTURE_FIDELITY_RULE


def test_a_build_reading_a_timeframe_below_the_chart_is_sent_back_before_it_ships(conv, clean_env, model, vision_on,
                                                                                 lane):
    low = ("indicator({ name: 'Grid', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: ['60'], outputs: {"
           " a: { type: 'line' } }, compute(bar) { return { a: bar.tf('60', 'close') } } })")
    client = model([js_writes(low, [GAP]), js_writes(ENDED, [GAP])], plan=ZONES)
    r = ask(conv, image=PICTURE)
    assert len(client.calls) == 2 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "not above this chart's own timeframe" in str(client.calls[1]["messages"])


# ── round 5: render and compare; both sides of a pair ──

from api.services import picture_compare as pc  # noqa: E402
from api.services import picture_render as prender  # noqa: E402


@pytest.mark.parametrize("source,words,found", [
    ("const bullColor = '#0f0'; if (bullish) bar.box(...)", "recreate", True),
    ("const bullColor = '#0f0'; const bearColor = '#f00'", "recreate", False),
    ("const bullColor = '#0f0'", "only the bullish ones", False),
    ("const bullColor = '#0f0'", "just recreate this", True),
    ("const bearColor = '#f00'", "recreate", True),
    ("outputs: { buy: { type: 'marker' } }", "recreate", True),
    ("outputs: { buy: { type: 'marker' }, sell: { type: 'marker' } }", "recreate", False),
    ("plot(ta.ema(close, 20))", "recreate", False),
])
def test_one_side_of_a_pair_is_a_finding(source, words, found):
    assert bool(pp.symmetry_findings(source, words)) is found


def test_a_run_is_drawn_as_a_png():
    bars = sjs._probe_bars(200)
    meta = {"pane": "price", "outputs": {
        "a": {"type": "line", "color": "#2962ff"}, "b": {"type": "line", "color": "#ff9800"},
        "band": {"type": "fill", "between": ["a", "b"], "color": "#26a69a33"},
        "up": {"type": "marker", "position": "below", "shape": "triangleUp", "color": "#00ff00"}}}
    cols = {"a": [b["c"] * 1.01 for b in bars], "b": [b["c"] * 0.99 for b in bars], "band": [b["c"] for b in bars],
            "band__color": [3422552319] * len(bars), "up": [i % 9 == 0 for i in range(len(bars))]}
    drawings = [{"kind": "box", "props": {"left": 150, "right": 160, "top": 1100, "bottom": 1050, "bgcolor": "#FF000033"}},
                {"kind": "label", "props": {"x": 170, "y": 1100, "text": "HH", "color": "#FF0000"}},
                {"kind": "table", "props": {"position": "top_right"},
                 "cells": [{"row": 0, "col": 0, "props": {"text": "x", "bgcolor": "#123456"}}]}]
    png = prender.render_png(bars, meta, cols, drawings)
    assert png and png[:4] == b"\x89PNG"
    assert prender.render_png([], meta, cols, drawings) is None
    assert prender._hex(3422552319)[:3] == (1.0, 0.0, 0.0) and abs(prender._hex(3422552319)[3] - 0x33 / 255) < 1e-9


def test_the_compare_is_flagged_bounded_and_says_its_differences(conv, clean_env, model, monkeypatch):
    client = model([])
    client.compares = [{"differences": ["the fill should turn red when the fast line is below"], "score": 40}]
    monkeypatch.setattr(pc, "_render", lambda result, chart: (b"\x89PNG fake", True))
    trace = {}
    got = pc.compare(PICTURE, {"turn": "js"}, CHART, user_id="u1", cap_usd=5.0, calls=[], trace=trace)
    assert got == {"differences": ["the fill should turn red when the fast line is below"], "score": 40}
    sent = client.compare_calls[0]["messages"][0]["content"]
    assert [c["type"] for c in sent] == ["image", "image", "text"] and sent[1]["source"]["media_type"] == "image/png"
    assert sent[0]["source"]["data"] == PICTURE["data"] and pc.NO_COLOURS not in sent[2]["text"]
    assert trace["picture_compare"][0]["score"] == 40
    assert "fill should turn red" in pc.findings(got)[0] and pc.findings(None) == []
    monkeypatch.setenv(pc.FLAG, "0")
    assert pc.compare(PICTURE, {"turn": "js"}, CHART, user_id="u1", cap_usd=5.0, calls=[], trace={}) is None
    monkeypatch.setenv(pc.FLAG, "1")
    monkeypatch.setattr(dc, "turn_seconds_left", lambda: pc.MIN_LEFT_S - 1)
    t2 = {}
    assert pc.compare(PICTURE, {"turn": "js"}, CHART, user_id="u1", cap_usd=5.0, calls=[], trace=t2) is None
    assert t2["picture_compare_skipped"] == "time" and len(client.compare_calls) == 1


def _review(monkeypatch, scores):
    seq = list(scores)
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    first = {"ok": True, "turn": "js", "script": {"source": ENDED, "name": "Gaps"}, "parts": [GAP], "reply": "Gaps."}
    second = {"ok": True, "turn": "js", "script": {"source": ENDED + " // v2", "name": "Gaps"}, "parts": [GAP],
              "reply": "Gaps v2."}
    notes, trace = [], {}
    out = dc.picture_review(first, "recreate this", lambda note, prior: (notes.append(note), second)[1], trace=trace,
                            compare=lambda built: seq.pop(0) if seq else None)
    return out, notes, trace


def test_the_differences_go_to_the_one_repair_and_the_better_build_is_kept(monkeypatch):
    monkeypatch.setenv(pc.RECHECK_FLAG, "1")                    # (round 6) the recheck is off unless asked for
    monkeypatch.setenv(pc.REPAIR_BELOW_ENV, "100")              # (round 6) and a compare alone repairs a low score
    out, notes, trace = _review(monkeypatch, [{"differences": ["labels sit at the first bar"], "score": 40},
                                              {"differences": [], "score": 70}])
    assert "labels sit at the first bar" in notes[0] and out["reply"].startswith("Gaps v2")
    assert trace["picture_repair"]["kept"] is True and trace["picture_repair"]["compared"] is True
    out, notes, trace = _review(monkeypatch, [{"differences": ["labels sit at the first bar"], "score": 60},
                                              {"differences": ["worse"], "score": 30}])
    assert out["reply"].startswith("Gaps.") and trace["picture_repair"]["kept"] is False
    out, notes, trace = _review(monkeypatch, [])
    assert notes == [] and "picture_repair" not in trace


def test_a_picture_showing_both_sides_checks_the_scripts_own_direction_words():
    both = {"parts": [{"part": "bullish divergence lines", "kind": "segment"},
                      {"part": "bearish divergence lines", "kind": "segment"}]}
    assert "only one direction" in pp.symmetry_findings("const upCol = '#0f0'", "recreate", both)[0]
    assert pp.symmetry_findings("const upCol = '#0f0', dnCol = '#f00'", "recreate", both) == []
    assert pp.symmetry_findings("const upCol = '#0f0'", "recreate") == []          # nothing shown, nothing named
    assert pp.symmetry_findings("const upCol = '#0f0'", "only the bullish ones", both) == []


def test_the_one_repair_carries_the_missing_side(monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    one = ENDED.replace("'#26a69a'", "bullColor")
    first = {"ok": True, "turn": "js", "script": {"source": one, "name": "Gaps"}, "parts": [GAP], "reply": "Gaps."}
    notes, trace = [], {}
    dc.picture_review(first, "recreate this", lambda note, prior: (notes.append(note), first)[1], trace=trace)
    assert "never the bearish side" in notes[0] and trace["picture_repair"]["sides"] == 1


def test_no_compare_is_made_when_its_repair_would_not_fit(monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda: False)
    made = []
    first = {"ok": True, "turn": "js", "script": {"source": ENDED, "name": "Gaps"}, "parts": [GAP], "reply": "Gaps."}
    dc.picture_review(first, "recreate this", lambda note, prior: first, trace={},
                      compare=lambda built: made.append(built))
    assert made == []


def test_a_pine_build_is_rendered_through_the_door_verify_engine(monkeypatch):
    from api.services import door_self_verify as dsv
    from api.services import door_verify_engine as dve
    bars = sjs._probe_bars(120)
    asked = []
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: bars)
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dve, "run", lambda req: (asked.append(req), {
        "ok": True, "meta": {"pane": "pane", "outputs": {"rsi": {"type": "line"}, "ob#0": {"type": "hline", "price": 70}}},
        "columns": {"rsi": [50.0] * len(bars)}})[1])
    built = {"turn": "script", "script": {"pine": "//@version=6\nindicator('x')\nplot(ta.rsi(close, 14))"}}
    run = pc._run(built, CHART)
    assert asked[0]["lane"] == "pine" and asked[0]["source"].startswith("//@version") and asked[0]["cut"] == 0
    assert run["meta"]["pane"] == "own" and run["colours"] is False and run["drawings"] is None
    png, colours = pc._render(built, CHART)
    assert png[:4] == b"\x89PNG" and colours is False
    assert pc._run(built, None) is None                                         # no chart: the chart door has no bars
    assert asked[0]["placed"] == pc.PINE_PLACED_MAX                             # (round 6) the bundle places drawings
    box = {"kind": "box", "props": {"left": 100, "right": 110, "top": 1.2, "bottom": 1.0, "bgcolor": "#00ff0033"}}
    monkeypatch.setattr(dve, "run", lambda req: {"ok": True, "meta": {"pane": "price", "outputs": {}}, "columns": {},
                                                 "drawings": {"ops": 1, "placed": [box]}})
    assert pc._run(built, CHART)["drawings"] == [box]
    monkeypatch.setattr(dve, "run", lambda req: {"ok": True, "meta": {"pane": "price", "outputs": {}}, "columns": {},
                                                 "drawings": {"ops": 1, "placed": None}})
    assert pc._run(built, CHART) is None                                        # drawings it could not place: not drawn
    monkeypatch.setattr(dve, "run", lambda req: {"ok": False, "skip": "runtime-lane"})
    assert pc._render(built, CHART) is None


def test_a_pine_render_tells_the_comparer_its_colours_are_placeholders(conv, clean_env, model, monkeypatch):
    client = model([])
    monkeypatch.setattr(pc, "_render", lambda result, chart: (b"\x89PNG fake", False))
    pc.compare(PICTURE, {"turn": "script"}, CHART, user_id="u1", cap_usd=5.0, calls=[], trace={})
    assert pc.NO_COLOURS in client.compare_calls[0]["messages"][0]["content"][2]["text"]


def test_a_javascript_build_is_run_in_the_sandbox_with_its_drawings():
    src = ("indicator({ name: 'Z', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [], outputs: {"
           " a: { type: 'line', color: '#2962ff' } }, compute(bar) { bar.box('z', Math.max(0, bar.index - 3), bar.high,"
           " bar.index, bar.low, { bgcolor: '#26a69a33' }); return { a: bar.close } } })")
    run = pc._run({"turn": "js", "script": {"source": src}}, None)
    assert run["colours"] is True and run["drawings"] and run["drawings"][0]["kind"] == "box"
    assert len(run["columns"]["a"]) == len(run["bars"])
    assert pc._run({"turn": "js", "script": {"source": src.replace("symbols: []", "symbols: ['SPY']")}}, None) is None


def test_a_javascript_builds_declared_reads_are_supplied_from_the_store(monkeypatch):
    from api.services import door_self_verify as dsv
    from api.services import script_server_lane as ssl
    bars = sjs._probe_bars(120)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: bars)
    asked, ran = [], []
    monkeypatch.setattr(dsv, "js_supply", lambda source, sym, tf: (asked.append((sym, tf)),
                                                                   lambda rows: {"reads": {"n": len(rows)}})[1],
                        raising=False)
    monkeypatch.setattr(ssl, "run", lambda source, rows, **kw: (ran.append(kw), {"meta": {}, "columns": {}})[1])
    src = "indicator({ symbols: ['QQQ'], timeframes: [] })"
    run = pc._run({"turn": "js", "script": {"source": src}}, CHART)
    assert run is not None and asked == [(CHART["sym"].upper(), CHART.get("tf") or "D")]
    assert ran[0]["reads"] == {"n": len(bars)} and ran[0]["raw_drawings"] is True
    monkeypatch.setattr(dsv, "js_supply", lambda source, sym, tf: None)
    assert pc._run({"turn": "js", "script": {"source": src}}, CHART) is None   # a read not supplied: not compared


# ── round 6: the picture's own parts checked against the source; the compare made and acted on only where it pays ──

TWO_LINES_FILL = {"parts": [{"part": "RSI line", "kind": "line"}, {"part": "signal line", "kind": "line"},
                            {"part": "shading between RSI and signal", "kind": "fill"}]}
LINES_ONLY = {"parts": [{"part": "fast average", "kind": "line"}, {"part": "slow average", "kind": "line"}]}
_TWO = ("indicator({ name: 'R', outputs: { a: { type: 'line' }, b: { type: 'line' } }, compute(bar) {"
        " return { a: bar.close, b: bar.open } } })")


def test_a_part_the_picture_shows_that_the_source_never_draws_is_a_finding():
    found = pp.plan_missing_findings(_TWO, TWO_LINES_FILL)
    assert len(found) == 1 and "shading between RSI and signal" in found[0] and "(a fill)" in found[0]
    assert pp.plan_missing_findings(_TWO.replace("b: { type: 'line' }", "b: { type: 'line' }, f: { type: 'fill' }"),
                                    TWO_LINES_FILL) == []
    assert pp.plan_missing_findings(_TWO, TWO_LINES_FILL, "recreate it without the fill") == []
    assert pp.plan_missing_findings(_TWO, None) == []


def test_only_a_picture_of_presence_settled_parts_can_skip_the_compare():
    assert pp.plan_settled_by_presence(LINES_ONLY) is True
    assert pp.plan_settled_by_presence(TWO_LINES_FILL) is False and pp.plan_settled_by_presence(None) is False


def _review6(monkeypatch, plan, source, diff):
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    first = {"ok": True, "turn": "js", "script": {"source": source, "name": "R"}, "parts": [], "reply": "R."}
    second = {**first, "script": {"source": source + " // v2", "name": "R"}, "reply": "R v2."}
    notes, made, trace = [], [], {}
    out = dc.picture_review(first, "recreate this", lambda note, prior: (notes.append(note), second)[1], trace=trace,
                            plan=plan, compare=lambda built: (made.append(built), diff)[1])
    return out, notes, made, trace


def test_a_picture_the_checks_already_agree_with_is_not_compared(monkeypatch):
    out, notes, made, trace = _review6(monkeypatch, LINES_ONLY, _TWO, {"differences": ["x"], "score": 10})
    assert made == [] and notes == [] and trace["picture_compare_skipped"] == "agreed"


def test_a_compare_alone_repairs_only_a_low_score_and_never_compares_the_repair(monkeypatch):
    with_fill = _TWO.replace("b: { type: 'line' }", "b: { type: 'line' }, f: { type: 'fill' }")
    hi = {"differences": ["the fill is a shade lighter"], "score": pc.REPAIR_BELOW_DEFAULT}
    out, notes, made, trace = _review6(monkeypatch, TWO_LINES_FILL, with_fill, hi)
    assert len(made) == 1 and notes == [] and out["reply"] == "R."
    lo = {"differences": ["the fill never turns red"], "score": pc.REPAIR_BELOW_DEFAULT - 1}
    out, notes, made, trace = _review6(monkeypatch, TWO_LINES_FILL, with_fill, lo)
    assert len(made) == 1 and "never turns red" in notes[0] and out["reply"] == "R v2."
    assert trace["picture_repair"]["compared"] is True
    monkeypatch.setenv(pc.REPAIR_BELOW_ENV, "20")
    out, notes, made, trace = _review6(monkeypatch, TWO_LINES_FILL, with_fill, lo)
    assert notes == []


def test_a_missing_picture_part_repairs_and_carries_the_compare_with_it(monkeypatch):
    hi = {"differences": ["no shading between the lines"], "score": 90}
    out, notes, made, trace = _review6(monkeypatch, TWO_LINES_FILL, _TWO, hi)
    assert "shading between RSI and signal" in notes[0] and "no shading between the lines" in notes[0]
    assert trace["picture_repair"]["unshown"] == 1


# ── round 5: a program that runs but draws nothing, or whose output the browser refuses, is repaired first ──

_OK = ("indicator({ name: 'S', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [], outputs: {"
       " sig: { type: 'line' } }, compute(bar) { return { sig: bar.close } } })")


@pytest.mark.parametrize("source,said", [
    (_OK, None),
    (_OK.replace("{ sig: bar.close }", "{ sig: { value: bar.close } }"), "returned an object"),
    (_OK.replace("{ sig: bar.close }", "{ sig: NaN }"), "`sig` has no number"),
    (_OK.replace("{ sig: bar.close }", "{ sig: undefined }"), "`sig` has no number"),
    (_OK.replace("outputs: { sig: { type: 'line' } }", "outputs: {}").replace("{ sig: bar.close }", "{}"),
     "draws nothing"),
    (_OK.replace("outputs: { sig: { type: 'line' } }", "outputs: {}").replace(
        "return { sig: bar.close }", "bar.label('l', bar.index, bar.high, 'x'); return {}"), None),
    (_OK.replace("sig: { type: 'line' }", "sig: { type: 'marker' }").replace("{ sig: bar.close }", "{ sig: false }"),
     None),
])
def test_an_output_the_browser_would_refuse_or_that_draws_nothing_is_a_problem(source, said):
    problem, _ = sjs.program_check(source)
    assert (problem is None) if said is None else (said in problem), problem


def test_a_line_that_appears_once_a_setting_is_typed_is_not_a_problem():
    typed = _OK.replace("inputs: {}", "inputs: { cost: { type: 'float', default: 0, label: 'Your cost' } }").replace(
        "{ sig: bar.close }", "{ sig: bar.input.cost > 0 ? bar.input.cost : null }")
    assert sjs.program_check(typed)[0] is None
    assert "`sig` has no number" in sjs.program_check(typed.replace("bar.input.cost > 0", "bar.input.cost < 0"))[0]


def test_an_object_output_is_repaired_before_it_ships(conv, clean_env, model, lane):
    bad = _OK.replace("{ sig: bar.close }", "{ sig: { value: bar.close } }")
    client = model([js_writes(bad), js_writes(_OK)])
    r = ask(conv, "draw the close as a line in javascript")
    assert len(client.calls) == 2 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "returned an object" in str(client.calls[1]["messages"])


def test_a_low_scoring_formula_build_of_a_picture_is_built_again_as_javascript(monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    built = {"ok": True, "disposition": "change", "envelope": {"ops": [{"op": "x"}]}, "reply": "A line."}
    js_out = {"ok": True, "turn": "js", "script": {"source": "indicator({})"}, "reply": "JS."}
    lo = {"differences": ["no zones"], "score": pc.REPAIR_BELOW_DEFAULT - 1}
    hi = {"differences": [], "score": pc.REPAIR_BELOW_DEFAULT}
    trace = {}
    assert dc.formula_picture_check(built, lambda r: lo, lambda: js_out, trace=trace) is js_out
    assert trace["picture_formula_to_js"] == {"score": lo["score"], "kept": True}
    assert dc.formula_picture_check(built, lambda r: hi, lambda: js_out, trace={}) is built
    assert dc.formula_picture_check(built, lambda r: lo, lambda: {"ok": False}, trace={}) is built
    assert dc.formula_picture_check(built, lambda r: None, lambda: js_out, trace={}) is built
    asked = {**built, "disposition": "clarify"}
    assert dc.formula_picture_check(asked, lambda r: lo, lambda: js_out, trace={}) is asked


def test_a_formula_build_is_rendered_through_the_door_verify_engine(monkeypatch):
    from api.services import door_self_verify as dsv
    from api.services import door_verify_engine as dve
    bars = sjs._probe_bars(120)
    asked = []
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: bars)
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dve, "run", lambda req: (asked.append(req), {
        "ok": True, "meta": {"pane": "price", "outputs": {"ema": {"type": "line"}}},
        "columns": {"ema": [b["c"] for b in bars]}})[1])
    run = pc._run({"ok": True, "envelope": {"ops": [{"op": "addPlot"}]}}, CHART)
    assert asked[0]["lane"] == "formula" and asked[0]["envelope"] == {"ops": [{"op": "addPlot"}]}
    assert run["colours"] is False and run["meta"]["pane"] == "price"
    assert pc._run({"ok": True, "envelope": {"ops": []}}, CHART) is None and len(asked) == 1


def test_a_pictures_formula_build_that_scores_low_is_rebuilt_in_javascript_end_to_end(conv, clean_env, model,
                                                                                    vision_on, lane, monkeypatch):
    from tests.test_g1_picture_turn import SAID, ema_change
    monkeypatch.setattr(pc, "_render", lambda result, chart: (b"\x89PNG fake", False))
    client = model([emits(ema_change(SAID)), js_writes(ENDED, [GAP])], plan=LINE_ONLY)
    client.compares = [{"differences": ["the picture shows a band, the render one line"], "score": 5}]
    r = ask(conv, image=PICTURE)
    assert [c["tools"][0]["name"] for c in client.calls] == [dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"),)
    assert r["ok"] is True and r["turn"] == "js"
    client = model([emits(ema_change(SAID))], plan=LINE_ONLY)
    client.compares = [{"differences": [], "score": 95}]
    r = ask(conv, image=PICTURE)
    assert [c["tools"][0]["name"] for c in client.calls] == [dc.TOOL_NAME] and r.get("turn") != "js"


def test_what_the_picture_review_did_is_in_the_turns_usage_as_counts_and_scores(conv, clean_env, model, vision_on,
                                                                                 lane, monkeypatch):
    monkeypatch.setattr(pc, "_render", lambda result, chart: (b"\x89PNG fake", True))
    client = model([js_writes(ENDED, [GAP])], plan=ZONES)          # zones: not settled by presence, so compared
    client.compares = [{"differences": ["the secret words of the comparer"], "score": 77}]
    r = ask(conv, image=PICTURE)
    said = r["usage"]["picture"]
    assert said["picture_compare"][0]["score"] == 77 and "secret" not in str(said)
    assert set(said) <= set(dc.PICTURE_TRACE_KEYS)


# ── round 7: the picture's looks (a colour that switches, levels broken into segments); a formula build's companion ──

SWITCHING = {"parts": [{"part": "trend band fill", "kind": "fill", "switches": True}]}


@pytest.mark.parametrize("source,found", [
    ("outputs: { f: { type: 'fill', color: '#00ff0033' } }", True),
    ("return { f: { color: up ? '#00ff0033' : '#ff000033' } }", False),
    ("fill(p1, p2, color = trend > 0 ? color.green : color.red)", False),
    ("col = up ? #00ff00 : #ff0000", False),
    ("fill(p1, p2, color.from_gradient(x, 0, 1, color.red, color.green))", False),
    ("x = a ? 1 : 2\nfill(p1, p2, color.green)", True),
])
def test_a_switching_colour_drawn_in_one_colour_is_a_finding(source, found):
    assert bool(pp.switch_findings(source, SWITCHING)) is found
    assert pp.switch_findings(source, {"parts": [{"part": "band fill", "kind": "fill"}]}) == []


def test_candles_coloured_in_the_picture_and_never_coloured_by_the_script_are_a_missing_part():
    plan = {"parts": [{"part": "candles coloured by trend", "kind": "colour"}]}
    assert "candles coloured by trend" in pp.plan_missing_findings("plot(close)", plan)[0]
    for source in ("barcolor(up ? color.green : color.red)", "bgcolor(c)", "x: { type: 'line', barColor: true }",
                   "c: { type: 'candles' }", "b: { type: 'background' }"):
        assert pp.plan_missing_findings(source, plan) == [], source


def test_the_parts_read_keeps_each_parts_looks_and_the_build_is_told_them(conv, clean_env, model, vision_on):
    plan = {"parts": [{"part": "trend fill", "kind": "fill", "switches": True},
                      {"part": "stepped stop", "kind": "line", "breaks": True},
                      {"part": "signal line", "kind": "line"}], "not_held": []}
    model([], plan=plan)
    got = pp.read_parts(PICTURE, user_id="u1", cap_usd=5.0, calls=[], trace={})
    assert got["parts"][0]["switches"] is True and got["parts"][1]["breaks"] is True
    assert "switches" not in got["parts"][2] and "breaks" not in got["parts"][2]
    said = pp.plan_text(got)
    assert "trend fill (fill, its colour switches per bar)" in said and "gaps where it changes" in said
    tool = pp.plan_tool()["input_schema"]["properties"]["parts"]["items"]["properties"]
    assert set(pp.PLAN_FLAGS) <= set(tool)


def test_a_held_level_joined_where_it_changes_is_found_and_a_broken_one_is_not():
    held = [100.0] * 10 + [105.0] * 10 + [103.0] * 10 + [108.0] * 10
    broken = [None if i in (10, 20, 30) else v for i, v in enumerate(held)]
    smooth = [100.0 + i * 0.5 for i in range(40)]
    meta = {"outputs": {"h": {"type": "line"}, "b": {"type": "step"}, "s": {"type": "line"},
                        "m": {"type": "marker"}}}
    cols = {"h": held, "b": broken, "s": smooth, "m": held}
    assert pc.joined_levels(meta, cols) == ["h"]


def test_the_break_check_runs_only_for_a_picture_that_breaks_its_levels(monkeypatch):
    ran = []
    held = [100.0] * 10 + [105.0] * 10 + [103.0] * 10 + [108.0] * 10
    monkeypatch.setattr(pc, "_run", lambda result, chart: (ran.append(1), {
        "meta": {"outputs": {"stop": {"type": "line"}}}, "columns": {"stop": held}})[1])
    assert pc.break_findings({}, CHART, {"parts": [{"part": "stop", "kind": "line"}]}) == [] and ran == []
    got = pc.break_findings({}, CHART, {"parts": [{"part": "stop", "kind": "line", "breaks": True}]})
    assert "`stop` joins its levels" in got[0] and ran == [1]


def test_the_looks_go_to_the_one_repair(monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    first = {"ok": True, "turn": "js", "script": {"source": _TWO, "name": "R"}, "parts": [], "reply": "R."}
    notes, trace = [], {}
    plan = {"parts": [{"part": "RSI line", "kind": "line", "switches": True}]}
    dc.picture_review(first, "recreate this", lambda note, prior: (notes.append(note), first)[1], trace=trace,
                      plan=plan, look=lambda built: ["`a` joins its levels with vertical lines"])
    assert "joins its levels" in notes[0] and "changes colour with the trend" in notes[0]
    assert trace["picture_repair"]["looks"] == 2


def test_a_formula_build_and_its_companion_script_are_drawn_as_one_picture(monkeypatch):
    bars = sjs._probe_bars(60)
    f_run = {"bars": bars, "meta": {"pane": "own", "outputs": {"osc": {"type": "line"}}},
             "columns": {"osc": [1.0] * 60}, "drawings": None, "colours": False}
    p_run = {"bars": bars, "meta": {"pane": "price", "outputs": {"ma": {"type": "line"}}},
             "columns": {"ma": [b["c"] for b in bars]}, "drawings": [{"kind": "label", "props": {"x": 5, "y": 1}}],
             "colours": False}
    monkeypatch.setattr(pc, "_run_formula", lambda result, chart: f_run)
    seen = []
    real_run = pc._run
    monkeypatch.setattr(pc, "_run", lambda result, chart: (seen.append(result), p_run)[1]
                        if result.get("turn") == "script" else real_run(result, chart))
    pair = {"ok": True, "envelope": {"ops": [1]},
            "second_indicator": {"ok": True, "turn": "script", "script": {"pine": "//@version=5"}}}
    run = real_run(pair, CHART)
    assert seen and run["meta"]["pane"] == "own"
    assert run["meta"]["outputs"]["p0_osc"]["_pane"] == "own" and run["meta"]["outputs"]["p1_ma"]["_pane"] == "price"
    assert run["columns"]["p1_ma"] == p_run["columns"]["ma"] and run["drawings"][0]["_pane"] == "price"
    png = prender.render_png(run["bars"], run["meta"], run["columns"], run["drawings"])
    assert png[:4] == b"\x89PNG"
    monkeypatch.setattr(pc, "_run_formula", lambda result, chart: None)
    assert real_run(pair, CHART) is None


def test_a_pictures_formula_build_with_a_companion_script_is_checked_too(conv, clean_env, model, vision_on, lane,
                                                                         monkeypatch):
    from tests.test_g1_picture_turn import SAID, ema_change
    monkeypatch.setattr(pc, "_render", lambda result, chart: (b"\x89PNG fake", False))
    monkeypatch.setattr(dc, "second_indicator_ask", lambda result: "an RSI below")
    monkeypatch.setattr(dc, "with_second_indicator", lambda result, **kw: {**result, "second_indicator": {"ok": True}})
    client = model([emits(ema_change(SAID)), js_writes(ENDED, [GAP])], plan=LINE_ONLY)
    client.compares = [{"differences": ["the RSI pane is missing"], "score": 5}]
    r = ask(conv, image=PICTURE)
    assert r["ok"] is True and r["turn"] == "js", (r.get("gate"), r.get("turn"))


# ── round 8: colours counted, smooth curves, heatmaps and profiles self-checked, small parts read ──

def _js_run(outputs, columns, drawings=None):
    return {"bars": sjs._probe_bars(60), "meta": {"pane": "price", "outputs": outputs}, "columns": columns,
            "drawings": drawings, "colours": True}


def test_a_parts_colour_count_is_compared_with_the_builds_distinct_colours():
    plan = {"parts": [{"part": "SAR dots", "kind": "marker", "colours": 2},
                      {"part": "trend band fill", "kind": "fill", "colours": 2}]}
    one = _js_run({"dots": {"type": "marker", "color": "#ffffff"},
                   "band": {"type": "fill", "between": ["a", "b"], "color": "#00ff0033"}},
                  {"band__color": [11] * 60})
    found = pc.colour_findings(one, plan)
    assert len(found) == 2 and "SAR dots shows 2 colours" in found[0] and "draws it in 1" in found[0]
    two = _js_run({"up": {"type": "marker", "color": "#ffffff"}, "dn": {"type": "marker", "color": "#ff69b4"},
                   "band": {"type": "fill", "between": ["a", "b"]}}, {"band__color": [11, 22] * 30})
    assert pc.colour_findings(two, plan) == []
    assert pc.colour_findings({**one, "colours": False}, plan) == []          # a run with no colours says nothing
    assert pc.colour_findings(one, {"parts": [{"part": "dots", "kind": "marker"}]}) == []


def test_each_outputs_distinct_colours_are_counted_by_its_type():
    assert pc.output_colours("bg", {"type": "background"}, {"bg": [1, 2, None, 3]}) == 3
    assert pc.output_colours("l", {"type": "line", "barColor": True}, {"l__color": [5, 5, 6]}) == 2
    assert pc.output_colours("a", {"type": "arrow"}, {}) == 2
    assert pc.output_colours("x", {"type": "line"}, {"x": [1, 2]}) == 1


def test_a_smooth_curve_built_jagged_or_stepped_is_a_finding():
    import math
    plan = {"parts": [{"part": "trend curve", "kind": "line", "smooth": True}]}
    smooth = [100 + 5 * math.sin(i / 10) for i in range(80)]
    jagged = [100 + (i % 2) * 2 + i * 0.1 for i in range(80)]
    stepped = [100 + (i // 10) for i in range(80)]
    assert pc.smooth_findings(_js_run({"c": {"type": "line"}}, {"c": smooth}), plan) == []
    assert "is jagged or stepped" in pc.smooth_findings(_js_run({"c": {"type": "line"}}, {"c": jagged}), plan)[0]
    assert pc.smooth_findings(_js_run({"c": {"type": "line"}}, {"c": stepped}), plan)
    assert pc.smooth_findings(_js_run({"c": {"type": "line"}}, {"c": jagged}), {"parts": [{"part": "c", "kind": "line"}]}) == []


def test_a_heatmap_or_profile_is_self_checked_for_bins_coverage_and_a_ramp():
    plan = {"parts": [{"part": "volume profile", "kind": "profile"}]}
    ramp = ["#0000ff55", "#00ff0055", "#ffff0055", "#ff000055"]
    good = [{"kind": "box", "props": {"left": 0, "right": 5, "bottom": 100 + i, "top": 101 + i, "bgcolor": ramp[i % 4]}}
            for i in range(12)]
    assert pc.binned_findings(_js_run({}, {}, good), plan) == []
    few = good[:3]
    assert "draws 3" in pc.binned_findings(_js_run({}, {}, few), plan)[0]
    gappy = [b for i, b in enumerate(good) if i not in (3, 4, 5, 6)]
    assert any("empty rows" in f for f in pc.binned_findings(_js_run({}, {}, gappy), plan))
    flat = [{**b, "props": {**b["props"], "bgcolor": "#ff000055"}} for b in good]
    assert any("colour ramp" in f for f in pc.binned_findings(_js_run({}, {}, flat), plan))
    assert pc.binned_findings(_js_run({}, {}, few), {"parts": [{"part": "zones", "kind": "zone"}]}) == []


def test_the_looks_run_the_build_once_and_only_when_a_look_needs_a_run(monkeypatch):
    ran = []
    held = [100.0] * 10 + [105.0] * 10 + [103.0] * 10 + [108.0] * 10
    monkeypatch.setattr(pc, "_run", lambda result, chart: (ran.append(1), _js_run(
        {"stop": {"type": "line"}, "dots": {"type": "marker", "color": "#fff"}}, {"stop": held}))[1])
    assert pc.look_findings({}, CHART, {"parts": [{"part": "a", "kind": "line", "switches": True}]}) == [] and ran == []
    plan = {"parts": [{"part": "stop", "kind": "line", "breaks": True},
                      {"part": "dots", "kind": "marker", "colours": 2}]}
    got = pc.look_findings({}, CHART, plan)
    assert ran == [1] and any("joins its levels" in f for f in got) and any("shows 2 colours" in f for f in got)


def test_the_parts_read_counts_colours_and_marks_smooth_curves_and_small_parts_are_asked_for(conv, clean_env, model,
                                                                                         vision_on):
    plan = {"parts": [{"part": "SAR dots", "kind": "marker", "colours": 2},
                      {"part": "trend curve", "kind": "line", "smooth": True},
                      {"part": "single colour line", "kind": "line", "colours": 1},
                      {"part": "liquidity heatmap", "kind": "heatmap"}], "not_held": []}
    model([], plan=plan)
    got = pp.read_parts(PICTURE, user_id="u1", cap_usd=5.0, calls=[], trace={})
    assert got["parts"][0]["colours"] == 2 and got["parts"][1]["smooth"] is True
    assert "colours" not in got["parts"][2] and got["parts"][3]["kind"] == "heatmap"
    said = pp.plan_text(got)
    assert "SAR dots (marker, 2 colours)" in said and "trend curve (line, a smooth curve)" in said
    assert "SMALL parts" in pp.PLAN_SYSTEM and "reference or guide line" in pp.PLAN_SYSTEM
    assert pp.needs_script({"parts": [{"part": "heat", "kind": "heatmap"}]})
    assert "(g) A heatmap or a volume profile" in pp.PICTURE_FIDELITY_RULE and "(h) A line" in pp.PICTURE_FIDELITY_RULE


def test_a_counted_colour_is_also_a_switch_the_source_must_choose():
    plan = {"parts": [{"part": "SAR dots", "kind": "marker", "colours": 2}]}
    assert pp.switch_findings("outputs: { d: { type: 'marker', color: '#ffffff' } }", plan)
    assert pp.switch_findings("c = up ? '#ffffff' : '#ff69b4'", plan) == []


def test_a_round8_look_reaches_the_repair(conv, clean_env, model, vision_on, lane, monkeypatch):
    monkeypatch.setattr(pc, "_render", lambda result, chart: None)          # no compare: the look alone decides
    jagged = ("indicator({ name: 'J', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: [], outputs: {"
              " c: { type: 'line' } }, compute(bar) { return { c: bar.index % 2 ? bar.close + 50 : bar.close - 50 } } })")
    smooth = jagged.replace("bar.index % 2 ? bar.close + 50 : bar.close - 50", "bar.index")
    plan = {"parts": [{"part": "trend curve", "kind": "line", "smooth": True}], "not_held": []}
    client = model([emits(DECLINE), js_writes(jagged, [{"part": "trend curve", "kind": "line", "drawn": True}]),
                    js_writes(smooth, [{"part": "trend curve", "kind": "line", "drawn": True}])], plan=plan)
    r = ask(conv, image=PICTURE)
    names = [c["tools"][0]["name"] for c in client.calls]
    assert names == [dc.TOOL_NAME, sjs.TOOL_NAME, sjs.TOOL_NAME], (names, r.get("gate"))
    assert "is jagged or stepped" in str(client.calls[2]["messages"])


# ── round 8b (the 518f57 picture failures, as general checks): where levels and zones stop, zones cut from one candle,
# guide values, lines counted, a side the picture does not show, a repair that makes the source worse, a formula's
# missing kinds ──

def _levels_run(drawings, closes):
    bars = [{"o": c, "h": c + 1, "l": c - 1, "c": c} for c in closes]
    return {"bars": bars, "meta": {"outputs": {}}, "columns": {}, "drawings": drawings, "colours": True}


def _flat(x1, x2, y, **kw):
    return {"kind": "line", "props": {"x1": x1, "y1": y, "x2": x2, "y2": y, **kw}}


def test_levels_the_picture_ends_at_a_close_through_are_checked_where_they_end():
    closes = [100.0] * 10 + [110.0] * 10 + [100.0] * 10 + [110.0] * 10 + [100.0] * 20
    plan = {"parts": [{"part": "swing levels", "kind": "line", "ends": "cross"}]}
    # three levels at 105, each ended on a bar where the close crosses 105 (bars 10, 20, 30)
    at_cross = [_flat(2, 10, 105.0), _flat(12, 20, 105.0), _flat(22, 30, 105.0)]
    assert pc.ends_findings(_levels_run(at_cross, closes), plan) == []
    # the same levels ended at other bars (the next pivot), where no close crosses
    elsewhere = [_flat(2, 5, 105.0), _flat(12, 15, 105.0), _flat(22, 25, 105.0)]
    got = pc.ends_findings(_levels_run(elsewhere, closes), plan)
    assert "ends 3 of 3 at another bar" in got[0]
    # none ended at all: each deleted (only the live one, carried to the newest bar, is left)
    live = [_flat(40, 59, 105.0, extend="right")]
    assert "deletes it" in pc.ends_findings(_levels_run(live, closes), plan)[0]
    # CONTROLS: a picture that does not end its levels at a cross, and a sloping segment, say nothing
    assert pc.ends_findings(_levels_run(elsewhere, closes), {"parts": [{"part": "l", "kind": "line", "ends": "next"}]}) == []
    slope = [{"kind": "line", "props": {"x1": 2, "y1": 100, "x2": 5, "y2": 104}}] * 3
    assert pc.ends_findings(_levels_run(slope, closes), plan) == []


def test_zones_cut_from_one_candle_are_checked_against_that_candles_prices():
    closes = [100.0 + i for i in range(40)]
    plan = {"parts": [{"part": "pivot zones", "kind": "zone", "candle_edges": True}]}
    bars = _levels_run([], closes)["bars"]
    own = [{"kind": "box", "props": {"left": i, "right": i + 5, "top": bars[i]["h"], "bottom": bars[i]["c"]}}
           for i in (5, 15, 25)]
    assert pc.edge_findings(_levels_run(own, closes), plan) == []
    atr = [{"kind": "box", "props": {"left": i, "right": i + 5, "top": bars[i]["h"] + 3.3, "bottom": bars[i]["h"]}}
           for i in (5, 15, 25)]
    assert "3 of the script's 3 boxes are sized another way" in pc.edge_findings(_levels_run(atr, closes), plan)[0]
    assert pc.edge_findings(_levels_run(atr, closes), {"parts": [{"part": "z", "kind": "zone"}]}) == []


def test_the_new_looks_run_the_build_through_look_findings(monkeypatch):
    closes = [100.0] * 60
    monkeypatch.setattr(pc, "_run", lambda result, chart: _levels_run([_flat(40, 59, 105.0, extend="right")], closes))
    got = pc.look_findings({}, CHART, {"parts": [{"part": "levels", "kind": "line", "ends": "cross"}]})
    assert got and "deletes it" in got[0]


def test_the_pictures_guide_values_are_checked_against_the_sources_guides():
    plan = {"parts": [{"part": "oscillator", "kind": "line"}, {"part": "upper guide", "kind": "line", "level": 70},
                      {"part": "mid guide", "kind": "line", "level": 50},
                      {"part": "lower guide", "kind": "line", "level": 30}]}
    js_moved = "g1: { type: 'hline', price: 55 }, g2: { type: 'hline', price: 45 }"
    assert "draws 2" in pp.guide_findings(js_moved, plan)[0]
    js_three = js_moved + ", g3: { type: 'hline', price: 70 }"
    assert "guides at 55, 45" in pp.guide_findings(js_three, plan)[0]
    pine = "hline(70)\nhline(50, linestyle=hline.style_dashed)\nhline(30)"
    assert pp.guide_findings(pine, plan) == []
    assert pp.guide_findings("hline(ob)\nhline(mid)\nhline(os)", plan) == []      # values held in inputs: count only
    assert pp.guide_findings(js_moved, {"parts": [{"part": "osc", "kind": "line"}]}) == []


def test_the_pictures_lines_are_counted_against_the_lines_the_source_plots():
    plan = {"parts": [{"part": "oscillator", "kind": "line"}, {"part": "its average", "kind": "line"},
                      {"part": "mid guide", "kind": "line", "level": 50}]}
    one = "outputs: { osc: { type: 'line' }, sg: { type: 'value' }, g: { type: 'hline', price: 50 } }"
    assert "shows 2 lines" in pp.line_count_findings(one, plan)[0] and "plots 1" in pp.line_count_findings(one, plan)[0]
    two = one.replace("type: 'value'", "type: 'line'")
    assert pp.line_count_findings(two, plan) == []
    assert pp.line_count_findings("plot(a)\nplot(b)", plan) == []
    assert pp.line_count_findings(one + " bar.line('x', 1, 2, 3, 4)", plan) == []     # drawn lines are not counted
    assert pp.line_count_findings(one, {"parts": [{"part": "osc", "kind": "line"}]}) == []


def test_a_side_the_picture_does_not_show_is_never_demanded():
    buy_only = {"parts": [{"part": "Buy entry labels", "kind": "label"}, {"part": "close-entry labels", "kind": "label"},
                          {"part": "average", "kind": "line"}]}
    src = "const buy = bar.ta.crossover('f', 's')"
    assert pp.symmetry_findings(src, "recreate", buy_only) == []
    assert pp.symmetry_findings(src, "recreate")                                   # no picture read: the check stands
    both = {"parts": [{"part": "buy labels", "kind": "label"}, {"part": "sell labels", "kind": "label"}]}
    assert pp.symmetry_findings(src, "recreate", both)


def test_the_repair_note_asks_for_a_first_description():
    assert pp.FIRST_REPLY_RULE in pp.repair_note([], ["x"])


def test_a_repair_that_makes_the_source_checks_worse_is_not_kept(monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    plan = {"parts": [{"part": "oscillator", "kind": "line", "switches": True},
                      {"part": "upper guide", "kind": "line", "level": 70},
                      {"part": "lower guide", "kind": "line", "level": 30}]}
    first_src = "outputs: { o: { type: 'line' }, a: { type: 'hline', price: 70 }, b: { type: 'hline', price: 30 } }"
    worse_src = "outputs: { o: { type: 'line' }, a: { type: 'hline', price: 55 }, b: { type: 'hline', price: 45 } }"
    first = {"ok": True, "turn": "js", "script": {"source": first_src, "name": "O"}, "parts": [], "reply": "O."}
    worse = {"ok": True, "turn": "js", "script": {"source": worse_src, "name": "O"}, "parts": [], "reply": "W."}
    trace = {}
    got = dc.picture_review(first, "recreate this", lambda note, prior: worse, trace=trace, plan=plan)
    assert got["reply"].startswith("O.") and trace["picture_repair"]["regressed"] is True
    assert trace["picture_repair"]["kept"] is False
    better_src = first_src + " c ? '#00ff00' : '#ff0000'"
    better = {**worse, "script": {"source": better_src, "name": "O"}, "reply": "B."}
    trace = {}
    got = dc.picture_review(first, "recreate this", lambda note, prior: better, trace=trace, plan=plan)
    assert got["reply"].startswith("B.") and trace["picture_repair"]["kept"] is True


def test_a_formula_build_missing_a_kind_the_picture_shows_goes_to_javascript(monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    plan = {"parts": [{"part": "trend line", "kind": "line"}, {"part": "band-touch markers", "kind": "marker"}]}
    lines = {"bars": [], "meta": {"outputs": {"ma": {"type": "line"}, "up": {"type": "fill"}}}, "columns": {},
             "drawings": None, "colours": False}
    assert "band-touch markers (a marker)" in pc.run_missing_kinds(lines, plan)[0]
    marked = {**lines, "meta": {"outputs": {**lines["meta"]["outputs"], "m": {"type": "marker"}}}}
    assert pc.run_missing_kinds(marked, plan) == []
    built = {"ok": True, "disposition": "change", "envelope": {"ops": [{"op": "x"}]}, "reply": "A line."}
    js_out = {"ok": True, "turn": "js", "script": {"source": "indicator({})"}, "reply": "JS."}
    compared, trace = [], {}
    got = dc.formula_picture_check(built, lambda r: compared.append(r), lambda: js_out, trace=trace,
                                   unshown=lambda r: ["the picture shows markers"])
    assert got is js_out and compared == [] and trace["picture_formula_to_js"] == {"unshown": 1, "kept": True}
    hi = {"differences": [], "score": pc.REPAIR_BELOW_DEFAULT}
    assert dc.formula_picture_check(built, lambda r: hi, lambda: js_out, trace={}, unshown=lambda r: []) is built
    monkeypatch.setattr(pc, "_run", lambda result, chart: lines)
    assert pc.formula_unshown(built, CHART, plan) and pc.formula_unshown(built, CHART, {"parts": []}) == []


def test_the_parts_read_keeps_where_a_level_ends_candle_edges_and_a_guides_value(conv, clean_env, model, vision_on):
    plan = {"parts": [{"part": "pivot zones", "kind": "zone", "ends": "cross", "candle_edges": True},
                      {"part": "upper guide", "kind": "line", "level": 70},
                      {"part": "zone label", "kind": "label", "ends": "sideways", "level": 3}], "not_held": []}
    model([], plan=plan)
    got = pp.read_parts(PICTURE, user_id="u1", cap_usd=5.0, calls=[], trace={})
    z, g, lab = got["parts"]
    assert z["ends"] == "cross" and z["candle_edges"] is True and g["level"] == 70
    assert "ends" not in lab and "level" not in lab                       # an unknown end, a level off a line: dropped
    said = pp.plan_text(got)
    assert "ends at the bar where price closes through it" in said and "a fixed guide at 70" in said
    assert "one candle's own body and wick" in said
    tool = pp.plan_tool()["input_schema"]["properties"]["parts"]["items"]["properties"]
    assert tool["ends"]["enum"] == list(pp.ENDS) and "level" in tool and "candle_edges" in tool


def test_the_counted_checks_go_to_the_one_repair(monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    plan = {"parts": [{"part": "upper guide", "kind": "line", "level": 70}]}
    src = "outputs: { a: { type: 'hline', price: 55 } }"
    first = {"ok": True, "turn": "js", "script": {"source": src, "name": "O"}, "parts": [], "reply": "O."}
    notes, trace = [], {}
    dc.picture_review(first, "recreate this", lambda note, prior: (notes.append(note), first)[1], trace=trace, plan=plan)
    assert "guide lines sit at 70" in notes[0] and trace["picture_repair"]["counted"] == 1


@pytest.mark.parametrize("words, asked", [
    ("build this on my chart, but only keep gaps that haven't been filled yet", True),
    ("only show unfilled gaps", True), ("remove the filled gaps", True), ("delete broken levels", True),
    ("only the open ones", True), ("recreate this", False), ("keep the colors", False),
    ("only the bullish ones", False)])
def test_the_members_ask_to_keep_only_the_open_ones_is_read(words, asked):
    assert pp.asked_to_drop_spent(words) is asked


def test_when_the_member_asked_for_open_ones_only_a_filled_one_left_on_the_chart_is_a_finding():
    asked = "build this, but only keep gaps that haven't been filled yet"
    closes = [100.0] * 10 + [120.0] * 10 + [100.0] * 20
    bars = [{"o": c, "h": c + 1, "l": c - 1, "c": c} for c in closes]
    gap = {"kind": "box", "props": {"left": 10, "right": 12, "top": 110.0, "bottom": 105.0}}       # price later fills it
    run = {"bars": bars, "meta": {"outputs": {}}, "columns": {}, "drawings": [gap], "colours": True}
    got = pc.spent_kept_findings(run, asked)
    assert "1 of the 1" in got[0] and "remove each one" in got[0]
    open_gap = {"kind": "box", "props": {"left": 10, "right": 12, "top": 90.0, "bottom": 85.0}}    # never reached
    assert pc.spent_kept_findings({**run, "drawings": [open_gap]}, asked) == []
    assert pc.spent_kept_findings(run, "recreate this") == []                                    # nothing asked
    # the picture's "keep it on the chart" finding gives way to the member's ask
    plan = {"parts": [{"part": "gaps", "kind": "box", "ends": "cross"}]}
    live = {**run, "drawings": [{"kind": "box", "props": {"left": 30, "right": 39, "top": 90.0, "bottom": 85.0}}]}
    assert pc.ends_findings(live, plan, "recreate this") and pc.ends_findings(live, plan, asked) == []


def test_the_members_ask_makes_the_build_run_and_rides_the_one_repair(monkeypatch):
    asked = "only keep gaps that haven't been filled yet"
    ran = []
    monkeypatch.setattr(pc, "_run", lambda result, chart: (ran.append(1), None)[1])
    assert pc.look_findings({}, CHART, {"parts": [{"part": "gaps", "kind": "box"}]}) == [] and ran == []
    pc.look_findings({}, CHART, {"parts": [{"part": "gaps", "kind": "box"}]}, asked)
    assert ran == [1]
    note = pp.repair_note([], ["x"], asked)
    assert 'The member asked: "only keep gaps' in note and "decides over every point above" in note
    assert "The member asked" not in pp.repair_note([], ["x"])
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    first = {"ok": True, "turn": "js", "script": {"source": "x", "name": "G"}, "parts": [], "reply": "G."}
    notes = []
    dc.picture_review(first, asked, lambda note, prior: (notes.append(note), first)[1], trace={},
                      plan={"parts": []}, look=lambda built: ["kept filled gaps"])
    assert 'The member asked: "only keep gaps' in notes[0]


def test_what_the_pictured_indicator_is_is_said_first_when_the_member_asked():
    plan = {"parts": [], "what_it_is": "a trend cloud: a fill between a fast average and a slower baseline"}
    built = {"ok": True, "reply": "It draws the cloud.", "envelope": {"reply": "It draws the cloud."}}
    got = pp.with_identified(built, plan, "what is this indicator? build something like it")
    assert got["reply"].startswith("This looks like a trend cloud: a fill between") and got["envelope"]["reply"] == got["reply"]
    assert pp.with_identified(got, plan, "what is this?")["reply"] == got["reply"]           # said once
    assert pp.with_identified(built, plan, "recreate this") is built                         # not asked
    assert pp.with_identified(built, {"parts": []}, "what is this?") is built                 # nothing read
    assert pp.with_identified({"ok": False}, plan, "what is this?") == {"ok": False}
    assert "what_it_is" in pp.plan_tool()["input_schema"]["properties"]


def test_the_parts_read_keeps_what_the_indicator_is(conv, clean_env, model, vision_on):
    model([], plan={"parts": [{"part": "cloud", "kind": "fill"}], "not_held": [], "what_it_is": " a  trend cloud "})
    got = pp.read_parts(PICTURE, user_id="u1", cap_usd=5.0, calls=[], trace={})
    assert got["what_it_is"] == "a trend cloud"
    model([], plan={"parts": [{"part": "cloud", "kind": "fill"}], "not_held": []})
    assert "what_it_is" not in pp.read_parts(PICTURE, user_id="u1", cap_usd=5.0, calls=[], trace={})


def test_a_picture_repair_is_sent_as_a_repair_not_an_edit(monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    first = {"ok": True, "turn": "js", "script": {"source": "x", "name": "Cloud"}, "parts": [], "reply": "C."}
    priors = []
    dc.picture_review(first, "recreate", lambda note, prior: (priors.append(prior), first)[1], trace={},
                      plan={"parts": []}, look=lambda built: ["a finding"])
    assert priors[0]["repair"] is True and priors[0]["name"] == "Cloud"


def test_a_picture_repair_is_framed_as_the_first_build_not_an_edit():
    prior = {"lane": "js", "source": "indicator({})", "name": "W"}
    assert sc.EDIT_TASK in sc.edit_text(prior, "js") and sc.REPAIR_TASK not in sc.edit_text(prior, "js")
    fixed = sc.edit_text({**prior, "repair": True}, "js")
    assert sc.REPAIR_TASK in fixed and sc.EDIT_TASK not in fixed and "never what was added" in fixed


def test_a_table_part_left_for_later_is_added_in_the_one_repair_when_a_table_is_drawn(monkeypatch):
    block = {"part": "volume stats block", "kind": "table", "drawn": False}
    zones = {"part": "zones", "kind": "box", "drawn": False}
    tab = "bar.table('t', 'top_right', [['EPS', '1']]); bar.box('b', 1, 2, 3, 4, {})"
    got = pp.cheap_left_findings([block, zones], tab)
    assert len(got) == 1 and "volume stats block (a table)" in got[0]
    assert pp.cheap_left_findings([block], "bar.box('b', 1, 2, 3, 4, {})") == []       # no table drawn yet
    assert pp.cheap_left_findings([block], tab, {"parts": [{"part": "z", "kind": "box"}]}) == []   # picture: no table
    assert pp.cheap_left_findings([block], tab, {"parts": [{"part": "t", "kind": "table"}]})
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    first = {"ok": True, "turn": "js", "script": {"source": tab, "name": "E"}, "parts": [block], "reply": "E."}
    notes, trace = [], {}
    dc.picture_review(first, "recreate this", lambda note, prior: (notes.append(note), first)[1], trace=trace,
                      plan={"parts": []})
    assert "volume stats block" in notes[0] and trace["picture_repair"]["counted"] == 1


# ── (2026-12-11, picture-018) the picture names itself: a legend title naming a checked library indicator is the core ──

@pytest.mark.parametrize("title,entry", [
    ("WaveTrend Momentum (Expo)", "wavetrend_oscillator"),          # picture-018's own legend
    ("Wave Trend Oscillator [LazyBear]", "wavetrend_oscillator"),
    ("Squeeze Momentum", "squeeze_momentum"),
])
def test_THE_FINDING_a_legend_title_naming_a_library_indicator_is_read_as_it(title, entry):
    named = pp.named_of_title(title)
    assert named and named["id"] == entry and named["title"] == title


@pytest.mark.parametrize("title", ["", None, "Momentum peaks (Expo)", "My custom trend thing", "© Some Trading"])
def test_CONTROL_a_title_naming_nothing_in_the_library_changes_nothing(title):
    assert pp.named_of_title(title) is None
    assert pp.named_note({"parts": [{"part": "x", "kind": "line"}]}) == ""


def test_every_lane_is_handed_the_checked_definition_as_the_core(conv, clean_env, model, vision_on):
    plan = {"parts": [{"part": "momentum histogram", "kind": "histogram"}], "not_held": [],
            "title": "WaveTrend Momentum (Expo)"}
    model([], plan=plan)
    got = pp.read_parts(PICTURE, user_id="u1", cap_usd=5.0, calls=[], trace={})
    assert got["named"]["id"] == "wavetrend_oscillator"
    said = pp.plan_text(got)
    assert "WaveTrend Momentum (Expo)" in said and "0.015 * ema(abs(" in said and "Channel" in said
    assert "title" in pp.plan_tool()["input_schema"]["properties"]
    # the formula lane reads the same note off the plan
    assert pp.named_note(got) and pp.named_note(got) in said


def test_the_formula_lane_reads_the_named_note_off_the_plan_it_was_handed():
    """a wiring rail: the formula lane's picture turn appends the same note (from the picture or the turn's trace)"""
    import inspect
    from api.services import definition_conversation as dconv
    src = inspect.getsource(dconv._converse_turn)
    assert "named_note(picture.get(\"plan\") or trace.get(\"picture_plan_read\"))" in src
