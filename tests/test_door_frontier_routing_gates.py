"""THE DOOR'S OWN ROUTING AND GATES, AS THE FRONTIER SET FOUND THEM (2026-12-03).

Each class below is a door-side failure on a request the door could build, found by the frontier evaluation set. The
item ids are examples of the class; nothing here special-cases a test item.

  A. A study the formula language cannot write out (a Parabolic SAR flip read now and a bar ago, a Fisher cross under
     its trigger) was refused `resolve:expansion` and the member was told "a length it cannot use". The refusal now
     says what happened, and the turn is handed to the script lanes as other formula-lane dead ends are.
  B. Gates refusing the door's own reasonable output: a checked library formula read on another timeframe (`tf(M, ...)`)
     is still that checked formula; a whole indicator under `set_calculation_timeframe M` may say "monthly"; a line's
     label that only follows the type the member asked for (HMA -> ALMA) is not an unrequested rename; and the door's
     own note is held to the schema's length.
  C. A follow-up on a saved library indicator was too large to send: the view the assistant reads is made smaller, in
     the browser's own order, before the turn is refused for size.
  D. The other placement is a second indicator, and the door writes it (on the script lane, as one of its own) instead
     of telling the member to ask again.

Every finding has a control that must stay as it was. No paid calls: the model is the scripted stub of
``test_p2_truth_server`` and the script lanes are stubbed.
"""
from __future__ import annotations

import copy

import pytest

from api.services import call_expansions as ce
from api.services import definition_conversation as dconv
from api.services import door_shape_gates as shapes
from api.services import named_indicators
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import conv, emits, empty_view, env, model, out, view  # noqa: F401 -- fixtures


def num(v):
    return {"type": "num", "value": v}


def S(name):
    return {"type": "series", "name": name}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def back(n, node):
    return {"type": "offset", "value": n, "args": [node]}


CHART = {"sym": "AAPL", "tf": "D"}
SAR_DIR = call("sarDirection", num(0.02), num(0.2))
#: "mark each flip" of a Parabolic SAR: the direction is up now and was not up a bar ago
SAR_FLIP = op("&&", op("==", SAR_DIR, num(1)), op("!", op("==", back(1, SAR_DIR), num(1))))
FISHER = call("fisher", num(10))
#: "fisher crosses below its trigger while above 1.5"
FISHER_CROSS = op("&&", op("<", FISHER, back(1, FISHER)), op(">", FISHER, num(1.5)))


# ═══ A. a formula too large once written out ═════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("tree, said", [(SAR_FLIP, "sarDirection(step, maxStep) 2 times"),
                                        (FISHER_CROSS, "fisher(length) 3 times")])
def test_A_THE_FINDING_a_formula_too_large_once_written_out_says_so_and_names_its_functions(tree, said):
    with pytest.raises(dconv._Refused) as exc:
        dconv._check_tree("ops[0].outputs[1].tree", tree)
    assert exc.value.gate == "resolve:expansion"
    reason = exc.value.reason
    assert "length it cannot use" not in reason and "whole number" not in reason
    assert said in reason and f"more than {ce.MAX_EXPANDED_NODES} terms" in reason
    # (never the browser's list of functions this formula does not hold)
    assert "linreg" not in reason and "Keltner" not in reason
    # and the model's repair turn still reads the located diagnostic
    assert "ops[0].outputs[1].tree" in exc.value.detail


def test_A_CONTROL_a_length_problem_is_still_said_as_one():
    with pytest.raises(dconv._Refused) as exc:
        dconv._check_tree("probe", call("linreg", S("close"), S("close")))
    assert exc.value.gate == "resolve:expansion"
    assert "linreg needs a whole-number length" in exc.value.reason


def test_A_CONTROL_one_sar_direction_is_within_the_cap():
    dconv._check_tree("probe", op("==", SAR_DIR, num(1)))


def test_A_the_size_words_name_each_function_by_its_signature():
    words = ce.size_refusal_words(SAR_FLIP)
    assert words.startswith("this formula uses sarDirection(step, maxStep) 2 times")
    assert "more than one chart formula may hold" in ce.size_refusal_words(S("close"))   # (no function: still said)


def _route(monkeypatch, order, formula_result, js_result, view_=None, words="kama minus 2 atr trailing stop that only ratchets up"):
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: True)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append(("pine", a[0] if a else None))
                        or {"ok": False, "gate": "script:x"})
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: order.append(("js", a[0] if a else None)) or dict(js_result))

    def formula():
        order.append(("formula", None))
        return dict(formula_result)
    return dconv._with_script_lane(formula, words, user_id="u1", view=view_ or empty_view(0), authoring=None,
                                   snippets=None, chart=CHART, cap_usd=1.0, calls=[], trace={}, admin=True,
                                   accepts=["script", "js"], script_refusal=None, cancelled=None)


