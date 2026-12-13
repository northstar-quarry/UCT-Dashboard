"""⭐⭐ (2026-12-11, fix lane G, 600 set A "missing part") EVERY PART THE MEMBER ASKED FOR IS BUILT.

multi_part-005 ("... and a label on the last bar saying whether the stack is bullish, bearish or mixed") shipped with
"Not included: the last-bar text label"; strategy-012 left "entry, stop and target levels drawn on the price chart";
house_gallery-004 left its depth labels. Each was buildable: the lane simply left it out, and nothing sent it back.

Every script build now lists the ASKED parts with their kind and whether it draws them (`picture_parts.PARTS_FIELD`,
once a picture's ledger only). `parts_review` sends ONE repair while a call fits for a part the build says it draws but
whose kind the source never draws, or one it leaves undrawn with no limit (or a limit the capability registry proves
false). A true limit is named, never repaired. A repair is kept only when it leaves fewer asked parts unbuilt; what is
still unbuilt is named in the reply. Every model call is scripted."""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import picture_parts as pp
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import emits  # noqa: F401 -- fixtures by name
from tests.test_p2_truth_server import _B, conv, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_picture_script_lanes import DECLINE, ask, model  # noqa: F401
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name

RIBBON = ("indicator({ name: 'Ribbon', outputs: { f: { type: 'line', label: 'Fast EMA' } }, compute(bar) { "
          "return { f: bar.ta.ema('close', 8) } } })")
WITH_LABEL = RIBBON.replace("return {", "if (bar.isLast) bar.label('s', bar.index, bar.close, 'Bullish'); return {")
LABEL = {"part": "last-bar stack label", "kind": "label", "drawn": True}
LABEL_LEFT = {"part": "last-bar stack label", "kind": "label", "drawn": False}
EMA = {"part": "fast EMA", "kind": "line", "drawn": True}


