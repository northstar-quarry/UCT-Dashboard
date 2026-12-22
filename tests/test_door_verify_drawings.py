"""⭐⭐ (2026-12-09) THE DOOR'S SELF-CHECK SEES A PINE SCRIPT'S DRAWINGS (`door_self_verify.check_drawings`).

Frontier run 2026-12-09 (event_memory-018, multi_part-005): the door answered "a label sits at the right-hand end of the
line" / "writes a label at each state change" over scripts the chart drew NO label for. The engine had said so ("1 of 1
drawing elements in this script aren't supported yet"); the self-check did not read it. Now the bundle sends a Pine
script's drawing facts (`builder/doorVerify/doorVerifyDrawings.js`), and:

* a drawing-loss note, or a drawing program that leaves nothing on the bars, is a finding (with CONTROLS: a label the
  chart draws, and a script with no drawings, are not);
* the finding gets the ONE repair turn, told the forms the chart carries;
* a finding that stands is said in one line, so the reply never describes a drawing the member will not see.

The engine's answer is stubbed (as `test_door_verify_lanes.py` does); the real bundle runs these scripts in
`tests/test_door_verify_bundle.py`."""
from __future__ import annotations

import math
from types import SimpleNamespace

import pytest

from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve

N = 120
CHART = {"sym": "AAPL", "tf": "D"}
LOST_NOTE = ("1 of 1 drawing elements in this script aren't supported yet, so what it draws is incomplete. (The 1 are "
             "every drawing step this chart tried to carry: each line, label, box or table created, changed or written "
             "to, each change to a list of them, each loop, and each call to a drawing function of the script's own "
             "that could not be followed.)")
CAUSE = {"line": 13, "op": "create", "guard": "pine:text-value",
         "why": "this script uses a text feature our chart does not render yet."}
LOST = {"lost": LOST_NOTE, "causes": [CAUSE], "ops": 0, "live": None}
DRAWN = {"lost": None, "causes": [], "ops": 1, "live": {"label": 4, "line": 0, "box": 0, "table": 0, "other": 0}}
NONE_DRAWN = {"lost": None, "causes": [], "ops": 1, "live": {"label": 0, "line": 0, "box": 0, "table": 0, "other": 0}}
NO_DRAWINGS = {"lost": None, "causes": [], "ops": 0, "live": None}

# (2026-12-21) the 8 the ask names is a setting: as a bare number it is also `hardcoded-asked`
LABEL_PINE = ('//@version=5\nindicator("Stack", overlay=true)\nn = input.int(8, "EMA length")\ne = ta.ema(close, n)\nplot(e, "EMA")\n'
              'st = e > e[1] ? "Bull" : "Bear"\nif st != st[1]\n    label.new(bar_index, high, st)\n')
SHAPE_PINE = ('//@version=5\nindicator("Stack", overlay=true)\nn = input.int(8, "EMA length")\ne = ta.ema(close, n)\nplot(e, "EMA")\n'
              's = e > e[1] ? 1 : -1\nplotshape(s != s[1] and s == 1, "Bull", text="Bull")\n')


def _bars(n=N):
    import datetime as dt
    d0 = dt.date(2025, 6, 2)
    out = []
    for i in range(n):
        c = 100 + 10 * math.sin(i / 9.0) + i * 0.05
        d = d0 + dt.timedelta(days=i)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1e6})
    return out


BARS = _bars()
MOVING = [100 + 10 * math.sin(i / 9.0) for i in range(N)]


def _ok(drawings):
    out = {"ok": True, "prefix": None, "ms": 5, "meta": {"pane": "price", "outputs": {"e": {"type": "line",
                                                                                             "label": "EMA"}}},
           "columns": {"e": MOVING}}
    return {**out, "drawings": drawings} if drawings is not None else out


@pytest.fixture
def engine(monkeypatch):
    seen = {"requests": [], "answer": None}
    monkeypatch.setattr(dve, "available", lambda: True)

    def run(request, **_k):
        seen["requests"].append(request)
        a = seen["answer"]
        return a(request) if callable(a) else a
    monkeypatch.setattr(dve, "run", run)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    dsv._FORMULA_RUNS.clear()
    return seen


