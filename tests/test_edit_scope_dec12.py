"""(2026-12-12) AN EDIT CHANGES WHAT IT DECLARES, AND NOTHING ELSE (`edit_scope`): the two revisions are diffed part by
part on every lane. edit_followup-005: "make the squares bigger" also added a condition (217 marks became 4)."""
from __future__ import annotations

import pytest

from api.services import edit_scope as es
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, CHART, writes_js  # noqa: F401
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, op, out, view,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import ACCEPTS, lane, writes  # noqa: F401 -- `lane` is a fixture

PINE = '''//@version=5
indicator("Squeeze", overlay=false)
// the squeeze
len = input.int(20, "Length")
on = ta.stdev(close, len) < ta.atr(len)
off = not on
plot(ta.sma(close, len), "Mid", color=color.blue)
plotshape(off, "Squeeze off", style=shape.square, color=color.red, size=size.tiny)
if off
    label.new(bar_index, high, "off")
'''
JS = """indicator({
  name: 'Squeeze', pane: 'own',
  inputs: { len: { type: 'int', default: 20, label: 'Length' } },
  outputs: { mid: { type: 'line', label: 'Mid', color: '#00f' }, sq: { type: 'marker', label: 'Squeeze off', size: 1 } },
  compute(bar) {
    const m = bar.ta.sma('close', bar.input.len)
    const off = bar.close > m
    if (off) {
      bar.label(bar.index, bar.high, 'off')
    }
    return { mid: m, sq: off ? 0 : null }
  },
})"""
CASES = {
    "pine": (PINE, ("size.tiny", "size.large"), ("off = not on", "off = not on and on[1]"), "Squeeze off"),
    "js": (JS, ("size: 1", "size: 3"), ("const off = bar.close > m", "const off = bar.close > m && bar.open < m"), "sq"),
}
ASK = "make the squares bigger"


def _d(part, kind="look", asked="squares bigger"):
    return {"part": part, "kind": kind, "asked": asked}


def _found(before, after, lane_, declared, message=ASK):
    return {f["part"]: f["why"] for f in es.findings(es.script_changes(before, after, lane_), declared, message)}


@pytest.mark.parametrize("lane_", ["pine", "js"])
def test_THE_FINDING_a_condition_slipped_into_a_look_edit_is_found(lane_):
    src, look, logic, part = CASES[lane_]
    both = src.replace(*look).replace(*logic)
    assert both != src.replace(*look)
    found = _found(src, both, lane_, [_d(part)])
    # said of what the member sees: the squares compute something else, and so do the labels the condition feeds
    assert "what it computes differs" in found[part] and "is not in `changed`" in found["labels"] and len(found) == 2
    # owned openly as a change of logic, the one change behind both is declared once
    assert _found(src, both, lane_, [_d("Squeeze off", "logic")]) == {}
    # declared as a look, it still computes something else
    assert "what it computes differs" in _found(src, both, lane_, [_d(part), _d("off")])["labels"]


@pytest.mark.parametrize("lane_,old,new", [
    ("pine", "on = ta.stdev(close, len) < ta.atr(len)\noff = not on", "tight = ta.stdev(close, len) < ta.atr(len)\noff = not tight"),
    ("js", "const m = bar.ta.sma", "const unused = 1\n    const m = bar.ta.sma"),
])
def test_CONTROL_only_what_the_member_sees_is_ever_asked_for(lane_, old, new):
    src = CASES[lane_][0]
    assert old in src
    got = es.script_changes(src, src.replace(old, new), lane_)
    assert got == []                                    # a helper renamed, or one nothing reads: nothing to see
    feeds = src.replace("off = not on", "off = not on and on[1]").replace("const off = bar.close > m", "const off = bar.close > m + 1")
    assert {c["part"] for c in es.script_changes(src, feeds, lane_)} == {CASES[lane_][3], "labels"}


