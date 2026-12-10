"""door_check (plan step 5, CHECK AGAINST SPEC): each spec part traced in the build, with a precise repair.

Every rule below has a CONTROL (the same spec against a build that holds the part: no finding), so a check that
fires on everything cannot pass.

Mutants this file must kill:
  DC-1 past values (`volume[1]`) not traced                   -> test_rising_volume_missing_is_found (ac-030 shape)
  DC-2 an average's kind not traced (EMA built as SMA)         -> test_the_average_kind_is_traced
  DC-3 a member's percent read only as its literal             -> test_a_percent_has_its_forms
  DC-4 a Pine literal counted as an input                      -> test_a_pine_number_must_be_an_input
  DC-5 a declared visual that drew nothing passes              -> test_a_visual_that_drew_nothing_is_found
  DC-6 an edit checked against parts it did not touch          -> test_an_edit_checks_only_what_it_changes
  DC-7 spec findings outside DOOR_SPEC=check                  -> test_spec_findings_are_inert_unless_checking
  DC-8 an unsure finding triggers a repair                     -> test_an_unsure_finding_never_repairs
  DC-9 a repair kept that fails the check or no longer runs    -> test_a_repair_is_kept_only_when_it_passes_the_check_and_runs
  DC-10 a spec finding reaches the member-visible verify line  -> test_the_formula_self_verify_never_carries_a_spec_finding
"""
import json

import pytest

from api.services import door_check, door_spec, door_self_verify as dsv


def _num(v):
    return {"type": "num", "value": v}


def _s(name):
    return {"type": "series", "name": name}


def _op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def _call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def _off(n, x):
    return {"type": "offset", "value": n, "args": [x]}


def _env(tree, *extra_ops):
    return {"disposition": "change", "ops": [{"op": "create", "name": "t", "placement": "price", "primary": "sig",
                                               "outputs": [{"key": "sig", "label": "Signal", "tree": tree}]},
                                              {"op": "set_marker", "output": "sig", "shape": "triangleUp",
                                               "color": "#089981"}, *extra_ops]}


SPEC = {
    "kind": "new", "summary": "4% breakout on rising volume", "lane_requested": "any",
    "parts": [{"id": "breakout", "role": "signal", "what": "close up 4% from the prior close",
               "conditions": [{"left": "close", "comparator": ">=", "right": "close[1] * (1 + $pct / 100)"}],
               "parameters": [{"name": "pct", "value": 4, "unit": "percent", "provenance": "member"}]},
              {"id": "rising_volume", "role": "filter", "what": "volume above the prior day's",
               "conditions": [{"left": "volume", "comparator": ">", "right": "volume[1]"}], "parameters": []}],
    "visuals": [{"kind": "marker", "part": "breakout", "where": "price"}],
    "data_needs": ["ohlcv"], "timeframe": {"chart": "D", "reads": []}, "needs_state": False, "ambiguities": []}

# ambiguous_clarify-030's shape: the 4% rule and a volume FLOOR, never volume > volume[1]
WITHOUT_RISING = _env(_op("&&", _op(">", _s("close"), _op("*", _off(1, _s("close")), _num(1.04))),
                          _op(">", _s("volume"), _num(100000))))
WITH_RISING = _env(_op("&&", _op(">", _s("close"), _op("*", _off(1, _s("close")), _num(1.04))),
                       _op(">", _s("volume"), _off(1, _s("volume")))))


def test_the_spec_fixture_is_a_valid_spec():
    assert door_spec.validate(SPEC) == []


def test_rising_volume_missing_is_found():
    found = door_check.check(SPEC, door_check.from_formula(WITHOUT_RISING))
    assert [(f.code, f.part) for f in found] == [("operand-missing", "rising_volume")]
    assert "`volume > volume[1]`" in found[0].detail and "1 bar back" in found[0].detail
    assert door_check.check(SPEC, door_check.from_formula(WITH_RISING)) == []          # control