def test_A_THE_FINDING_an_expansion_refusal_is_handed_to_the_script_lanes(monkeypatch):
    order = []
    refused = {"ok": False, "gate": "resolve:expansion", "reason": "too large"}
    built = {"ok": True, "turn": "js", "disposition": "change", "reply": "A Parabolic SAR with its flips."}
    assert _route(monkeypatch, order, refused, built) == built
    assert [o[0] for o in order] == ["formula", "js"]
    assert dconv.EXPANSION_GATE == "resolve:expansion" and dconv.EXPANSION_GATE in dconv.SCRIPT_LANE_GATES


def test_A_CONTROL_a_checked_formula_refusal_is_not_handed_on(monkeypatch):
    order = []
    refused = {"ok": False, "gate": "named:formula", "reason": "not the checked formula"}
    assert _route(monkeypatch, order, refused, {"ok": True}) == refused
    assert [o[0] for o in order] == ["formula"]


# ═══ B1. a checked formula read on another timeframe ═════════════════════════════════════════════════════════════════

COPPOCK = named_indicators.entry("coppock_curve")
COPPOCK_TREE = copy.deepcopy(COPPOCK["outputs"][0]["tree"])
EMPTY = empty_view(0)


def _create(tree, *extra_ops, assumptions=()):
    return env(0, [{"op": "create", "name": "Coppock Curve", "placement": "pane", "primary": "coppock",
                    "outputs": [{"key": "coppock", "label": "Coppock Curve", "tree": tree}]}, *extra_ops],
               disposition="change", reply="Built.", assumptions=list(assumptions))


def _named_problem(envelope):
    try:
        dconv.check_named(envelope, EMPTY, [COPPOCK])
    except dconv._Refused as exc:
        return exc.detail
    return None


def test_B1_THE_FINDING_a_checked_formula_on_the_monthly_timeframe_is_the_checked_formula():
    monthly = {"type": "tf", "value": "M", "args": [copy.deepcopy(COPPOCK_TREE)]}
    assert _named_problem(_create(monthly)) is None
    # and the door says it was built to the checked formula
    (note,) = dconv.named_notes(_create(monthly), EMPTY, [COPPOCK])
    assert note["text"].startswith("Built to UCT's checked formula for Coppock Curve")


def test_B1_CONTROL_the_checked_formula_inside_something_else_is_still_refused():
    assert "holds it inside" in (_named_problem(_create(call("ema", copy.deepcopy(COPPOCK_TREE), num(3)))) or "")
    # (one argument around it is not a timeframe read either: the negative of the line is not the line)
    assert "holds it inside" in (_named_problem(_create(op("u-", copy.deepcopy(COPPOCK_TREE)))) or "")


def test_B1_CONTROL_a_timeframe_read_inside_the_formula_is_another_formula():
    inner = copy.deepcopy(COPPOCK_TREE)
    inner["args"][0]["args"][0]["args"][0] = {"type": "tf", "value": "M", "args": [S("close")]}
    assert _named_problem(_create(inner)) is not None


MONTHLY_SAID = {"text": "The whole indicator is calculated on monthly bars and drawn on this weekly chart."}


def _claim_problem(envelope, chart, view_=None):
    try:
        dconv.check_timeframe_claims(envelope, chart, view_)
    except dconv._Refused as exc:
        return exc.gate
    return None


def test_B1_THE_FINDING_a_whole_indicator_on_monthly_bars_may_say_monthly():
    calc = {"op": "set_calculation_timeframe", "timeframe": "M"}
    assert _claim_problem(_create(COPPOCK_TREE, calc, assumptions=[MONTHLY_SAID]), {"sym": "XLE", "tf": "W"}) is None
    # an indicator already calculated on monthly bars (the view says so) may say it too
    on_monthly = {**EMPTY, "requests": {**EMPTY["requests"], "calculationTimeframe": "M"}}
    assert _claim_problem(_create(COPPOCK_TREE, assumptions=[MONTHLY_SAID]), {"sym": "XLE", "tf": "W"}, on_monthly) is None