@pytest.mark.parametrize("lane_", ["pine", "js"])
def test_one_change_that_flows_into_several_outputs_is_declared_once(lane_):
    src, _look, logic, part = CASES[lane_]
    after, ask = src.replace(*logic), "only the first bar of each squeeze"
    said = [_d(part, "logic", "only the first bar")]
    assert {c["part"] for c in es.script_changes(src, after, lane_)} == {part, "labels"}
    assert _found(src, after, lane_, said, ask) == {}
    # CONTROL: a second change, through a helper the declared output does not read, is still found
    other = after.replace('"off")', '"OFF!" + str.tostring(high))').replace("bar.high, 'off')", "bar.high * 2, 'off')")
    assert other != after and list(_found(src, other, lane_, said, ask)) == ["labels"]


def test_a_stored_series_is_followed_by_its_name_in_quotes():
    src = JS.replace("bar.ta.sma('close', bar.input.len)", "bar.ta.sma('mid2', bar.input.len)").replace(
        "    const m = ", "    bar.set('mid2', (bar.high + bar.low) / 2)\n    const m = ")
    assert es.script_changes(src, src.replace("mid2", "half"), "js") == []                 # renamed everywhere
    changed = es.script_changes(src, src.replace("(bar.high + bar.low) / 2", "bar.high"), "js")
    assert {(c["part"], c["kind"]) for c in changed} == {("mid", "logic"), ("sq", "logic"), ("labels", "logic")}


@pytest.mark.parametrize("lane_", ["pine", "js"])
def test_CONTROL_the_declared_edit_alone_is_clean(lane_):
    src, look, logic, part = CASES[lane_]
    assert _found(src, src.replace(*look), lane_, [_d(part)]) == {}
    assert _found(src, src.replace(*logic), lane_, [_d("off", "logic", "only the first bar")],
                  "mark only the first bar") == {}


@pytest.mark.parametrize("lane_", ["pine", "js"])
def test_layout_and_comments_are_no_change(lane_):
    src = CASES[lane_][0]
    assert es.script_changes(src, src.replace("\n\n", "\n").replace(" = ", "  =  ") + "\n// a note\n", lane_) == []


@pytest.mark.parametrize("lane_,old,new,part,kind", [
    ("pine", '20, "Length"', '21, "Length"', "len", "logic"), ("js", "default: 20", "default: 21", "len", "logic"),
    ("pine", "color.blue", "color.green", "Mid", "look"), ("js", "#00f", "#0f0", "mid", "look"),
    ("pine", 'plot(ta.sma(close, len), "Mid", color=color.blue)\n', "", "Mid", "remove"),
    ("js", "mid: { type: 'line', label: 'Mid', color: '#00f' }, ", "", "mid", "logic"),
    ("pine", "label.new(bar_index, high,", "label.new(bar_index, low,", "labels", "logic"),
    ("js", "bar.label(bar.index, bar.high", "bar.label(bar.index, bar.low", "labels", "logic"),
])
def test_every_part_is_read_settings_outputs_styles_and_drawings(lane_, old, new, part, kind):
    src = CASES[lane_][0]
    assert old in src
    assert {(c["part"], c["kind"]) for c in es.script_changes(src, src.replace(old, new), lane_)} == {(part, kind)}


def test_a_new_helper_needs_no_name_and_a_new_output_does():
    more = PINE.replace("off = not on\n", "off = not on\nhelp = ta.ema(close, 5)\n") + 'plot(help, "Fast")\n'
    assert [(c["part"], c["kind"]) for c in es.script_changes(PINE, more, "pine")] == [("Fast", "add")]


def test_a_declaration_the_member_never_asked_for_is_found():
    after = PINE.replace("color.blue", "color.green")
    assert "not in the member's message" in _found(PINE, after, "pine", [_d("Mid", "look", "a green line")])["Mid"]


def test_a_change_a_check_required_may_say_so_only_after_a_check_sent_it_back():
    after, d = PINE.replace("color.blue", "color.green"), [_d("Mid", "look", es.CHECK_ASKED)]
    changes = es.script_changes(PINE, after, "pine")
    assert es.findings(changes, d, ASK, repaired=True) == [] and len(es.findings(changes, d, ASK)) == 1