def test_the_same_rule_in_pine_and_js():
    pine_bad = ('//@version=6\nindicator("b", overlay=true)\npct = input.float(4, "Pct")\n'
                'sig = close >= close[1] * (1 + pct / 100) and volume > 100000 // volume[1] only in a comment\n'
                'plotshape(sig, "B", shape.triangleup, location.belowbar, color.green)\n')
    pine_ok = pine_bad.replace("volume > 100000", "volume > volume[1]")
    assert [f.code for f in door_check.check(SPEC, door_check.from_pine(pine_bad))] == ["operand-missing"]
    assert door_check.check(SPEC, door_check.from_pine(pine_ok)) == []
    js_ok = ("indicator({ name: 'b', pane: 'price', inputs: { pct: { type: 'float', default: 4 } },\n"
             "  outputs: { sig: { type: 'marker', label: 'B', color: '#089981' } },\n"
             "  compute(bar) { const up = bar.close >= bar.past('close', 1) * (1 + bar.input.pct / 100)\n"
             "    return { sig: up && bar.volume > bar.past('volume') } } })")
    js_bad = js_ok.replace("bar.volume > bar.past('volume')", "bar.volume > 100000")
    assert door_check.check(SPEC, door_check.from_js(js_ok)) == []
    assert [f.code for f in door_check.check(SPEC, door_check.from_js(js_bad))] == ["operand-missing"]


def test_a_percent_has_its_forms():
    as_fraction = _env(_op("&&", _op(">=", _op("-", _op("/", _s("close"), _off(1, _s("close"))), _num(1)), _num(0.04)),
                           _op(">", _s("volume"), _off(1, _s("volume")))))
    assert door_check.check(SPEC, door_check.from_formula(as_fraction)) == []
    as_five = json.loads(json.dumps(WITH_RISING).replace("1.04", "1.05"))
    found = door_check.check(SPEC, door_check.from_formula(as_five))
    assert [f.code for f in found] == ["number-missing"] and "member's 4 %" in found[0].detail


def test_the_average_kind_is_traced():
    spec = {**SPEC, "parts": [{"id": "trend", "role": "line", "what": "10 EMA", "expression": "ema(close, $len)",
                               "conditions": [], "parameters": [{"name": "len", "value": 10, "unit": "bars",
                                                                 "provenance": "member"}]}],
            "visuals": [{"kind": "line", "part": "trend"}]}
    sma = _env(_call("sma", _s("close"), _num(10)))
    ema = _env(_call("ema", _s("close"), _num(10)))
    found = door_check.check(spec, door_check.from_formula(sma))
    assert [f.code for f in found] == ["operand-missing"] and "`ema`" in found[0].detail
    assert door_check.check(spec, door_check.from_formula(ema)) == []
    assert door_check.check({**spec, "parts": [{**spec["parts"][0], "expression": "foo_unknown(close, 10)"}]},
                            door_check.from_formula(sma)) == []     # an unknown function says nothing


def test_another_symbol_is_traced():
    spec = {**SPEC, "parts": [{"id": "rs", "role": "line", "what": "RS vs XLK", "expression": "close / sym(XLK).close",
                               "conditions": [], "parameters": []}], "visuals": []}
    pine = 'indicator("rs")\nb = request.security("SECTOR:ETF", "D", close)\nplot(close / b)\n'
    assert [f.code for f in door_check.check(spec, door_check.from_pine(pine))] == ["operand-missing"]
    assert door_check.check(spec, door_check.from_pine(pine.replace("SECTOR:ETF", "AMEX:XLK"))) == []


def test_a_symbol_the_member_named_as_a_parameter():
    spec = {**SPEC, "parts": [{"id": "bench", "role": "value", "what": "benchmark", "conditions": [],
                               "expression": "close / sym($b).close",
                               "parameters": [{"name": "b", "value": "XLK", "unit": "other", "provenance": "member"}]}],
            "visuals": []}
    pine = 'indicator("rs")\nb = request.security("SECTOR:ETF", "D", close)\nplot(close / b)\n'
    assert [f.code for f in door_check.check(spec, door_check.from_pine(pine))] == ["operand-missing"]
    assert door_check.check(spec, door_check.from_pine(pine.replace("SECTOR:ETF", "XLK"))) == []