def test_B1_CONTROL_monthly_said_of_a_formula_on_the_charts_bars_is_still_refused():
    weekly = {"sym": "XLE", "tf": "W"}
    assert _claim_problem(_create(COPPOCK_TREE, assumptions=[MONTHLY_SAID]), weekly) == "envelope:timeframe-claim"
    back_to_chart = {"op": "set_calculation_timeframe", "timeframe": "chart"}
    on_monthly = {**EMPTY, "requests": {**EMPTY["requests"], "calculationTimeframe": "M"}}
    assert _claim_problem(_create(COPPOCK_TREE, back_to_chart, assumptions=[MONTHLY_SAID]), weekly,
                          on_monthly) == "envelope:timeframe-claim"
    weekly_calc = {"op": "set_calculation_timeframe", "timeframe": "W"}
    assert _claim_problem(_create(COPPOCK_TREE, weekly_calc, assumptions=[MONTHLY_SAID]),
                          {"sym": "XLE", "tf": "D"}) == "envelope:timeframe-claim"


def _monthly_bench(calculated_monthly):
    v = view(1, [out("coppock", copy.deepcopy(COPPOCK_TREE), label="Coppock Curve", type_="series")],
             name="Coppock Curve")
    if calculated_monthly:
        v["requests"] = {**v["requests"], "calculationTimeframe": "M"}
    zero = {"op": "add_output", "key": "zero", "label": "Zero", "tree": num(0)}
    said = {"text": "The zero line is calculated on monthly bars like the rest of the indicator.", "output": "zero"}
    return v, env(1, [zero], disposition="change", reply="Added a zero line.", assumptions=[said])


def test_B1_THE_FINDING_at_the_door_an_indicator_on_monthly_bars_may_say_monthly(conv, model):
    v, answer = _monthly_bench(True)
    model([emits(answer)])
    got = conv.converse("add a zero line", user_id="u1", view=v, chart={"sym": "XLE", "tf": "W"})
    assert got.get("ok") and got.get("disposition") == "change", got


def test_B1_CONTROL_at_the_door_monthly_said_of_an_indicator_on_the_charts_bars_is_refused(conv, model):
    v, answer = _monthly_bench(False)
    model([emits(answer), emits(copy.deepcopy(answer))])
    got = conv.converse("add a zero line", user_id="u1", view=v, chart={"sym": "XLE", "tf": "W"})
    assert got.get("gate") == "envelope:timeframe-claim", got


# ═══ B2. a label that only follows the type the member asked for ═════════════════════════════════════════════════════

HLC3 = op("/", op("+", op("+", S("high"), S("low")), S("close")), num(3))
HULL_VIEW = view(1, [out("hull", call("hma", HLC3, num(21)), label="HMA 21", type_="series")], name="HMA 21")
ALMA = call("alma", HLC3, num(21), num(0.85), num(6))


def _rename_problem(ops, words="make it an alma instead, same length, offset 0.85 sigma 6"):
    try:
        dconv.check_output_renames(env(1, ops, disposition="change", reply="Switched."), words, HULL_VIEW, [])
    except dconv._Refused as exc:
        return exc.gate
    return None


def test_B2_THE_FINDING_a_label_that_follows_the_new_type_is_not_an_unrequested_rename():
    swap = {"op": "set_output_tree", "output": "hull", "tree": ALMA}
    assert _rename_problem([swap, {"op": "rename_output", "output": "hull", "label": "ALMA 21"}]) is None
    # and the function's own words ("Hull" -> "Arnaud Legoux"), and its numbers, may follow too
    assert dconv._type_only_relabel("hull 21", "arnaud legoux 34", call("hma", HLC3, num(21)), ALMA)


@pytest.mark.parametrize("ops", [
    # the words changed beyond the type: a name nobody gave
    [{"op": "set_output_tree", "output": "hull", "tree": ALMA}, {"op": "rename_output", "output": "hull", "label": "Fast Line 21"}],
    # the label names a new type the line was not given
    [{"op": "rename_output", "output": "hull", "label": "ALMA 21"}],
    # the line was given a new tree of the SAME function: no type changed, so another word for it is a rename
    [{"op": "set_output_tree", "output": "hull", "tree": call("hma", HLC3, num(34))},
     {"op": "rename_output", "output": "hull", "label": "Hull 34"}],
])
def test_B2_CONTROL_any_other_rename_is_still_refused(ops):
    assert _rename_problem(ops) == "envelope:rename-unrequested"


# ═══ B3. the door's own note within the schema's limit ═══════════════════════════════════════════════════════════════