#: canary A0 multi_part-027, cut to what matters: the label list is capped, the marker is a per-bar output
CAPPED = """indicator({
  name: 'Earnings gap', pane: 'price', inputs: { maxLab: { type: 'int', default: 40, label: 'Max labels' } },
  data: ['EV-FRD-D0'],
  outputs: { gap: { type: 'value', label: 'Gap' }, er: { type: 'marker', label: 'Earnings bar', color: '#f0b90b' } },
  compute(bar) {
    const isEr = bar.data('EV-FRD-D0') === 0
    if (isEr) {
      const st = bar.state
      st.ids = st.ids || []
      bar.label('er' + bar.index, bar.index, bar.high, 'Gap')
      st.ids.push('er' + bar.index)
      while (st.ids.length > bar.input.maxLab) bar.remove(st.ids.shift())
    }
    return { gap: isEr ? 1 : null, er: isEr }
  },
})"""
CAPPED_PINE = """//@version=5
indicator("Earnings", overlay=true, max_labels_count=500)
keep = input.int(40, "Labels kept")
isEr = close > open
var label[] ids = array.new_label()
if isEr
    array.push(ids, label.new(bar_index, high, "Gap"))
    if array.size(ids) > keep
        label.delete(array.shift(ids))
plotshape(isEr, "Earnings bar", style=shape.diamond)
"""


@pytest.mark.parametrize("lane_,src,old,new,mark", [("js", CAPPED, "default: 40", "default: 4", "er"),
                                                    ("pine", CAPPED_PINE, "40, ", "4, ", "Earnings bar")])
def test_THE_FINDING_a_last_N_edit_that_leaves_the_marks_is_found(lane_, src, old, new, mark):
    from api.services import script_conversation as sc
    after = src.replace(old, new)
    assert es.marks_past_the_cap(src, after, lane_) == [mark]
    declared = {"changed": [_d("maxLab" if lane_ == "js" else "keep", "logic", "the last 4")]}
    note = sc.rewrite_note(src, after, "js" if lane_ == "js" else "script", declared, "only show the last 4 earnings")
    assert f"`{mark}` still marks every one" in note
    # CONTROL: an edit to anything but the limit, and a build with no marks, say nothing
    assert es.marks_past_the_cap(src, src.replace("'Gap'", "'Jump'").replace('"Gap"', '"Jump"'), lane_) == []
    assert es.marks_past_the_cap(after, after, lane_) == []


def test_at_the_door_a_limit_the_marks_still_run_past_is_said_never_claimed_done(conv, clean_env, model, lane):
    after = CAPPED.replace("default: 40", "default: 4")
    said = [_answers(writes_js(after, reply="Only the last 4 earnings labels are kept."), [_d("maxLab", "logic", "the last 4")])
            for _ in range(4)]
    client = model(said)
    r = conv.converse("only show the last 4 earnings", user_id="u1", view=empty_view(0), chart=CHART, admin=True,
                      accepts=ACCEPTS_JS, script={"lane": "js", "source": CAPPED, "name": "Earnings gap"})
    assert r["ok"] is True and "`er` still marks every one" in str(client.calls[1]["messages"][-1]), r
    assert 'The limit does not reach "Earnings bar": every older one is still marked.' in r["reply"]


def test_CONTROL_a_limit_edit_with_the_marks_in_it_says_nothing():
    drop = ", er: { type: 'marker', label: 'Earnings bar', color: '#f0b90b' }"
    after = CAPPED.replace(drop, "").replace(", er: isEr }", " }").replace("default: 40", "default: 4")
    assert drop in CAPPED and es.marks_past_the_cap(CAPPED, after, "js") == []


def test_CONTROL_no_declaration_is_not_judged():
    assert es.findings(es.script_changes(PINE, PINE.replace("off = not on", "off = on"), "pine"), None, ASK) == []