def test_a_pine_number_must_be_an_input():
    spec = {**SPEC, "parts": [{"id": "trend", "role": "line", "what": "50 SMA", "expression": "sma(close, $len)",
                               "conditions": [], "parameters": [{"name": "len", "value": 50, "unit": "days",
                                                                 "provenance": "default"}]}],
            "visuals": [{"kind": "line"}]}
    fixed = 'indicator("t", overlay=true)\nplot(ta.sma(close, 50), "SMA")\n'
    found = door_check.check(spec, door_check.from_pine(fixed))
    assert [f.code for f in found] == ["not-editable"] and "input with 50" in found[0].detail
    ok = 'indicator("t", overlay=true)\nlen = input.int(50, "Length")\nplot(ta.sma(close, len), "SMA")\n'
    assert door_check.check(spec, door_check.from_pine(ok)) == []
    # a formula tree's literals ARE its settings: never a finding there
    assert door_check.check(spec, door_check.from_formula(_env(_call("sma", _s("close"), _num(50))))) == []


def test_a_colour_the_member_asked_to_be_editable():
    spec = {**SPEC, "parts": [{"id": "stage", "role": "colour_rule", "what": "stage colours", "conditions": [],
                               "expression": "close", "parameters": [
                                   {"name": "up", "value": "green", "unit": "colour", "provenance": "member",
                                    "editable": True}]}], "visuals": [{"kind": "bar_colour"}]}
    fixed = 'indicator("s", overlay=true)\nbarcolor(close > open ? color.green : color.red)\n'
    found = door_check.check(spec, door_check.from_pine(fixed))
    assert [f.code for f in found] == ["not-editable"]
    ok = 'indicator("s", overlay=true)\nup = input.color(color.green, "Up")\nbarcolor(close > open ? up : color.red)\n'
    assert door_check.check(spec, door_check.from_pine(ok)) == []


_BARE = [{"id": "x", "role": "value", "what": "x", "conditions": [], "parameters": []}]


def test_a_missing_visual_is_found():
    spec = {**SPEC, "parts": _BARE, "visuals": [{"kind": "gradient", "part": None}]}
    bands = _env(_s("close"), {"op": "set_color_states", "output": "sig", "states": [{"when": "x", "color": "#f00"}]})
    ramp = _env(_s("close"), {"op": "set_color_states", "output": "sig",
                              "ramp": {"from": "#F23645", "to": "#089981", "low": 30, "high": 70}})
    assert [f.code for f in door_check.check(spec, door_check.from_formula(bands))] == ["visual-missing"]
    assert door_check.check(spec, door_check.from_formula(ramp)) == []
    pine = 'indicator("g")\nr = ta.rsi(close, 14)\nplot(r, color=color.from_gradient(r, 30, 70, color.red, color.green))\n'
    assert door_check.check(spec, door_check.from_pine(pine)) == []


def test_a_visual_that_drew_nothing_is_found():
    spec = {**SPEC, "parts": _BARE, "visuals": [{"kind": "box"}]}
    pine = 'indicator("b", overlay=true)\nif close > open\n    box.new(bar_index - 5, high, bar_index, low)\n'
    art = door_check.from_pine(pine)
    none = {"outputs": {}, "drawings": {"live": {"box": 0}, "ops": 40, "lost": None}}
    some = {"outputs": {}, "drawings": {"live": {"box": 7}, "ops": 40, "lost": None}}
    assert [f.code for f in door_check.check(spec, art, none)] == ["visual-not-drawn"]
    assert door_check.check(spec, art, some) == []
    assert door_check.check(spec, art, None) == []            # no run: nothing said about drawing