# ------------------------------------------------------------------------------------------------- the check itself

def test_the_families_are_read_from_the_script_and_a_comment_is_not():
    src = 'label.new(1)\n// box.new(1)\nline.new (1, 2)\nlabel.new(2)\nx = label.style_label_left\n'
    assert dsv.drawing_families(src) == ["label", "line"]
    assert dsv.drawing_families(SHAPE_PINE) == [] and dsv.drawing_families(None) == []


def test_a_lost_drawing_is_a_finding_naming_the_family_the_engines_words_and_the_line():
    f = dsv.check_drawings(LOST, ["label"])
    assert [x.code for x in f] == ["drawings-lost"]
    assert f[0].sentence == ("the chart draws none of this script's labels (1 of 1 drawing elements in this script "
                             "aren't supported yet, so what it draws is incomplete; line 13: this script uses a text "
                             "feature our chart does not render yet.)")


def test_a_partial_loss_says_not_all():
    partial = {**LOST, "lost": LOST_NOTE.replace("1 of 1", "2 of 5"), "causes": []}
    f = dsv.check_drawings(partial, ["label", "box"])
    assert f[0].sentence.startswith("the chart does not draw all of this script's labels and boxes (2 of 5 ")


def test_a_drawing_program_that_leaves_nothing_on_the_bars_is_a_finding():
    assert [x.code for x in dsv.check_drawings(NONE_DRAWN, ["label"])] == ["drawings-none"]


def test_CONTROL_a_label_the_chart_draws_is_not_flagged():
    assert dsv.check_drawings(DRAWN, ["label"]) == []


def test_CONTROL_a_script_with_no_drawings_is_not_flagged():
    assert dsv.check_drawings(NO_DRAWINGS, []) == []
    assert dsv.check_drawings(None, ["label"]) == []                        # no facts (runtime lane, an old bundle)


# ------------------------------------------------------------------------------------------- through verify_pine

def test_verify_pine_reads_the_bundles_drawing_facts_and_its_mutant_does_not(engine, monkeypatch):
    engine["answer"] = _ok(LOST)
    v = dsv.verify_pine(LABEL_PINE, "a label at each state change", CHART)
    assert v.ran and [f.code for f in v.findings] == ["drawings-lost"]
    monkeypatch.setattr(dsv, "check_drawings", lambda *a, **k: [])           # the mutant: the check finds nothing
    v = dsv.verify_pine(LABEL_PINE, "a label at each state change", CHART)
    assert v.ran and v.findings == []


def test_CONTROLS_through_verify_pine(engine):
    engine["answer"] = _ok(DRAWN)
    assert dsv.verify_pine(LABEL_PINE, "a label", CHART).findings == []
    engine["answer"] = _ok(NO_DRAWINGS)
    assert dsv.verify_pine(SHAPE_PINE, "a label", CHART).findings == []
    engine["answer"] = _ok(None)                                               # an answer with no drawing facts
    assert dsv.verify_pine(LABEL_PINE, "a label", CHART).findings == []


def test_the_formula_lane_never_reads_drawings(engine):
    engine["answer"] = _ok(LOST)
    v = dsv.verify_formula({"disposition": "change", "ops": [{"op": "add_output", "key": "x"}]}, "a line", CHART,
                           {"empty": True})
    assert v.ran and v.findings == []


def test_the_honest_line_says_the_drawing_finding_beside_any_other():
    facts = {"bars": 120, "sym": "AAPL", "tf": "D"}
    drawn = dsv.check_drawings(LOST, ["label"])
    only = dsv.off_line(facts, drawn)
    assert only.startswith("UCT's check on 120 AAPL daily bars: the chart draws none of this script's labels")
    assert only.endswith("so any such drawing described here is not shown on the chart.")
    both = dsv.off_line(facts, [dsv.Finding("never-fires", "b", "`Buy` never fired")] + drawn)
    assert both.startswith("UCT's check on 120 AAPL daily bars: `Buy` never fired. UCT's check: the chart draws none")
    # the formula and JS lanes' line is unchanged
    assert dsv.off_line(facts, [dsv.Finding("never-fires", "b", "`Buy` never fired")]) == \
        "UCT's check on 120 AAPL daily bars: `Buy` never fired."