# ── the formula lane ──
CLOSE = {"type": "series", "name": "close"}
SMA = call("sma", CLOSE, num(20))


def _view(levels=(1.5, 2.5)):
    v = view(2, [out("osc", SMA, label="Stretch")])
    v["definition"]["levels"] = list(levels)
    return v


def test_THE_FINDING_levels_moved_by_an_edit_that_declares_only_the_base():
    ops = [{"op": "set_output_tree", "output": "osc", "tree": call("ema", CLOSE, num(21))},
           {"op": "set_levels", "values": [2, 3]}]
    declared = [_d("Stretch", "logic", "switch the base to the 21 EMA")]
    got = es.findings(es.formula_changes(ops, _view()), declared, "switch the base to the 21 EMA")
    assert [f["part"] for f in got] == ["levels"]


def test_CONTROL_an_op_that_writes_what_is_there_and_a_new_indicator_change_nothing():
    same = [{"op": "set_levels", "values": [1.5, 2.5]}, {"op": "set_output_tree", "output": "osc", "tree": SMA}]
    assert es.formula_changes(same, _view()) == []
    assert es.formula_changes([{"op": "create", "name": "x", "outputs": []}, {"op": "set_levels", "values": [1]}], _view()) == []


# ── at the door, each lane ──
def _level_edit(values, reply="Moved it."):
    return {**env(2, [{"op": "set_levels", "values": values}], reply=reply), "changed": [_d("Stretch", "logic", "the 21 EMA")]}


EMA = {"op": "set_output_tree", "output": "osc", "tree": call("ema", CLOSE, num(21))}
MOVED = {"op": "set_levels", "values": [2, 3]}
BASE_ASK = "switch the base to the 21 EMA"
BASE_SAID = [_d("Stretch", "logic", "the 21 EMA")]


def test_THE_FINDING_an_undeclared_part_is_put_back_exactly_and_the_asked_change_stays():
    assert es.put_back([EMA, MOVED], _view(), BASE_SAID, BASE_ASK) == ([EMA], ["levels"])


@pytest.mark.parametrize("ops,declared", [
    ([EMA, MOVED], BASE_SAID + [_d("levels", "logic", "the 21 EMA")]),      # declared: nothing to put back
    ([MOVED], BASE_SAID),                                                   # nothing asked for would be left
    ([EMA, MOVED], None),                                                   # not judged
    ([EMA, {"op": "add_output", "key": "x", "tree": num(1)}], BASE_SAID),   # another op may read what it adds
])
def test_CONTROL_what_is_never_put_back(ops, declared):
    assert es.put_back(ops, _view(), declared, BASE_ASK) == (ops, [])


def test_at_the_door_the_last_attempts_undeclared_change_is_put_back_and_said(conv, clean_env, model):
    edit = {**env(2, [EMA, MOVED], reply="The base is the 21 EMA now."), "changed": BASE_SAID}
    client = model([emits(edit) for _ in range(3)])
    r = conv.converse(BASE_ASK, user_id="u1", view=_view())
    assert r["ok"] is True and len(client.calls) >= 2, r                    # the repair is asked for first
    assert [o["op"] for o in r["envelope"]["ops"]] == ["set_output_tree"]
    assert "I left the levels as they were." in r["reply"]
    assert "also altered" not in r["reply"]


def test_at_the_door_a_formula_edit_past_its_declaration_goes_back_once_then_says_so(conv, clean_env, model):
    client = model([emits(_level_edit([2, 3])) for _ in range(3)])
    r = conv.converse("switch the base to the 21 EMA", user_id="u1", view=_view())
    assert r["ok"] is True and "`levels` differs from the version before" in str(client.calls[1]["messages"][-1])
    assert "This change also altered the rule behind the levels" in r["reply"]
    assert "changed" not in r["envelope"]