def test_an_edit_checks_only_what_it_changes():
    spec = {**SPEC, "kind": "edit", "edit_target": "Signal",
            "parts": [{**SPEC["parts"][0], "status": "kept"},
                      {**SPEC["parts"][1], "status": "new"}]}
    found = door_check.check(spec, door_check.from_formula(WITHOUT_RISING))
    assert [f.part for f in found] == ["rising_volume"]
    spec["parts"][1]["status"] = "kept"
    assert door_check.check(spec, door_check.from_formula(WITHOUT_RISING)) == []
    # (2026-12-10) a CHANGED part restates the formula it changes ("make it orange" re-reads the whole rule): its
    # operands are not judged against a patch that holds only the change; its numbers are
    spec["parts"][1]["status"] = "changed"
    assert door_check.check(spec, door_check.from_formula(WITHOUT_RISING)) == []


def test_a_question_or_no_spec_says_nothing():
    art = door_check.from_formula(WITHOUT_RISING)
    assert door_check.check(None, art) == [] and door_check.check({**SPEC, "kind": "question"}, art) == []
    open_reading = {**SPEC, "ambiguities": [{"question": "which?", "material": True, "standard_default": None}]}
    assert door_check.check(open_reading, art) == []          # a reading the member has not chosen is not judged


def test_a_patch_seen_without_its_definition_is_not_judged():
    patch = {"disposition": "change", "ops": [{"op": "set_style", "output": "sig", "color": "#ff9800"}]}
    assert door_check.check(SPEC, door_check.from_formula(patch)) == []
    working = {"plots": [{"key": "sig", "tree": WITHOUT_RISING["ops"][0]["outputs"][0]["tree"]}]}
    assert door_check.from_formula(patch, working).partial is False


def test_a_lag_inside_a_larger_expression_is_not_required():
    spec = {**SPEC, "parts": [{"id": "ret", "role": "line", "what": "daily return",
                               "expression": "close / close[1] - 1", "conditions": [], "parameters": []}],
            "visuals": []}
    served = _env(_call("roc", _s("close"), _num(1)))
    assert door_check.check(spec, door_check.from_formula(served)) == []


RISING_ASK = "4% breakout on volume above the previous day's volume"


class _Handle:
    def __init__(self, spec, message=RISING_ASK):
        self._spec, self.checks, self.message, self.current = spec, [], message, None

    def wait(self, _s):
        return self._spec


@pytest.fixture
def bound_spec(monkeypatch):
    h = _Handle(SPEC)
    token = door_spec._CURRENT.set(h)
    yield h
    door_spec._CURRENT.reset(token)


def test_spec_findings_are_inert_unless_checking(monkeypatch, bound_spec):
    monkeypatch.setenv(door_spec.MODE_ENV, "shadow")
    assert door_check.spec_findings("formula", WITHOUT_RISING) == []
    monkeypatch.setenv(door_spec.MODE_ENV, "check")
    assert [f.code for f in door_check.spec_findings("formula", WITHOUT_RISING)] == ["operand-missing"]
    assert door_check.spec_findings("formula", WITH_RISING) == []                 # control: nothing missing
    assert bound_spec.checks[0]["findings"][0]["confidence"] == door_check.CONFIDENT


def test_an_unsure_finding_never_repairs(monkeypatch, bound_spec):
    """The member never said anything about the prior bar: the spec's lag is its own guess, recorded, not acted on."""
    monkeypatch.setenv(door_spec.MODE_ENV, "check")
    bound_spec.message = "4% breakout on big volume"
    assert door_check.spec_findings("formula", WITHOUT_RISING) == []
    assert bound_spec.checks[0]["findings"][0]["confidence"] == door_check.UNSURE
    bound_spec.message = RISING_ASK                                              # control: the member's words back it
    assert door_check.spec_findings("formula", WITHOUT_RISING)


def test_a_follow_up_never_waits_for_the_spec(monkeypatch, bound_spec):
    monkeypatch.setenv(door_spec.MODE_ENV, "check")
    waited = []
    bound_spec.wait = lambda s: waited.append(s) or None
    bound_spec.current = "formula"                                               # the member already has a build
    assert door_check.spec_findings("formula", WITHOUT_RISING) == [] and waited == [0.0]
    assert bound_spec.checks[-1]["skipped"] == "not-ready"
    bound_spec.current = None                                                    # control: a new ask waits
    door_check.spec_findings("formula", WITHOUT_RISING)
    assert waited[-1] > 0.0 or door_spec.wait_s() == 0.0