def test_the_repair_note_names_the_forms_the_chart_carries_only_for_drawings():
    facts = {"bars": 120, "sym": "AAPL", "tf": "D"}
    note = dsv.repair_note(facts, dsv.check_drawings(LOST, ["label"]), lane="script")
    assert note.startswith("[script:verify] ") and dsv.DRAWINGS_REPAIR_HINT in note and "line 13" in note
    assert dsv.DRAWINGS_REPAIR_HINT not in dsv.repair_note(facts, [dsv.Finding("never-fires", "b", "x")])


# ------------------------------------------------------------------------------------------------- the Pine turn

def _msg(answer):
    from api.services import script_conversation as sc
    block = SimpleNamespace(type="tool_use", name=sc.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=10, output_tokens=20,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


@pytest.fixture
def pine_model(monkeypatch, engine):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_conversation as sc
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        return _msg(seen["answers"].pop(0)), 10, 20
    monkeypatch.setattr(sc, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    engine["answer"] = lambda req: _ok(LOST if req["source"] == LABEL_PINE else NO_DRAWINGS)
    return seen


def _turn():
    from api.services import script_conversation as sc
    return sc.script_turn("an 8 EMA with a label each time the trend flips", user_id="u1", chart=CHART, cap_usd=3.0,
                          calls=[], revision=0, contract="uct.authoring.patch/1")


LABEL_REPLY = "Writes a label at each state change; the newest one is the current state."


def test_THE_PINE_TURN_a_lost_label_gets_the_one_repair_naming_the_supported_forms(pine_model):
    pine_model["answers"] += [{"disposition": "script", "name": "S", "pine": LABEL_PINE, "reply": LABEL_REPLY},
                              {"disposition": "script", "name": "S", "pine": SHAPE_PINE,
                               "reply": "Marks each flip with a shape and its text."}]
    r = _turn()
    assert r["ok"] and len(pine_model["messages"]) == 2, r
    note = pine_model["messages"][1][-1]["content"][0]["content"]
    assert note.startswith("[script:verify]") and "draws none of this script's labels" in note
    assert "plotshape() or plotchar() with text=" in note and "line 13" in note
    assert r["script"]["pine"] == SHAPE_PINE and r["verified"]["ok"] and "not shown on the chart" not in r["reply"]


def test_THE_PINE_TURN_without_room_the_reply_says_the_label_is_not_drawn(pine_model, monkeypatch):
    from api.services import definition_conversation as dconv
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: False)
    pine_model["answers"].append({"disposition": "script", "name": "S", "pine": LABEL_PINE, "reply": LABEL_REPLY})
    r = _turn()
    assert r["ok"] and len(pine_model["messages"]) == 1
    assert "the chart draws none of this script's labels" in r["reply"]
    assert "so any such drawing described here is not shown on the chart." in r["reply"]
    assert r["verified"]["findings"] == ["drawings-lost"] and not r["verified"]["ok"]


def test_THE_PINE_TURN_a_repair_that_still_loses_it_ships_with_the_honest_line(pine_model):
    pine_model["answers"] += [{"disposition": "script", "name": "S", "pine": LABEL_PINE, "reply": LABEL_REPLY},
                              {"disposition": "script", "name": "S", "pine": LABEL_PINE + "// again\n",
                               "reply": LABEL_REPLY}]
    pine_model_answer = lambda req: _ok(LOST)                                  # noqa: E731 -- the repair loses it too
    from api.services import door_verify_engine as engine_mod
    engine_mod.run = lambda request, **k: pine_model_answer(request)           # (restored by monkeypatch teardown)
    r = _turn()
    assert r["ok"] and len(pine_model["messages"]) == 2
    assert "not shown on the chart" in r["reply"] and r["verified"]["findings"] == ["drawings-lost"]