def test_B3_THE_FINDING_a_door_note_over_the_limit_is_cut_at_a_sentence_never_refused():
    first = "A first sentence the member needs to read about this line. " * 4
    long_note = {"text": first.strip() + " " + "And a long tail that runs on " * 12 + "past the limit."}
    assert len(long_note["text"]) > dconv.ASSUMPTION_MAX_CHARS
    got = dconv._with_door_notes({"assumptions": []}, [long_note])["assumptions"]
    assert len(got) == 1 and len(got[0]["text"]) <= dconv.ASSUMPTION_MAX_CHARS
    assert got[0]["text"].endswith(".") and got[0]["by"] == dconv.NOTE_BY
    assert got[0]["text"].startswith("A first sentence the member needs to read about this line.")


def test_B3_CONTROL_a_note_within_the_limit_is_kept_word_for_word():
    note = {"text": "Built on this chart's own bars.", "output": "v"}
    (got,) = dconv._with_door_notes({"assumptions": []}, [note])["assumptions"]
    assert got["text"] == note["text"] and got["output"] == "v"


def test_B3_the_daily_vwap_note_fits_and_still_says_where_the_real_one_is():
    assert len(shapes.SESSION_VWAP_NOTE) <= dconv.ASSUMPTION_MAX_CHARS
    assert "(high + low + close) / 3" in shapes.SESSION_VWAP_NOTE and "intraday chart" in shapes.SESSION_VWAP_NOTE


# ═══ C. a follow-up too large to send ════════════════════════════════════════════════════════════════════════════════

def _big_view(readback_chars):
    tree = call("rsi", S("close"), num(3))
    v = view(1, [out("crsi", tree, label="CRSI", type_="series")], name="Connors RSI")
    o = v["definition"]["outputs"][0]
    o["formula"] = "rsi(close, 3)"
    o["readback"] = "the long read-back of the line " * (readback_chars // 31)
    o["clauses"] = [{"id": "crsi#0", "join": "and", "readback": "a clause read-back"}]
    return v


def test_C_the_view_is_made_smaller_in_the_browsers_order_and_the_view_itself_is_untouched():
    v = _big_view(600)
    before = copy.deepcopy(v)
    steps = dconv.compacted_views(v)
    assert [s for s, _ in steps] == list(dconv.VIEW_COMPACT_STEPS) == ["trees", "readbacks", "clauses"]
    trees, readbacks, clauses = (s[1]["definition"]["outputs"][0] for s in steps)
    assert "tree" not in trees and "readback" in trees and trees["formula"] == "rsi(close, 3)"
    assert "tree" not in readbacks and "readback" not in readbacks and readbacks["clauses"]
    assert clauses["clauses"] == [] and clauses["formula"] == "rsi(close, 3)" and clauses["key"] == "crsi"
    assert all(s[1]["truncated"] is True for s in steps)
    assert v == before
    assert dconv.compacted_views(empty_view(0)) == []


def test_C_THE_FINDING_a_turn_over_the_cap_reaches_the_assistant_once_its_view_is_smaller(conv, model, monkeypatch):
    small = model([emits(env(1, []))])
    conv.converse("make the line gold", user_id="u1", view=_big_view(0), chart=CHART)
    base = len(small.calls[0]["messages"][0]["content"])
    monkeypatch.setattr(conv, "MAX_INPUT_CHARS", base + 3000)
    client = model([emits(env(1, []))])
    got = conv.converse("make the line gold", user_id="u1", view=_big_view(12000),
                        chart=CHART)
    assert got.get("gate") != "converse:too-large" and len(client.calls) == 1
    sent = client.calls[0]["messages"][0]["content"]
    assert "the long read-back of the line" not in sent and "rsi(close, 3)" in sent


def test_C_CONTROL_a_turn_too_large_after_every_step_is_still_refused_before_any_call(conv, model, monkeypatch):
    small = model([emits(env(1, []))])
    conv.converse("make the line gold", user_id="u1", view=_big_view(0), chart=CHART)
    base = len(small.calls[0]["messages"][0]["content"])
    monkeypatch.setattr(conv, "MAX_INPUT_CHARS", base - 2000)
    client = model([])
    got = conv.converse("make the line gold", user_id="u1", view=_big_view(12000),
                        chart=CHART)
    assert got["gate"] == "converse:too-large" and client.calls == []


# ═══ D. the other placement: a second indicator the door writes ══════════════════════════════════════════════════════

KAMA_VIEW = view(2, [out("kama", call("ema", S("close"), num(10)), label="KAMA", type_="series")], name="KAMA")
ASK = "efficiency ratio of the close, length 20, in its own pane"


def _unsupported(note):
    e = env(2, [], disposition="unsupported", reply="That is a second indicator of its own.",
            **({"note": note} if note is not None else {}))
    return {"ok": True, "disposition": "unsupported", "turn": "noop", "reply": e["reply"], "envelope": e}


PINE = {"ok": True, "disposition": "answer", "turn": "script", "reply": "An efficiency ratio in its own pane.",
        "script": {"name": "Efficiency Ratio", "pine": "//@version=6\nindicator('ER')\nplot(1)", "round": 0},
        "envelope": {"contract": "uct.authoring.patch/1", "baseRevision": 2, "ops": [], "disposition": "answer",
                     "reply": "An efficiency ratio in its own pane."}}


def _bench(monkeypatch, formula_result, pine_result=PINE, lane=True, script_refusal=None):
    order = []
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: lane)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: True)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append(("pine", a[0], k.get("refused")))
                        or copy.deepcopy(pine_result))
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: order.append(("js", a[0], None)) or {"ok": False})

    def formula():
        order.append(("formula", None, None))
        return copy.deepcopy(formula_result)
    got = dconv._with_script_lane(formula, "plot the efficiency ratio itself in a pane below", user_id="u1",
                                  view=KAMA_VIEW, authoring=None, snippets=None, chart=CHART, cap_usd=1.0, calls=[],
                                  trace={}, admin=True, accepts=["script", "js"], script_refusal=script_refusal,
                                  cancelled=None)
    return got, order