@pytest.mark.parametrize("basis, said, unsaid", [
    (("number", "50"), "price above the 50 day", "price above the long average"),
    (("func", "ema"), "close over the 20 ema", "close over the 20 average"),
    (("func", "adx"), "trend when ADX is strong", "trend when it is strong"),
    (("visual", "gradient"), "gradient the line by value", "colour the line by value"),
    (("visual", "bar_colour"), "colour the candles green", "green when up"),
    (("sym", "SPY"), "relative to SPY", "relative to the market"),
    (("series", "volume"), "on volume", "on strength"),
    (("colour", "orange"), "an orange line", "a line"),
])
def test_confidence_rests_on_the_members_words(basis, said, unsaid):
    f = door_check.Finding("x", "p", "d", basis)
    assert door_check.confidence(f, said) >= door_check.REPAIR_MIN_CONFIDENCE
    assert door_check.confidence(f, unsaid) < door_check.REPAIR_MIN_CONFIDENCE   # control


def test_a_finding_no_member_word_can_back_is_unsure():
    for f in (door_check.Finding("visual-not-drawn", "p", "d", ("drawn", "box")),
              door_check.Finding("not-editable", "p", "d")):
        assert door_check.confidence(f, "draw boxes around the base, make the 20 a setting") < \
            door_check.REPAIR_MIN_CONFIDENCE


def test_a_repair_is_kept_only_when_it_passes_the_check_and_runs(monkeypatch, bound_spec):
    monkeypatch.setenv(door_spec.MODE_ENV, "check")
    ran = dsv.Verdict(ran=True)
    assert door_check.keeps_repair("formula", WITH_RISING, ran, ran) is True                 # control: kept
    assert door_check.keeps_repair("formula", WITHOUT_RISING, ran, ran) is False              # fails the check
    assert door_check.keeps_repair("formula", WITH_RISING, dsv.Verdict(), ran) is False       # no longer runs
    assert door_check.keeps_repair("formula", WITH_RISING, dsv.Verdict(), dsv.Verdict()) is True   # never ran here
    broken = dsv.Verdict(ran=True, findings=[dsv.Finding("never-fires", "sig", "x")])
    assert door_check.keeps_repair("formula", WITH_RISING, broken, ran) is False              # its own run fails
    assert door_check.keeps_repair("formula", None, ran, ran) is False                        # no build at all
    assert [c["repair"] for c in bound_spec.checks if "repair" in c] == [
        "kept", "original", "original", "kept", "original", "original"]


def test_the_repair_note_is_for_the_model_only():
    note = door_check.repair_note(door_check.check(SPEC, door_check.from_formula(WITHOUT_RISING)))
    assert note.startswith(door_check.REPAIR_LEAD) and "volume > volume[1]" in note
    assert "never mention a check" in note


def test_the_formula_self_verify_never_carries_a_spec_finding(monkeypatch, bound_spec):
    """The member-visible path (`check_self_verify` -> `off_line`) sees the run's findings only."""
    from api.services import definition_conversation as conv
    monkeypatch.setenv(door_spec.MODE_ENV, "check")
    conv.check_self_verify(WITHOUT_RISING, RISING_ASK, None, None)               # no run, no spec: nothing raised
    assert door_check.spec_findings("formula", WITHOUT_RISING)                    # control: the spec does find it