def js_writes(source, parts, reply="A ribbon of EMAs."):
    answer = {"disposition": "script", "name": "Ribbon", "source": source, "reply": reply, "parts": parts}
    return _B(content=[_B(type="tool_use", id="tu_js", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


# ── the ledger and its judgement (pure) ──

def test_THE_LEDGER_is_every_builds_and_keeps_its_why():
    assert sc.TOOL["input_schema"]["properties"]["parts"] is pp.PARTS_FIELD
    assert sjs.TOOL["input_schema"]["properties"]["parts"] is pp.PARTS_FIELD
    assert "ASKED" in pp.PARTS_FIELD["description"] and "Omit the field on any other turn" not in pp.PARTS_FIELD["description"]
    got = pp.parts_of({"parts": [{**LABEL_LEFT, "why": "  UCT holds no   tick data "}]})
    assert got == [{**LABEL_LEFT, "why": "UCT holds no tick data"}]


def test_AN_ASKED_PART_LEFT_OUT_with_no_limit_or_a_false_one_is_unbuilt():
    assert pp.unbuilt_asked([EMA, LABEL_LEFT], RIBBON, "js") == [LABEL_LEFT]                       # no why at all
    kept_short = {**LABEL_LEFT, "why": "kept the script short"}
    assert pp.unbuilt_asked([kept_short], RIBBON, "pine") == [kept_short]                          # names no limit
    false = {**LABEL_LEFT, "why": "labels are not supported on UCT's charts"}
    assert pp.unbuilt_asked([false], RIBBON, "pine") == [false]                                    # registry: false
    assert pp.unbuilt_asked([LABEL], RIBBON, "js") == [LABEL]                                      # said drawn, never
    # (live rig style_heavy-007) a plotted kind said drawn is not judged: a legend value is not a missing line
    assert pp.unbuilt_asked([{"part": "trend score", "kind": "line", "drawn": True}], WITH_LABEL.replace(
        "type: 'line'", "type: 'value'"), "js") == []


def test_CONTROLS_a_drawn_part_a_true_limit_and_one_the_registry_cannot_judge():
    assert pp.unbuilt_asked([EMA, LABEL], WITH_LABEL, "js") == []
    ticks = {"part": "tick count", "kind": "line", "drawn": False, "why": "UCT holds no quotes or tick data"}
    lower = {"part": "1h row", "kind": "table", "drawn": False,
             "why": "a daily chart cannot read a timeframe below its own"}
    assert pp.unbuilt_asked([ticks, lower], RIBBON, "js") == []
    assert pp.unbuilt_asked(None, RIBBON, "js") == [] and pp.unbuilt_asked([EMA], None, "js") == []


def test_THE_REPAIR_names_each_part_and_asks_it_built_now():
    note = pp.unbuilt_note([LABEL_LEFT])
    assert "`last-bar stack label` (label) is not drawn" in note and "Build it now" in note


# ── the door (scripted model calls) ──

def test_THE_DOOR_sends_an_asked_part_left_out_back_once_and_keeps_the_build_that_draws_it(conv, clean_env, model,
                                                                                            lane):
    client = model([emits(DECLINE), js_writes(RIBBON, [EMA, LABEL_LEFT]),
                    js_writes(WITH_LABEL, [EMA, LABEL], "A ribbon of EMAs with the stack label on the last bar.")])
    r = ask(conv)
    assert len(client.calls) == 3, r.get("gate")
    assert "`last-bar stack label` (label) is not drawn" in str(client.calls[2]["messages"])
    assert r["script"]["source"] == WITH_LABEL and "Not included" not in r["reply"]


def test_A_REPAIR_that_still_leaves_it_out_is_not_kept_and_the_part_is_named(conv, clean_env, model, lane):
    worse = RIBBON.replace("8)", "9)")                      # (mutant EP-3) rewritten, still without the label
    client = model([emits(DECLINE), js_writes(RIBBON, [EMA, LABEL_LEFT]), js_writes(worse, [EMA, LABEL_LEFT])])
    r = ask(conv)
    assert len(client.calls) == 3
    assert r["script"]["source"] == RIBBON and "Not included: last-bar stack label" in r["reply"]


def test_A_TRUE_LIMIT_costs_no_repair_and_a_complete_build_none(conv, clean_env, model, lane):
    ticks = {"part": "tick count", "kind": "line", "drawn": False, "why": "UCT holds no quotes or tick data"}
    client = model([emits(DECLINE), js_writes(RIBBON, [EMA, ticks])])
    ask(conv)
    assert len(client.calls) == 2
    client = model([emits(DECLINE), js_writes(WITH_LABEL, [EMA, LABEL])])
    r = ask(conv)
    assert len(client.calls) == 2 and r["script"]["source"] == WITH_LABEL


def test_WITH_NO_ROOM_the_part_is_named_not_repaired(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda: False)
    r = dc.parts_review({"ok": True, "turn": "js", "reply": "A ribbon.", "parts": [EMA, LABEL_LEFT],
                         "script": {"source": RIBBON}}, lambda *a: (_ for _ in ()).throw(AssertionError("no call")),
                        trace={})
    assert "Not included: last-bar stack label" in r["reply"]
    # one "Not included" line: the parts join the lane's own
    r = dc.parts_review({"ok": True, "turn": "js", "reply": "A ribbon. Not included: a fill. Want more?",
                         "parts": [EMA, LABEL_LEFT], "script": {"source": RIBBON}}, None, trace={})
    assert r["reply"] == "A ribbon. Not included: a fill; last-bar stack label. Want more?"


# ── the Pine lane, the same ledger ──

PINE_ONLY = ["note.by", "offer", "script"]
PINE = "//@version=5\nindicator(\"ATR\", overlay=true)\nplot(ta.atr(14), \"ATR\")\n"
PINE_LABEL = PINE + "if barstate.islast\n    label.new(bar_index, high, \"ATR\")\n"


def pine_writes(pine, parts, reply="The ATR, plotted as a line."):
    answer = {"disposition": "script", "reply": reply, "name": "ATR", "pine": pine, "parts": parts}
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def test_THE_PINE_LANE_sends_an_asked_part_left_out_back_once(conv, clean_env, model, lane):
    atr = {"part": "ATR line", "kind": "line", "drawn": True}
    left = {"part": "last-bar ATR label", "kind": "label", "drawn": False}
    client = model([pine_writes(PINE, [atr, left]),
                    pine_writes(PINE_LABEL, [atr, {**left, "drawn": True}], "The ATR with its label on the last bar.")])
    r = ask(conv, "Show a label in the corner with the ATR", accepts=PINE_ONLY)
    assert [c["tools"][0]["name"] for c in client.calls] == [sc.TOOL_NAME, sc.TOOL_NAME], r.get("gate")
    assert "`last-bar ATR label` (label) is not drawn" in str(client.calls[1]["messages"])
    assert r["script"]["pine"] == PINE_LABEL