@pytest.mark.parametrize("declares,scope", [(False, "undeclared"), (True, ["levels"])])
def test_the_formula_turns_trace_says_when_an_edit_was_not_judged(conv, clean_env, model, monkeypatch, declares, scope):
    edit = _level_edit([2, 3])
    if not declares:
        del edit["changed"]
    model([emits(edit) for _ in range(3)])
    seen = []
    monkeypatch.setattr(conv.reply_voice_truth, "truthful",
                        lambda result, *a, **k: seen.append(dict(k["trace"])) or result)
    assert conv.converse("switch the base to the 21 EMA", user_id="u1", view=_view())["ok"] is True
    assert seen[0]["scope"] == scope


def _answers(message, changed):
    for b in message.content:
        if getattr(b, "type", None) == "tool_use":
            b.input["changed"] = changed
    return message


@pytest.mark.parametrize("lane_", ["pine", "js"])
def test_at_the_door_a_script_edit_past_its_declaration_goes_back_once_then_says_so(conv, clean_env, model, lane, lane_):
    src, look, logic, part = CASES[lane_]
    both = src.replace(*look).replace(*logic)
    made = (lambda s: writes(s, name="Squeeze", reply="The squares are bigger.")) if lane_ == "pine" else (
        lambda s: writes_js(s, reply="The squares are bigger."))
    accepts = ACCEPTS if lane_ == "pine" else ACCEPTS_JS
    script = {"lane": lane_, "source": src, "name": "Squeeze"}
    client = model([_answers(made(both), [_d(part)]), _answers(made(src.replace(*look)), [_d(part)])])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=CHART, admin=True, accepts=accepts, script=script)
    assert r["ok"] is True and len(client.calls) == 2, r
    assert "`labels` differs from the version before" in str(client.calls[1]["messages"][-1])
    assert "also altered" not in r["reply"]
    client = model([_answers(made(both), [_d(part)]) for _ in range(4)])
    r = conv.converse(ASK, user_id="u2", view=empty_view(0), chart=CHART, admin=True, accepts=accepts, script=script)
    assert r["ok"] is True and "the rule behind the labels" in r["reply"], r


@pytest.mark.parametrize("declared,judged,fired", [([_d("sq")], 1, 2), ([], 1, 2), (None, 0, 0)])
def test_each_judgement_is_logged_in_codes_and_an_unjudged_edit_is_counted(caplog, declared, judged, fired):
    both = JS.replace(*CASES["js"][1]).replace(*CASES["js"][2])
    changes = es.script_changes(JS, both, "js")
    with caplog.at_level("INFO", logger="api.services.edit_scope"):
        es.log_judgement("js", "first", changes, declared, es.findings(changes, declared, ASK))
    line = caplog.records[-1].getMessage()
    assert line.startswith("[converse:scope] lane=js at=first changes=2 ") and f"judged={judged} " in line
    assert sum(int(line.split(f"{k}=")[1].split()[0]) for k in ("undeclared", "look_logic", "quote")) == fired
    assert "sq" not in line and "Squeeze" not in line and "labels" not in line           # never a member's words


def test_every_lane_asks_for_the_declaration(conv):
    from api.services import script_conversation as sc, script_js_conversation as sjs
    for tool in (conv.anthropic_tool(), sc.TOOL, sjs.TOOL):
        assert "changed" in tool["input_schema"]["properties"] and "changed" in tool["input_schema"]["required"]


def test_a_program_whose_variables_all_read_each_other_is_diffed_at_once():
    """written out one by one, 60 running values that read each other never finished"""
    import time
    n = 60
    lines = "\n".join(f"    const v{i} = bar.close + " + " + ".join(f"v{(i + k) % n}" for k in range(1, 8)) for i in range(n))
    src = JS.replace("    const m = ", lines + "\n    const m = v0 + ")
    started = time.perf_counter()
    assert es.script_changes(src, src.replace("const v30 = bar.close", "const v30 = bar.open"), "js") != []
    assert time.perf_counter() - started < 2.0