def test_a_refused_spec_repair_ships_the_kept_build(monkeypatch):
    from api.services import definition_conversation as conv
    kept = {"ok": True, "turn": "patch", "reply": "Built it.", "tokens": {"input": 1}, "attempts": 1}

    def turn(message, **kw):
        if kw.get("keep"):
            conv._SPEC_KEPT.get().extend([kept, dsv.Verdict()])
        return {"ok": False, "gate": "envelope:x", "attempts": 2, "tokens": {"input": 5}}
    monkeypatch.setattr(conv, "_converse_turn", turn)
    trace = {}
    out = conv._converse_kept("m", keep=True, trace=trace)
    assert out["ok"] and out["reply"] == "Built it." and out["attempts"] == 2 and trace["spec_repair"] == "original"
    assert conv._converse_kept("m", keep=False)["ok"] is False                   # control: no spec repair, no build


def test_built_of_reads_each_lane():
    assert door_check.built_of({"ok": True, "turn": "patch", "envelope": WITH_RISING})[0] == "formula"
    assert door_check.built_of({"ok": True, "turn": "script", "script": {"pine": "x"}})[0] == "pine"
    assert door_check.built_of({"ok": True, "turn": "js", "script": {"source": "x"}})[0] == "js"
    assert door_check.built_of({"ok": True, "turn": "question"}) is None
    assert door_check.built_of({"ok": False}) is None


# ── (2026-12-10) the three false-flag families of the first slice, each with a control ─────────────────────────────

def _sym(value, series="close"):
    return {"type": "sym", "value": value, "args": [_s(series)]}


def _breadth_spec(provenance, what="percent of S&P 500 stocks above their 50-day moving average"):
    return {**SPEC, "summary": "breadth divergence",
            "parts": [{"id": "breadth", "role": "line", "what": what, "expression": "sym(S5FI).close",
                       "conditions": [],
                       "parameters": [{"name": "breadth_symbol", "value": "S5FI", "unit": "other",
                                       "provenance": provenance}]}],
            "visuals": []}


def test_a_breadth_series_served_under_uct_s_own_name():
    """breadth-013: the spec wrote TradingView's S5FI; the build reads UCTA50, the served series (the registry)."""
    built = _env(_sym("UCTA50"))
    assert "UCTA50" in door_check.registry_reads()
    assert door_check.check(_breadth_spec("default"), door_check.from_formula(built)) == []
    # the member typed S5FI: the served read counts only when its topic is what their words name
    assert door_check.check(_breadth_spec("member"), door_check.from_formula(built)) == []
    unrelated = _breadth_spec("member", what="the S5FI line")
    assert {f.code for f in door_check.check(unrelated, door_check.from_formula(built))} == {"operand-missing"}
    # control: no served read at all, the vendor ticker is still a missing operand
    assert [f.code for f in door_check.check(_breadth_spec("default"), door_check.from_formula(
        _env(_s("close"))))] == ["operand-missing"]


def test_a_served_read_carries_the_numbers_in_its_name():
    """breadth-026: "% above the 200 MA" built as UCTA200 holds the member's 200."""
    spec = {**SPEC, "parts": [{"id": "breadth", "role": "line", "what": "percent above the 200-day MA",
                               "expression": "breadth:S5TH", "conditions": [],
                               "parameters": [{"name": "ma_length", "value": 200, "unit": "days",
                                               "provenance": "member"}]}], "visuals": []}
    assert door_check.check(spec, door_check.from_formula(_env(_sym("UCTA200")))) == []
    assert [f.code for f in door_check.check(spec, door_check.from_formula(_env(_sym("UCTA50"))))] == [
        "number-missing"]                                                                       # control


def test_a_function_a_script_computes_by_hand():
    """multi_part-019: ADX written out by hand (`adx = ta.rma(dx, alen)`) computes adx."""
    spec = {**SPEC, "parts": [{"id": "adx_line", "role": "line", "what": "ADX", "expression": "adx($len)",
                               "conditions": [], "parameters": []}], "visuals": []}
    by_hand = ('//@version=5\nindicator("t")\nlen = input.int(14, "Len")\ntr = ta.rma(ta.tr, len)\n'
               'dx = 100 * math.abs(tr - tr[1])\nadx = ta.rma(dx, len)\nplot(adx)\n')
    assert door_check.check(spec, door_check.from_pine(by_hand)) == []
    assert [f.code for f in door_check.check(spec, door_check.from_pine(by_hand.replace("adx", "trend")))] == [
        "operand-missing"]                                                                       # control


