"""THE DOOR'S OWN ROUTING AND GATES, AS THE FRONTIER SET FOUND THEM (2026-12-03; review of #3851).

Each class below is a door-side failure on a request the door could build, found by the frontier evaluation set. The
item ids are examples of the class; nothing here special-cases a test item, and every request below is paraphrased.

  A. A formula too large once its offered functions are written out (a Parabolic SAR flip reads its direction now and a
     bar ago; a Fisher cross reads the line three times) was refused `resolve:expansion` and the member was told "a
     length it cannot use". It is now its own gate (`resolve:expansion-size`), said in the member's words, ended after
     the first refusal, and handed to the script lanes when the turn has room. Every other expansion refusal keeps its
     old answer and its repair.
  B. Gates refusing the door's own reasonable output: a checked library formula read on a timeframe the member ASKED
     for is still that checked formula (and is said to be read there); a whole indicator under a calculation timeframe
     may say so, and only that timeframe; a label that only follows the type the member asked for is not an
     unrequested rename; the door's own note fits the schema, cut at a real sentence end.
  C. A follow-up on a saved library indicator was too large to send: the view the assistant reads is made smaller, in
     the browser's own order; the assistant is told what was left out, and a gate keeps it from editing that blind.
  D. The other placement is a second indicator, and the door writes it (on the script lane, as one of its own), after
     an `unsupported` answer or beside a `change`; its repair is written from its own request; where it cannot be
     written, the member is told how to add it.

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


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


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
#: a marker where the SAR turns up: its direction is up now and was not up a bar ago
SAR_FLIP = op("&&", op("==", SAR_DIR, num(1)), op("!", op("==", back(1, SAR_DIR), num(1))))
FISHER = call("fisher", num(10))
#: the Fisher line falling under its one-bar trigger while high
FISHER_CROSS = op("&&", op("<", FISHER, back(1, FISHER)), op(">", FISHER, num(1.5)))


# ═══ A. a formula too large once written out ═════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("tree, said", [(SAR_FLIP, "the Parabolic SAR direction 2 times"),
                                        (FISHER_CROSS, "the Fisher Transform 3 times")])
def test_A_THE_FINDING_a_formula_too_large_once_written_out_is_its_own_gate_in_the_members_words(tree, said):
    with pytest.raises(dconv._Refused) as exc:
        dconv._check_tree("ops[0].outputs[1].tree", tree)
    assert exc.value.gate == dconv.EXPANSION_SIZE_GATE == "resolve:expansion-size"
    reason = exc.value.reason
    assert "length it cannot use" not in reason and said in reason and "more than 1000 terms" in reason
    assert "(step, maxStep)" not in reason and "(length)" not in reason     # names, never signatures
    assert "linreg" not in reason and "Keltner" not in reason
    # the diagnostic says how large each use is, and never "nest fewer" of a flip that nests nothing
    assert "ops[0].outputs[1].tree" in exc.value.detail and "nest fewer" not in exc.value.detail
    assert "terms each" in exc.value.detail


@pytest.mark.parametrize("tree, words", [
    (call("linreg", S("close"), S("close")), "linreg needs a whole-number length"),          # a length not a literal
    (call("roc", S("close")), "roc takes 2 arguments"),                                      # an argument count
    (call("sar", num(0.01), num(0.1)), "the chart's Parabolic SAR indicator runs from the first bar"),   # a slow SAR
    (call("laguerre", S("close"), num(0.99)), "needs a gamma"),                              # a Laguerre gamma
])
def test_A_CONTROL_every_other_expansion_refusal_keeps_its_gate_and_its_sentence(tree, words):
    with pytest.raises(dconv._Refused) as exc:
        dconv._check_tree("probe", tree)
    assert exc.value.gate == "resolve:expansion"
    assert exc.value.reason.startswith("a formula function was given a length it cannot use") and words in exc.value.reason


def test_A_CONTROL_one_sar_direction_is_within_the_cap():
    dconv._check_tree("probe", op("==", SAR_DIR, num(1)))


def test_A_every_offered_function_has_a_members_name():
    assert set(ce.CALL_EXPANSIONS) == set(ce.MEMBER_NAMES)
    assert ce.size_refusal_words(SAR_FLIP).startswith("this formula uses the Parabolic SAR direction 2 times")
    assert "more than one chart formula may hold" in ce.size_refusal_words(S("close"))


def test_A_THE_FINDING_the_first_size_refusal_ends_the_formula_turn_with_no_repair(conv, model):
    flip = env(0, [{"op": "create", "name": "SAR flips", "placement": "price",
                    "outputs": [{"key": "up", "label": "Turns up", "tree": SAR_FLIP}]}], disposition="change",
               reply="Built.")
    client = model([emits(flip), emits(copy.deepcopy(flip))])
    got = conv.converse("dots that trail price and switch sides, a marker on each switch", user_id="u1", view=empty_view(0),
                        chart=CHART)
    assert got["gate"] == "resolve:expansion-size" and len(client.calls) == 1


def test_A_CONTROL_a_length_refusal_still_gets_its_repair(conv, model):
    bad = env(0, [{"op": "create", "name": "x", "outputs": [{"key": "v", "tree": call("linreg", S("close"), num(1))}]}],
              disposition="change", reply="Built.")
    client = model([emits(bad), emits(copy.deepcopy(bad))])
    got = conv.converse("a one bar regression", user_id="u1", view=empty_view(0), chart=CHART)
    assert got["gate"] == "resolve:expansion" and len(client.calls) == 2


def _route(monkeypatch, order, formula_result, js_result, room=True):
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: True)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *_, **__: room)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append(("pine", a[0] if a else None))
                        or {"ok": False, "gate": "script:x"})
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: order.append(("js", a[0] if a else None)) or dict(js_result))

    def formula():
        order.append(("formula", None))
        return dict(formula_result)
    return dconv._with_script_lane(formula, "kama minus 2 atr trailing stop that only ratchets up", user_id="u1",
                                   view=empty_view(0), authoring=None, snippets=None, chart=CHART, cap_usd=1.0,
                                   calls=[], trace={}, admin=True, accepts=["script", "js"], script_refusal=None,
                                   cancelled=None)


def test_A_THE_FINDING_a_size_refusal_is_handed_to_the_script_lanes(monkeypatch):
    order = []
    refused = {"ok": False, "gate": dconv.EXPANSION_SIZE_GATE, "reason": "too large"}
    built = {"ok": True, "turn": "js", "disposition": "change", "reply": "A Parabolic SAR with its turns marked."}
    assert _route(monkeypatch, order, refused, built) == built
    assert [o[0] for o in order] == ["formula", "js"]
    assert dconv.EXPANSION_SIZE_GATE in dconv.SCRIPT_LANE_GATES and dconv.EXPANSION_SIZE_GATE in dconv._TERMINAL_GATES


@pytest.mark.parametrize("gate", ["resolve:expansion", "named:formula"])
def test_A_CONTROL_another_refusal_is_not_handed_on(monkeypatch, gate):
    order = []
    refused = {"ok": False, "gate": gate, "reason": "no"}
    assert _route(monkeypatch, order, refused, {"ok": True}) == refused
    assert [o[0] for o in order] == ["formula"]


def test_A_CONTROL_with_no_room_in_the_turn_a_size_refusal_stands(monkeypatch):
    order = []
    refused = {"ok": False, "gate": dconv.EXPANSION_SIZE_GATE, "reason": "too large"}
    assert _route(monkeypatch, order, refused, {"ok": True}, room=False) == refused
    assert [o[0] for o in order] == ["formula"]


# ═══ B1. a checked formula read on a timeframe the member asked for ══════════════════════════════════════════════════

COPPOCK = named_indicators.entry("coppock_curve")
COPPOCK_TREE = copy.deepcopy(COPPOCK["outputs"][0]["tree"])
EMPTY = empty_view(0)


def _create(tree, *extra_ops, assumptions=()):
    return env(0, [{"op": "create", "name": "Coppock Curve", "placement": "pane", "primary": "coppock",
                    "outputs": [{"key": "coppock", "label": "Coppock Curve", "tree": tree}]}, *extra_ops],
               disposition="change", reply="Built.", assumptions=list(assumptions))


def _named_problem(envelope, words="", view_=EMPTY):
    with dconv.timeframes_in_words(words):
        try:
            dconv.check_named(envelope, view_, [COPPOCK])
        except dconv._Refused as exc:
            return exc.detail
    return None


def _monthly(code="M"):
    return {"type": "tf", "value": code, "args": [copy.deepcopy(COPPOCK_TREE)]}


def test_B1_THE_FINDING_the_checked_formula_on_a_timeframe_the_words_name_is_the_checked_formula():
    words = "the original coppock, computed on month bars, drawn on this chart"
    assert dconv.words_timeframes(words) == frozenset({"M"})
    assert _named_problem(_create(_monthly()), words) is None
    with dconv.timeframes_in_words(words):
        (note,) = dconv.named_notes(_create(_monthly()), EMPTY, [COPPOCK])
    assert note["text"].startswith("Read on monthly bars. Built to UCT's checked formula for Coppock Curve")


def test_B1_THE_FINDING_or_on_the_whole_indicators_calculation_timeframe():
    calc = {"op": "set_calculation_timeframe", "timeframe": "M"}
    assert _named_problem(_create(_monthly(), calc), "coppock curve") is None
    on_monthly = {**EMPTY, "requests": {**EMPTY["requests"], "calculationTimeframe": "M"}}
    assert _named_problem(_create(_monthly()), "coppock curve", on_monthly) is None


def test_B1_CONTROL_an_unasked_timeframe_read_of_the_checked_formula_is_refused():
    # a daily chart, nothing said about weeks: a weekly read is another line
    assert _named_problem(_create(_monthly("W")), "coppock curve") is not None
    # the words name months, the line reads weeks
    assert _named_problem(_create(_monthly("W")), "coppock on month bars") is not None
    with dconv.timeframes_in_words("coppock curve"):
        assert not any(n["text"].startswith("Read on") for n in dconv.named_notes(_create(_monthly("W")), EMPTY, [COPPOCK]))


def test_B1_CONTROL_the_checked_formula_inside_something_else_is_still_refused():
    words = "coppock on month bars"
    assert "holds it inside" in (_named_problem(_create(call("ema", copy.deepcopy(COPPOCK_TREE), num(3))), words) or "")
    # (one argument around it is not a timeframe read either: the negative of the line is not the line)
    assert "holds it inside" in (_named_problem(_create(op("u-", copy.deepcopy(COPPOCK_TREE))), words) or "")


def test_B1_CONTROL_a_timeframe_read_inside_the_formula_is_another_formula():
    inner = copy.deepcopy(COPPOCK_TREE)
    inner["args"][0]["args"][0]["args"][0] = {"type": "tf", "value": "M", "args": [S("close")]}
    assert _named_problem(_create(inner), "coppock on month bars") is not None


MONTHLY_SAID = {"text": "The whole indicator is calculated on monthly bars and drawn on this weekly chart."}
DAILY_SAID = {"text": "Each value is calculated on daily bars."}


def _claim_problem(envelope, chart, view_=None):
    try:
        dconv.check_timeframe_claims(envelope, chart, view_)
    except dconv._Refused as exc:
        return exc.gate
    return None


def test_B1_THE_FINDING_a_whole_indicator_on_monthly_bars_may_say_monthly():
    calc = {"op": "set_calculation_timeframe", "timeframe": "M"}
    assert _claim_problem(_create(COPPOCK_TREE, calc, assumptions=[MONTHLY_SAID]), {"sym": "XLE", "tf": "W"}) is None
    on_monthly = {**EMPTY, "requests": {**EMPTY["requests"], "calculationTimeframe": "M"}}
    assert _claim_problem(_create(COPPOCK_TREE, assumptions=[MONTHLY_SAID]), {"sym": "XLE", "tf": "W"}, on_monthly) is None


def test_B1_CONTROL_monthly_said_of_a_formula_on_the_charts_bars_is_still_refused():
    weekly = {"sym": "XLE", "tf": "W"}
    assert _claim_problem(_create(COPPOCK_TREE, assumptions=[MONTHLY_SAID]), weekly) == "envelope:timeframe-claim"
    back_to_chart = {"op": "set_calculation_timeframe", "timeframe": "chart"}
    on_monthly = {**EMPTY, "requests": {**EMPTY["requests"], "calculationTimeframe": "M"}}
    assert _claim_problem(_create(COPPOCK_TREE, back_to_chart, assumptions=[MONTHLY_SAID]), weekly,
                          on_monthly) == "envelope:timeframe-claim"


def test_B1_7_under_a_calculation_timeframe_the_charts_own_timeframe_no_longer_holds_a_claim():
    weekly_calc = {"op": "set_calculation_timeframe", "timeframe": "W"}
    assert _claim_problem(_create(COPPOCK_TREE, weekly_calc, assumptions=[DAILY_SAID]),
                          {"sym": "XLE", "tf": "D"}) == "envelope:timeframe-claim"
    # control: with no calculation timeframe, a daily chart may say daily
    assert _claim_problem(_create(COPPOCK_TREE, assumptions=[DAILY_SAID]), {"sym": "XLE", "tf": "D"}) is None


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


def test_B1_THE_FINDING_at_the_door_the_words_reach_the_named_check(conv, model):
    answer = _create(_monthly())
    model([emits(answer)])
    got = conv.converse("coppock curve computed on month bars", user_id="u1", view=empty_view(0),
                        chart={"sym": "XLE", "tf": "W"})
    assert got.get("ok") and got.get("disposition") == "change", got
    assert any(a["text"].startswith("Read on monthly bars.") for a in got["envelope"]["assumptions"])


# ═══ B2. a label that only follows the type the member asked for ═════════════════════════════════════════════════════

HLC3 = op("/", op("+", op("+", S("high"), S("low")), S("close")), num(3))
HULL_VIEW = view(1, [out("hull", call("hma", HLC3, num(21)), label="HMA 21", type_="series")], name="HMA 21")
ALMA = call("alma", HLC3, num(21), num(0.85), num(6))


def _rename_problem(ops, words="switch it to an arnaud legoux average, keep the length"):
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
    # the label names a new type the line was not given
    [{"op": "rename_output", "output": "hull", "label": "ALMA 21"}],
    # the line was given a new tree of the SAME function: no type changed, so another word for it is a rename
    [{"op": "set_output_tree", "output": "hull", "tree": call("hma", HLC3, num(34))},
     {"op": "rename_output", "output": "hull", "label": "Hull 34"}],
])
def test_B2_CONTROL_any_other_rename_is_still_refused(ops):
    assert _rename_problem(ops) == "envelope:rename-unrequested"


# ═══ B3. the door's own note within the schema's limit ═══════════════════════════════════════════════════════════════

def test_B2_a_line_given_another_formula_may_take_another_name():
    """(2026-12-12, coordinator's ruling) this was refused until today: a false label is worse than a reworded one, so a
    line whose formula is really replaced may be renamed, unless the member named it (`_formulas_replaced`)."""
    swap = {"op": "set_output_tree", "output": "hull", "tree": ALMA}
    assert _rename_problem([swap, {"op": "rename_output", "output": "hull", "label": "Fast Line 21"}]) is None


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


@pytest.mark.parametrize("text, limit, want", [
    ("The window is approx. twenty bars long and keeps on going. " + "x" * 60, 90,
     "The window is approx. twenty bars long and keeps on going."),
    ("It reads data from the U.S. Treasury and the rest follows here. More text " + "y" * 60, 90,
     "It reads data from the U.S. Treasury and the rest follows here."),
    ("A line built by J. Smith over many bars, running on and on with no end", 40, "A line built by J. Smith over many…"),
    # the only full stop past the middle is an abbreviation's: a word cut, never "... from the U.S."
    ("The data is read for every session from the U.S. Treasury and many other places too", 60,
     "The data is read for every session from the U.S. Treasury…"),
    # no clean sentence end: a word cut that never leaves a number without its unit
    ("No sentence ends anywhere in this one, which reads over 20 bars and more", 63,
     "No sentence ends anywhere in this one, which reads over…"),
])
def test_B3_8_a_cut_never_lands_on_an_abbreviation_and_never_strands_a_number(text, limit, want):
    assert dconv._shortened(text, limit) == want


def test_B3_the_daily_vwap_note_fits_and_still_says_where_the_real_one_is():
    assert len(shapes.SESSION_VWAP_NOTE) <= dconv.ASSUMPTION_MAX_CHARS
    assert "(high + low + close) / 3" in shapes.SESSION_VWAP_NOTE and "intraday chart" in shapes.SESSION_VWAP_NOTE


# ═══ C. a follow-up too large to send ════════════════════════════════════════════════════════════════════════════════

RSI_HIGH = op(">", call("rsi", S("close"), num(3)), num(50))


def _big_view(readback_chars):
    v = view(1, [out("crsi", copy.deepcopy(RSI_HIGH), label="CRSI high")], name="Connors RSI")
    o = v["definition"]["outputs"][0]
    o["formula"] = "rsi(close, 3) > 50"
    o["readback"] = "the line's read-back"
    # the bulk is in a clause's read-back, so the view fits only once its clauses are left out (every step taken)
    o["clauses"] = [{"id": "crsi#0", "join": "and", "readback": "the long read-back of the line " * (readback_chars // 31)}]
    return v


def test_C_the_view_is_made_smaller_in_the_browsers_order_and_the_view_itself_is_untouched():
    v = _big_view(600)
    before = copy.deepcopy(v)
    steps = dconv.compacted_views(v)
    assert [s for s, _ in steps] == list(dconv.VIEW_COMPACT_STEPS) == ["trees", "readbacks", "clauses"]
    trees, readbacks, clauses = (s[1]["definition"]["outputs"][0] for s in steps)
    assert "tree" not in trees and "readback" in trees and trees["formula"] == "rsi(close, 3) > 50"
    assert trees["clauses"][0]["readback"].startswith("the long read-back")
    assert "tree" not in readbacks and "readback" not in readbacks and readbacks["clauses"]
    assert clauses["clauses"] == [] and clauses["formula"] == "rsi(close, 3) > 50" and clauses["key"] == "crsi"
    assert all(s[1]["truncated"] is True for s in steps)
    assert v == before
    assert dconv.compacted_views(empty_view(0)) == []


def _no_examples(monkeypatch):
    # (worked examples are dropped before any compaction: with them the "small" turn would not measure the view)
    from api.services import worked_examples
    monkeypatch.setattr(worked_examples, "for_turn", lambda *a, **k: [])


BULK = 12000


def _whole_turn(conv, model, monkeypatch):
    """The length of the turn carrying the WHOLE big view, measured on a warm door (the second of two identical turns:
    a first turn may carry notes a later one does not), with nothing compacted."""
    _no_examples(monkeypatch)
    # (2026-12-10) "make the line gold" is a build ask (`build_ask`: a build verb and an indicator object), so since
    # d7df78986f an answer in words is sent back once to be built (`envelope:build-answered-in-words`) and the second
    # attempt ships: each warm turn is TWO calls. Armed for one, the second turn found no answer, was charged as an
    # unreported call at the output limit and spent the member's cap, so the measured turn was refused `cost:user`.
    # The repair call carries the same first message, so the last call still measures the whole turn.
    warm = model([emits(env(1, [])) for _ in range(4)])
    for _ in range(2):
        conv.converse("make the line gold", user_id="u1", view=_big_view(BULK), chart=CHART)
    return len(warm.calls[-1]["messages"][0]["content"])


def _over_the_cap(conv, model, monkeypatch, answers):
    # over the cap by most of the clause read-back: only the last step (clauses) makes it fit
    monkeypatch.setattr(conv, "MAX_INPUT_CHARS", _whole_turn(conv, model, monkeypatch) - BULK + 2000)
    client = model(answers)
    got = conv.converse("make the line gold", user_id="u1", view=_big_view(BULK), chart=CHART)
    return got, client


ABOVE_200 = op(">", S("close"), call("sma", S("close"), num(200)))


def test_C_THE_FINDING_an_edit_reaches_the_chart_once_the_view_is_smaller(conv, model, monkeypatch):
    clause = env(1, [{"op": "add_clause", "output": "crsi", "join": "and", "tree": ABOVE_200}], disposition="change",
                 reply="Only above the 200 SMA now.")
    got, client = _over_the_cap(conv, model, monkeypatch, [emits(clause)])
    assert got.get("ok") and got.get("disposition") == "change" and len(client.calls) == 1, got
    sent = client.calls[0]["messages"][0]["content"]
    at = sent.find("the long read-back of the line")
    assert at < 0, sent[max(0, at - 1500):at + 100]
    # (the line's formula still reaches it; the data block escapes `>`, so the formula is matched up to it)
    assert "rsi(close, 3)" in sent, sent[-3000:]
    # the assistant is told what was left out and how to change what it cannot see
    assert "view_compacted" in sent and "never use remove_clause" in sent and "set_slot" in sent


@pytest.mark.parametrize("edit", [
    {"op": "remove_clause", "clause": "crsi#0"},
    {"op": "set_output_tree", "output": "crsi", "tree": ABOVE_200},
], ids=["remove_clause", "set_output_tree"])
def test_C_THE_GATE_a_part_left_out_for_size_is_never_edited_blind(conv, model, monkeypatch, edit):
    blind = env(1, [edit], disposition="change", reply="Changed it.")
    got, client = _over_the_cap(conv, model, monkeypatch, [emits(blind), emits(copy.deepcopy(blind))])
    assert got.get("gate") == "envelope:compacted-view-edit" and len(client.calls) == 2, got


def test_C_CONTROL_the_gate_is_silent_on_a_view_sent_whole():
    for edit in ({"op": "remove_clause", "clause": "crsi#0"}, {"op": "set_output_tree", "output": "crsi", "tree": ABOVE_200}):
        dconv.check_compacted_edits(env(1, [edit], disposition="change"), None, _big_view(0))
    # and with only the trees left out, a clause may still be removed
    dconv.check_compacted_edits(env(1, [{"op": "remove_clause", "clause": "crsi#0"}], disposition="change"), "trees",
                                _big_view(0))


def test_C_CONTROL_a_turn_too_large_after_every_step_is_still_refused_before_any_call(conv, model, monkeypatch):
    # over the cap by more than every step can take out
    monkeypatch.setattr(conv, "MAX_INPUT_CHARS", _whole_turn(conv, model, monkeypatch) - BULK - 3000)
    client = model([])
    got = conv.converse("make the line gold", user_id="u1", view=_big_view(BULK), chart=CHART)
    assert got["gate"] == "converse:too-large" and client.calls == []


# ═══ D. the other placement: a second indicator the door writes ══════════════════════════════════════════════════════

KAMA_VIEW = view(2, [out("kama", call("ema", S("close"), num(10)), label="KAMA", type_="series")], name="KAMA")
ASK = "efficiency ratio of the close, length 20, in its own pane"
WORDS = "now show the efficiency ratio on its own underneath"
PINE_SRC = '//@version=5\nindicator("Efficiency Ratio")\nplot(close)\n'


def _answer(disposition, note, ops=()):
    e = env(2, list(ops), disposition=disposition, reply="That one is a second indicator of its own.",
            **({"note": note} if note is not None else {}))
    return {"ok": True, "disposition": disposition, "turn": "patch" if ops else "noop", "reply": e["reply"], "envelope": e}


def _pine(words, refused=None):
    return {"ok": True, "disposition": "answer", "turn": "script", "reply": "An efficiency ratio in its own pane.",
            "script": {"name": "Efficiency Ratio", "pine": PINE_SRC, "round": 1 if refused else 0},
            "envelope": {"contract": "uct.authoring.patch/1", "baseRevision": 2, "ops": [], "disposition": "answer",
                         "reply": "An efficiency ratio in its own pane."}}


def _bench(monkeypatch, formula_result, pine=_pine, lane=True, script_refusal=None, room=True, view_=None, words=WORDS):
    order = []
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: lane)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: True)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *_, **__: room)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append(("pine", a[0], k.get("refused")))
                        or copy.deepcopy(pine(a[0], k.get("refused"))))
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: order.append(("js", a[0], None)) or {"ok": False})

    def formula():
        order.append(("formula", None, None))
        return copy.deepcopy(formula_result)
    got = dconv._with_script_lane(formula, words, user_id="u1", view=view_ or KAMA_VIEW, authoring=None, snippets=None,
                                  chart=CHART, cap_usd=1.0, calls=[], trace={}, admin=True, accepts=["script", "js"],
                                  script_refusal=script_refusal, cancelled=None)
    return got, order


NOTE = f"{dconv.SECOND_INDICATOR_NOTE} {ASK}"


def test_D_THE_FINDING_the_other_placement_is_written_as_a_second_indicator(monkeypatch):
    got, order = _bench(monkeypatch, _answer("unsupported", NOTE))
    # (2026-12-04, Set H HD022) the JavaScript lane writes it first; here it declines and Pine writes it
    assert [o[:2] for o in order] == [("formula", None), ("js", ASK), ("pine", ASK)]
    assert got["ok"] and got["turn"] == "script" and got["script"]["pine"] == PINE_SRC
    assert got["script"]["request"] == ASK                                   # what the browser echoes on a refusal
    assert got["reply"].endswith(dconv.SECOND_INDICATOR_LINE) and got["reply"].startswith("An efficiency ratio")
    assert got["envelope"]["reply"] == got["reply"] and got["envelope"]["ops"] == []


def test_D_5_its_repair_is_written_from_its_own_request_on_the_real_refusal_path(monkeypatch):
    refusal = {"pine": PINE_SRC, "errors": ["line 3: unknown"], "round": 1, "request": ASK}
    assert sc.script_refusal(refusal) is not None                            # the door's own reading of it
    got, order = _bench(monkeypatch, _answer("unsupported", None), script_refusal=refusal)
    assert [o[0] for o in order] == ["pine"]
    assert order[0][1] == ASK and order[0][1] != WORDS                       # the handed-on request, never the message
    assert order[0][2]["errors"] == ["line 3: unknown"]
    assert got["reply"].endswith(dconv.SECOND_INDICATOR_LINE) and got["script"]["request"] == ASK


def test_D_5_CONTROL_an_ordinary_scripts_refusal_on_the_bench_is_repaired_from_the_message(monkeypatch):
    refusal = {"pine": PINE_SRC, "errors": ["line 3: unknown"], "round": 1}
    got, order = _bench(monkeypatch, _answer("unsupported", None), script_refusal=refusal)
    assert [o[:2] for o in order] == [("pine", WORDS)] and "request" not in got["script"]


def test_D_6_a_change_keeps_its_patch_and_carries_the_second_indicator_beside_it(monkeypatch):
    sma = {"op": "add_output", "key": "sma50", "label": "SMA 50", "tree": call("sma", S("close"), num(50))}
    said = _answer("change", NOTE, [sma])
    got, order = _bench(monkeypatch, said)
    assert got["disposition"] == "change" and got["envelope"]["ops"] == [sma] and got["reply"] == said["reply"]
    assert got["second_indicator"]["script"]["request"] == ASK
    assert got["second_indicator"]["reply"].endswith(dconv.SECOND_INDICATOR_LINE)
    assert [o[:2] for o in order] == [("formula", None), ("pine", ASK)]


def test_D_9_the_marker_is_read_in_any_case():
    assert dconv.second_indicator_ask(_answer("unsupported", f"  second INDICATOR:   {ASK} ")) == ASK
    assert dconv.second_indicator_ask(_answer("unsupported", dconv.SECOND_INDICATOR_NOTE)) is None


@pytest.mark.parametrize("formula_result", [
    _answer("unsupported", None),                                            # any other limit stands as said
    _answer("unsupported", "UCT does not hold that data."),
    {**_answer("answer", NOTE)},                                             # only an unsupported answer or a change
    {"ok": False, "gate": "named:formula", "reason": "not the checked formula"},
])
def test_D_CONTROL_every_other_answer_on_the_bench_is_the_formula_turns(monkeypatch, formula_result):
    got, order = _bench(monkeypatch, formula_result)
    assert got == formula_result and [o[0] for o in order] == ["formula"]


def _how(ask=ASK):
    return dconv.SECOND_INDICATOR_HOW_LINE.format(ask=ask)


@pytest.mark.parametrize("why", ["lane_closed", "not_written", "no_room"])
def test_D_10_where_it_cannot_be_written_the_member_is_told_how_to_add_it(monkeypatch, why):
    said = _answer("unsupported", NOTE)
    kw = {"lane_closed": {"lane": False}, "not_written": {"pine": lambda w, r: {"ok": False, "gate": "script:declined"}},
          "no_room": {"room": False}}[why]
    got, order = _bench(monkeypatch, said, **kw)
    # (review of #3851, 3) the door's line comes FIRST: the dock shows only the start of a reply
    assert got["disposition"] == "unsupported" and got["reply"] == f"{_how()} {said['reply']}"
    assert got["envelope"]["reply"] == got["reply"]
    assert "ask for it" not in got["reply"].lower().replace("ask there for", "")
    # (2026-12-04, Set H HD022) JavaScript first, then Pine; both declined here
    assert [o[0] for o in order] == (["formula", "js", "pine"] if why == "not_written" else ["formula"])


SMA50 = {"op": "create", "name": "SMA 50", "placement": "price", "primary": "sma",
         "outputs": [{"key": "sma", "label": "SMA 50", "tree": call("sma", S("close"), num(50))}]}
RSI_ASK = "RSI of the close, length 14, in its own pane"
EMPTY_WORDS = "a 50 day average with an rsi 14 under it"


def _created(note):
    e = env(0, [SMA50], disposition="change", reply="Built the 50-day average on the price chart.",
            **({"note": note} if note is not None else {}))
    return {"ok": True, "disposition": "change", "turn": "patch", "reply": e["reply"], "envelope": e}


def test_D_2_on_an_empty_bench_a_change_builds_its_part_and_writes_the_second_indicator(monkeypatch):
    got, order = _bench(monkeypatch, _created(f"{dconv.SECOND_INDICATOR_NOTE} {RSI_ASK}"), view_=empty_view(0),
                        words=EMPTY_WORDS)
    assert got["disposition"] == "change" and got["envelope"]["ops"] == [SMA50]          # the SMA is kept
    assert got["second_indicator"]["script"]["request"] == RSI_ASK                         # the RSI is written
    assert [o[:2] for o in order] == [("formula", None), ("pine", RSI_ASK)]


def test_D_2_CONTROL_an_empty_bench_change_with_no_note_is_the_formula_turns(monkeypatch):
    said = _created(None)
    got, order = _bench(monkeypatch, said, view_=empty_view(0), words=EMPTY_WORDS)
    assert got == said and [o[0] for o in order] == ["formula"]


def test_D_3_on_a_change_the_how_to_line_comes_first_where_the_dock_shows_it(monkeypatch):
    said = _created(f"{dconv.SECOND_INDICATOR_NOTE} {RSI_ASK}")
    got, _order = _bench(monkeypatch, said, view_=empty_view(0), words=EMPTY_WORDS, lane=False)
    how = dconv.SECOND_INDICATOR_HOW_LINE.format(ask=RSI_ASK)
    assert got["reply"].startswith(how) and got["reply"].endswith(said["reply"])
    assert got["envelope"]["ops"] == [SMA50]                                                # something was built: save it
    # a long reply is cut, never the line, and the line stays inside what the dock shows first
    long = {**said, "reply": "Built it. " * 200, "envelope": {**said["envelope"], "reply": "Built it. " * 200}}
    cut, _ = _bench(monkeypatch, long, view_=empty_view(0), words=EMPTY_WORDS, lane=False)
    assert cut["reply"].startswith(how) and len(cut["reply"]) <= dconv.REPLY_MAX_CHARS


def test_D_nit5_where_nothing_was_built_the_how_to_does_not_say_save(monkeypatch):
    said = _answer("unsupported", f"{dconv.SECOND_INDICATOR_NOTE} {RSI_ASK}")
    got, _order = _bench(monkeypatch, said, view_=empty_view(0), words=EMPTY_WORDS, lane=False)
    assert got["reply"].startswith(dconv.SECOND_INDICATOR_ALONE_LINE.format(ask=RSI_ASK))
    assert "save" not in got["reply"].lower()
    # control: on the bench, where an indicator is being built, it does say save
    on_bench, _ = _bench(monkeypatch, said, lane=False)
    assert on_bench["reply"].startswith(dconv.SECOND_INDICATOR_HOW_LINE.format(ask=RSI_ASK))


def test_D_2_the_create_rule_and_the_bench_rule_say_the_same_thing():
    prompt = dconv.system_prompt()
    at = prompt.index("draws in ONE place")
    create_rule = prompt[at:prompt.index(dconv.SAME_PANE_RULE)]
    assert f'"{dconv.SECOND_INDICATOR_NOTE} ' in create_rule and "the member can ask for next" not in create_rule
    assert "never tell the member to ask again" in create_rule


def test_D_the_assistant_is_told_the_protocol():
    rule = dconv.SAME_PANE_RULE
    assert f'"{dconv.SECOND_INDICATOR_NOTE} "' in rule and "the door writes that second indicator" in rule
    assert "make the CHANGE for the part that belongs here" in rule and "never tell the member to ask again" in rule