def test_D_THE_FINDING_the_other_placement_is_written_as_a_second_indicator(monkeypatch):
    got, order = _bench(monkeypatch, _unsupported(f"{dconv.SECOND_INDICATOR_NOTE} {ASK}"))
    assert [o[:2] for o in order] == [("formula", None), ("pine", ASK)]
    assert got["ok"] and got["turn"] == "script" and got["script"]["pine"] == PINE["script"]["pine"]
    assert got["reply"].endswith(dconv.SECOND_INDICATOR_LINE) and got["reply"].startswith(PINE["reply"])
    assert got["envelope"]["reply"] == got["reply"] and got["envelope"]["ops"] == []


def test_D_the_engine_refusing_that_second_indicator_is_repaired_on_the_script_lane(monkeypatch):
    refusal = {"round": 1, "source": PINE["script"]["pine"], "errors": ["line 3: unknown"]}
    monkeypatch.setattr(sc, "script_refusal", lambda raw: dict(raw) if isinstance(raw, dict) else None)
    got, order = _bench(monkeypatch, _unsupported(None), script_refusal=refusal)
    assert [o[0] for o in order] == ["pine"] and order[0][2] == refusal and got["turn"] == "script"


@pytest.mark.parametrize("formula_result", [
    _unsupported(None),                                                     # any other limit stands as said
    _unsupported("UCT does not hold that data."),
    {**_unsupported(f"{dconv.SECOND_INDICATOR_NOTE} {ASK}"), "disposition": "answer"},   # only an unsupported answer
    {"ok": False, "gate": "named:formula", "reason": "not the checked formula"},
])
def test_D_CONTROL_every_other_answer_on_the_bench_is_the_formula_turns(monkeypatch, formula_result):
    got, order = _bench(monkeypatch, formula_result)
    assert got == formula_result and [o[0] for o in order] == ["formula"]


def test_D_CONTROL_a_second_indicator_that_is_not_written_leaves_the_formula_answer(monkeypatch):
    said = _unsupported(f"{dconv.SECOND_INDICATOR_NOTE} {ASK}")
    got, order = _bench(monkeypatch, said, pine_result={"ok": False, "gate": "script:declined", "reason": "no"})
    assert got == said and [o[0] for o in order] == ["formula", "pine"]


def test_D_CONTROL_with_the_script_lane_closed_the_formula_answer_stands(monkeypatch):
    said = _unsupported(f"{dconv.SECOND_INDICATOR_NOTE} {ASK}")
    got, order = _bench(monkeypatch, said, lane=False)
    assert got == said and [o[0] for o in order] == ["formula"]


def test_D_the_assistant_is_told_the_protocol():
    rule = dconv.SAME_PANE_RULE
    assert f'"{dconv.SECOND_INDICATOR_NOTE} "' in rule and "the door writes that second indicator" in rule
    assert dconv.second_indicator_ask(_unsupported(f"  {dconv.SECOND_INDICATOR_NOTE}   {ASK} ")) == ASK
    assert dconv.second_indicator_ask(_unsupported(dconv.SECOND_INDICATOR_NOTE)) is None