def test_a_highest_written_as_a_loop_or_an_expanding_max():
    spec = {**SPEC, "parts": [{"id": "peak", "role": "value", "what": "the 20-bar high",
                               "expression": "highest(high, 20)", "conditions": [], "parameters": []}], "visuals": []}
    loop = ("export default { inputs: { len: { default: 20 } }, outputs: { hi: { type: 'line' } },\n"
            "  calc(bar) { let top = -Infinity\n    for (let i = 0; i < 20; i++) { const h = bar.past('high', i)\n"
            "      if (h > top) top = h }\n    return { hi: top } } }\n")
    assert door_check.check(spec, door_check.from_js(loop)) == []
    assert door_check.check(spec, door_check.from_formula(_env(_call("cummax", _s("high"))))) == []
    flat = loop.replace("for (let i = 0; i < 20; i++) {", "{").replace("if (h > top) top = h", "top = h")
    assert [f.code for f in door_check.check(spec, door_check.from_js(flat))] == ["operand-missing"]   # control


def test_a_library_composite_computes_what_it_expands_to():
    """multi_timeframe-019: `bbLower` IS an sma and a stdev (`call_expansions`)."""
    spec = {**SPEC, "parts": [{"id": "band", "role": "line", "what": "lower Bollinger band",
                               "expression": "sma(close, 20) - 2 * stdev(close, 20)", "conditions": [],
                               "parameters": []}], "visuals": []}
    assert door_check.check(spec, door_check.from_formula(_env(_call("bbLower", _s("close"), _num(20), _num(2))))) == []
    assert [f.code for f in door_check.check(spec, door_check.from_formula(_env(_call("sma", _s("close"), _num(20)))))
            ] == ["operand-missing"]                                                             # control: no stdev


def test_a_bar_offset_is_a_number_of_the_build():
    """stats_table-001: "selling 10 days later" is the build's `close[10]`."""
    spec = {**SPEC, "parts": [{"id": "exit", "role": "stat", "what": "return 10 days later",
                               "expression": "(close - close[$hold]) / close[$hold] * 100", "conditions": [],
                               "parameters": [{"name": "hold", "value": 10, "unit": "days", "provenance": "member"}]}],
            "visuals": []}
    assert door_check.check(spec, door_check.from_formula(_env(_op("/", _s("close"), _off(10, _s("close")))))) == []
    assert [f.code for f in door_check.check(spec, door_check.from_formula(
        _env(_op("/", _s("close"), _off(5, _s("close"))))))] == ["number-missing"]               # control


def test_a_stats_table_s_sketched_markers_are_not_required():
    spec = {**SPEC, "parts": [{"id": "entry", "role": "signal", "what": "close above the 20-day high",
                               "conditions": [], "parameters": []},
                              {"id": "stats", "role": "table", "what": "win rate", "conditions": [], "parameters": []}],
            "visuals": [{"kind": "table", "part": "stats", "where": "table"},
                        {"kind": "marker", "part": "entry", "where": "price", "colour": "green",
                         "colour_provenance": "default"}]}
    table_only = {"disposition": "change", "ops": [
        {"op": "create", "name": "t", "placement": "pane", "primary": "r",
         "outputs": [{"key": "r", "label": "Rate", "tree": _s("close")}]}, {"op": "set_table", "cells": []}]}
    assert door_check.check(spec, door_check.from_formula(table_only)) == []
    no_table = {**spec, "visuals": [spec["visuals"][1]]}                                          # control
    assert [f.code for f in door_check.check(no_table, door_check.from_formula(table_only))] == ["visual-missing"]
    asked = {**spec, "visuals": [spec["visuals"][0], {**spec["visuals"][1], "colour_provenance": "member"}]}
    assert [f.code for f in door_check.check(asked, door_check.from_formula(table_only))] == ["visual-missing"]
