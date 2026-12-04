"""CHECKED SMOOTHING RECIPES (2026-12-03): five names that lived only in the name catalogue are checked library entries.

Each of these names FIXES a computation a model often gets wrong from memory: a smoothing kind (Bill Williams' SMMA is
Wilder's average, never an EMA; Ehlers' SuperSmoother is a two-pole filter of the two-bar average), or an exact
formula (Elder's Impulse is EMAs throughout; the Market Facilitation Index is the bare range over volume). Until today nothing held a build of them: the catalogue has names and
no formulas. Twiggs Money Flow (#3809) showed the cost: its build swapped Wilder's smoothing for an EMA.

Held here, per entry:
  * the entry is in the library with its originator's settings and its published smoothing;
  * the member's words reach it;
  * its checked formula passes `check_named`, and ONE lookalike (the mistake a model makes) is refused by the named gate,
    with the checked formula as the repair;
  * (library-wide) every setting sits in few enough places for the window's Inputs control to move it in ONE patch.
The values themselves are `tests/test_named_indicators_values.py` (references in `tests/named_indicators_values_sweep.py`).
No paid calls.
"""
from __future__ import annotations

import copy
import json
import pathlib

import pytest

from api.services import named_indicators as ni
from api.services import definition_conversation as dc
from tests.test_door_variety_rule_classes_dec2 import N, S, create, marker, op, patch, refused_by
from api.services import door_member_spec
from api.services import ast_interpret
from tests.test_house_indicators_values import _walk
from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "AAPL", "tf": "D"}
NEW = ("super_smoother", "elder_impulse_system", "williams_alligator", "gator_oscillator", "market_facilitation_index")


def _replace(tree, find, put):
    """A copy of ``tree`` with every subtree equal to ``find`` replaced by ``put``."""
    if tree == find:
        return copy.deepcopy(put)
    if isinstance(tree, dict) and tree.get("args"):
        return {**tree, "args": [_replace(a, find, put) for a in tree["args"]]}
    return tree


def _rename(tree, old, new, when=lambda node: True):
    """A copy of ``tree`` with every call named ``old`` (that ``when`` accepts) renamed ``new``."""
    if not isinstance(tree, dict):
        return tree
    out = {**tree}
    if tree.get("type") == "call" and tree.get("name") == old and when(tree):
        out["name"] = new
    if tree.get("args"):
        out["args"] = [_rename(a, old, new, when) for a in tree["args"]]
    return out


def _names(tree):
    found = set()
    if isinstance(tree, dict):
        if tree.get("type") == "call":
            found.add(tree["name"])
        for a in tree.get("args") or []:
            found |= _names(a)
    return found


def _out(entry_id, key):
    return next(o for o in ni.entry(entry_id)["outputs"] if o["key"] == key)


def _lookalike(entry_id):
    """(key, label, tree): the build a model makes from memory, one detail off the originator's."""
    if entry_id == "super_smoother":
        # the two-pole coefficients right, fed the close instead of the average of this close and the last
        o = _out(entry_id, "filter")
        two_bar = op("+", S("close"), {"type": "offset", "value": 1, "args": [S("close")]})
        return "filter", "Super Smoother", _replace(o["tree"], two_bar, op("+", S("close"), S("close")))
    if entry_id == "elder_impulse_system":
        # the trend read off a 13-bar SIMPLE average
        o = _out(entry_id, "green")
        return "green", "Impulse green", _rename(o["tree"], "ema", "sma", lambda n: n["args"][1].get("value") == 13)
    if entry_id == "williams_alligator":
        # the SMMA written as an EMA (alpha 2 / (n + 1) where Williams' is 1 / n)
        o = _out(entry_id, "jaw")
        return "jaw", "Jaw", _rename(o["tree"], "rma", "ema")
    if entry_id == "gator_oscillator":
        o = _out(entry_id, "upper")
        return "upper", "Upper (jaw - teeth)", _rename(o["tree"], "rma", "sma")
    if entry_id == "market_facilitation_index":
        # a platform's scaling multiplied in: the named line holds the formula inside something else
        o = _out(entry_id, "mfi")
        return "mfi", "Market Facilitation Index", op("*", o["tree"], N(100000000))
    raise KeyError(entry_id)


# ═══ 1. the entries ══════════════════════════════════════════════════════════

def test_each_is_a_checked_entry_with_its_originators_settings():
    want = {"super_smoother": {"length": 10},
            "elder_impulse_system": {"ema_length": 13, "fast": 12, "slow": 26, "signal": 9},
            "williams_alligator": {"jaw_length": 13, "jaw_shift": 8, "teeth_length": 8, "teeth_shift": 5,
                                   "lips_length": 5, "lips_shift": 3},
            "gator_oscillator": {"jaw_length": 13, "jaw_shift": 8, "teeth_length": 8, "teeth_shift": 5,
                                 "lips_length": 5, "lips_shift": 3},
            "market_facilitation_index": {}}
    for entry_id in NEW:
        e = ni.entry(entry_id)
        assert e is not None and e in ni.entries() and ni.passes(e), entry_id
        assert ni.defaults(e) == want[entry_id], entry_id
        assert e["evidence"]["published"]["by"] and e["evidence"]["capture"] is None, entry_id


def test_the_smoothing_each_fixes_is_the_published_one():
    # Williams' SMMA is Wilder's average: every Alligator / Gator line is rma, never ema or sma
    for entry_id in ("williams_alligator", "gator_oscillator"):
        for o in ni.entry(entry_id)["outputs"]:
            assert _names(o["tree"]) & {"rma"} and not _names(o["tree"]) & {"ema", "sma", "wma"}, (entry_id, o["key"])
    # Elder's Impulse: EMAs throughout (the trend, MACD and its signal)
    for o in ni.entry("elder_impulse_system")["outputs"]:
        assert "ema" in _names(o["tree"]) and not _names(o["tree"]) & {"sma", "rma", "wma", "macd"}, o["key"]
    # the SuperSmoother: two linked running values, Ehlers' constants
    ssf = _out("super_smoother", "filter")["formula"]
    assert ssf.startswith("accum2(") and "-1.414 * 3.14159 / {length}" in ssf and "(close + close[1]) / 2" in ssf
    assert _out("market_facilitation_index", "mfi")["formula"] == "(high - low) / volume"


@pytest.mark.parametrize("words,entry_id", [
    ("add the ehlers super smoother, period 10", "super_smoother"),
    ("color bars with the elder impulse system", "elder_impulse_system"),
    ("add the williams alligator", "williams_alligator"),
    ("show the gator oscillator below", "gator_oscillator"),
    ("plot the market facilitation index", "market_facilitation_index"),
])
def test_the_words_reach_the_entry(conv, words, entry_id):
    r = conv.understand_turn(words, CHART)
    assert r["refusal"] is None and [x["id"] for x in r["named"]] == [entry_id], r


# ═══ 2. check_named holds each one ═══════════════════════════════════════════

@pytest.mark.parametrize("entry_id", NEW)
def test_the_checked_formula_is_accepted(conv, entry_id):
    e = ni.entry(entry_id)
    outputs = [{"key": o["key"], "label": o["label"], "tree": o["tree"]} for o in e["outputs"]]
    conv.check_named(patch(create(outputs, placement="pane" if e["placement"] == "pane" else "price")), None, [e])


@pytest.mark.parametrize("entry_id", NEW)
def test_the_lookalike_is_refused_with_the_checked_formula_as_the_repair(conv, entry_id):
    e = ni.entry(entry_id)
    key, label, tree = _lookalike(entry_id)
    assert tree != _out(entry_id, key)["tree"], "the lookalike must differ from the checked tree"
    with pytest.raises(conv._Refused) as caught:
        conv.check_named(patch(create([{"key": key, "label": label, "tree": tree}],
                                      placement="pane" if e["placement"] == "pane" else "price")), None, [e])
    assert caught.value.gate == conv.NAMED_GATE
    repair = caught.value.detail
    assert e["name"] in repair and ni.formula_at(_out(entry_id, key)["formula"], ni.defaults(e)) in repair, repair


def test_CONTROL_another_number_the_member_asked_for_is_still_the_formula(conv):
    """Only a declared parameter may differ: the Alligator at the member's own lengths and shifts is held."""
    e = ni.entry("williams_alligator")
    values = {"jaw_length": 21, "jaw_shift": 13, "teeth_length": 13, "teeth_shift": 8, "lips_length": 8, "lips_shift": 5}
    outputs = [{"key": o["key"], "label": o["label"], "tree": ni.tree_at(o, values)} for o in e["outputs"]]
    conv.check_named(patch(create(outputs)), None, [e])


def test_the_alligators_three_lines_are_one_shape_so_one_alone_is_no_alligator():
    """Jaw, teeth and lips are each a shifted Wilder average of the midpoint: the ribbon rule (Guppy's) reads them as
    the Alligator only together, so a lone shifted SMMA is never handed the Alligator's name."""
    e = ni.entry("williams_alligator")
    assert ni.twin_keys(e) == {"jaw", "teeth", "lips"}
    trees = [o["tree"] for o in e["outputs"]]
    assert ni.held(trees[:1], e) == [] and ni.ribbon_whole(trees, e)


def test_every_library_setting_sits_in_few_enough_places_for_one_patch():
    """The window moves a library setting with ONE patch, one `set_slot` per place the number sits, and a patch holds at
    most the contract's maxOps edits (patchSchema.json). A setting in more places could not be moved from its Inputs
    control at all (a FRAMA written with Ehlers' held dimension needed its length in 16 places)."""
    root = pathlib.Path(__file__).resolve().parents[1]
    schema = json.loads((root / "app/src/components/chart/builder/authoring/patchSchema.json").read_text(encoding="utf-8"))
    cap = schema["x-uct-limits"]["maxOps"]
    over = [(e["id"], p["key"], n) for e in ni.entries() for p in e["params"]
            if (n := sum(len(o["sites"].get(p["key"], [])) for o in e["outputs"])) > cap]
    assert over == [], over


def test_every_library_entry_built_whole_passes_the_yes_no_gate():
    """(#3816) The yes/no gate resolves output keys to their trees: each entry is built WHOLE here, every output under its
    own key and label, and every yes/no output also marked (what the door builds for a named indicator). None is refused."""
    for e in ni.entries():
        outputs = [{"key": o["key"], "label": o["label"], "tree": o["tree"]} for o in e["outputs"]]
        marks = [marker(o["key"]) for o in e["outputs"] if o["type"] == "condition"]
        got = refused_by(dc.check_yes_no_conditions,
                         patch(create(outputs, placement="pane" if e["placement"] == "pane" else "price"), *marks))
        assert got is None, (e["id"], got and got.detail)



# ═══ 3. (review of #3817) a variant the member asks for BY NAME is built, as theirs ═════════════════════════════════

#: each request names one checked entry AND changes one component of it: (words, entry, the component)
VARIANTS = [
    ("alligator but with EMAs", "williams_alligator",
     {"kind": {"from": "rma", "to": "ema", "settings": ["jaw_length", "teeth_length", "lips_length"]}}),
    ("williams alligator using EMA instead of SMMA", "williams_alligator",
     {"kind": {"from": "rma", "to": "ema", "settings": ["jaw_length", "teeth_length", "lips_length"]}}),
    ("gator oscillator using sma", "gator_oscillator",
     {"kind": {"from": "rma", "to": "sma", "settings": ["jaw_length", "teeth_length", "lips_length"]}}),
    ("ehlers super smoother of hl2 period 10", "super_smoother", {"source": {"from": "close", "to": "hl2"}}),
    ("elder impulse system using sma 13", "elder_impulse_system", {"kind": {"from": "ema", "to": "sma", "length": 13}}),
    ("market facilitation index times 100000", "market_facilitation_index", {"scale": 100000}),
]


def _placement(e):
    return "pane" if e["placement"] == "pane" else "price"


def _whole(e):
    return [{"key": o["key"], "label": o["label"], "tree": o["tree"]} for o in e["outputs"]]


@pytest.mark.parametrize("words,entry_id,spec", VARIANTS, ids=[f"{v[1]}-{i}" for i, v in enumerate(VARIANTS)])
def test_VARIANT_the_words_reach_the_members_variant_of_the_entry(conv, words, entry_id, spec):
    r = conv.understand_turn(words, CHART)
    assert r["refusal"] is None and [e["id"] for e in r["named"]] == [entry_id], r
    (v,) = r["named"]
    assert v["variant"]["spec"] == spec and r["variants"][0]["spec"] == spec
    assert v["name"] != ni.entry(entry_id)["name"] and v["name"].endswith(" variant)")
    # the assistant is handed THE VARIANT's trees, with the rule that it is the member's own
    (term,) = [t for t in r["notes"]["matched_terms"] if t.get("entry") == entry_id]
    assert term["rule"] == door_member_spec.VARIANT_RULE and term["named_indicator"] == v["name"]
    assert [o["tree"] for o in term["outputs"]] == [o["tree"] for o in v["outputs"]]


@pytest.mark.parametrize("words,entry_id,spec", VARIANTS, ids=[f"{v[1]}-{i}" for i, v in enumerate(VARIANTS)])
def test_VARIANT_is_accepted_and_said_as_the_members_own_never_as_uct_checked(conv, words, entry_id, spec):
    r = conv.understand_turn(words, CHART)
    (v,) = r["named"]
    built = patch(create(_whole(v), placement=_placement(v), name=v["name"]))
    conv.check_named(built, None, r["named"])
    notes = conv.named_notes(built, None, r["named"])
    assert notes and all(n["text"].startswith(f"Built as your variant of {ni.entry(entry_id)['name']}") for n in notes)
    assert all("not UCT's checked formula" in n["text"] and "Built to UCT's checked formula" not in n["text"]
               for n in notes)


@pytest.mark.parametrize("words,entry_id,spec", VARIANTS, ids=[f"{v[1]}-{i}" for i, v in enumerate(VARIANTS)])
def test_VARIANT_ALLOWS_never_demands_the_checked_formula_still_passes_and_is_said_as_checked(conv, words, entry_id, spec):
    """(re-review of #3817) A variant read from the words ALLOWS the variant build; UCT's checked formula always passes
    too, and is then said as UCT's checked formula (the variant's name and note only for a build that differs)."""
    r = conv.understand_turn(words, CHART)
    e = ni.entry(entry_id)
    built = patch(create(_whole(e), placement=_placement(e)))
    conv.check_named(built, None, r["named"])
    notes = conv.named_notes(built, None, r["named"])
    assert notes and all(n["text"].startswith("Built to UCT's checked formula") for n in notes), notes


def test_VARIANT_a_change_the_member_did_not_ask_for_is_still_refused(conv):
    """The EMA Alligator, with its source ALSO moved to the close: one component was asked, two changed."""
    r = conv.understand_turn("williams alligator using EMA instead of SMMA", CHART)
    (v,) = r["named"]
    hl2 = op("/", op("+", S("high"), S("low")), N(2))
    off = [{**o, "tree": _replace(o["tree"], hl2, S("close"))} for o in _whole(v)]
    with pytest.raises(conv._Refused) as caught:
        conv.check_named(patch(create(off)), None, r["named"])
    assert caught.value.gate == conv.NAMED_GATE and "ema((high + low) / 2" in caught.value.detail
    assert "UCT's checked formula for Williams Alligator is accepted as well" in caught.value.detail


#: (re-review of #3817, V1-V5) ordinary words that are NO variant: under each, the checked build passes
NOT_VARIANTS = [
    "add the williams alligator",                        # no component named: UCT's checked formula, exactly
    "awesome oscillator with ema 9 signal",              # an average the member ADDS beside it is no variant
    "awesome oscillator with an ema signal line",
    "williams alligator with an ema signal line",        # (one average role: without the signal rule, a variant)
    "elder impulse system using sma 50",                 # a length none of its averages has changes nothing
    "chandelier exit 22 x 3",                            # V1: "A x B" is two settings, never a scale
    "atr trailing stop 14 x 2",
    "squeeze momentum 20 x 2",
    "alligator 13 x 8, 8 x 5, 5 x 3",
    "chandelier exit with atr 22 times 3",               # V1: "times" not beside the name (and a multiplier setting)
    "williams alligator, alert me on close",             # V2: an alert on the close is no source
    "alligator on the high timeframe",                   # V2: a timeframe word is no source
    "add the alligator on the 4h chart from the open",
    "stochastic rsi on the 1h from the open",
    "elder impulse with simple settings",                # V3: "simple" names an average only before one
    "add the alligator with weighted colors",
    "alligator with an ema 13 on the chart",             # V4: an average added on the chart
]


@pytest.mark.parametrize("words", NOT_VARIANTS)
def test_CONTROL_words_that_change_no_component_leave_the_checked_entry_and_it_passes(conv, words):
    r = conv.understand_turn(words, CHART)
    assert r["refusal"] is None and r["named"] and not any(e.get("variant") for e in r["named"]), r
    assert "variants" not in r
    for e in r["named"]:
        conv.check_named(patch(create(_whole(e), placement=_placement(e))), None, [e])


def test_CONTROL_impulse_macd_is_not_the_elder_impulse_system(conv):
    r = conv.understand_turn("add the impulse macd", CHART)
    assert "elder_impulse_system" not in [e["id"] for e in r.get("named") or []]


@pytest.mark.parametrize("words,entry_id,spec", VARIANTS, ids=[f"{v[1]}-{i}" for i, v in enumerate(VARIANTS)])
def test_AT_THE_DOOR_the_variant_is_built_in_one_call(conv, clean_env, model, words, entry_id, spec):
    v = door_member_spec.variant_entry(ni.entry(entry_id), spec)
    client = model([emits(env(0, [create(_whole(v), placement=_placement(v), name=v["name"])],
                              reply=f"Built your {v['name']}."))])
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 1, r.get("reason")
    texts = [a["text"] for a in r["envelope"]["assumptions"]]
    assert any(t.startswith("Built as your variant of") for t in texts), texts


# ═══ 4. (review of #3817) F1 warm-up, F2 bare names, F3 lines bound by name, B2 no shift ═══════════════════════════

def test_F1_blue_is_never_true_before_the_histogram_has_a_value():
    """Blue is the product of the two changes at or below 0: false while either change is still blank (the MACD
    histogram needs 26 + 9 - 1 bars, its change one more), where 'neither green nor red' read true from bar 0."""
    blue = _out("elder_impulse_system", "blue")["tree"]
    got = ast_interpret.interpret(blue, _walk(11, n=300))
    true = [i for i, v in enumerate(got) if v in (True, 1.0)]
    assert true and true[0] >= 34, true[:5]
    assert any(v in (False, 0.0) for v in got[34:])


@pytest.mark.parametrize("words,entry_id", [
    ("add the alligator", "williams_alligator"),
    ("alligator with jaw 21", "williams_alligator"),
    ("alligator with no shift", "williams_alligator"),
    ("add the gator", "gator_oscillator"),
])
def test_F2_the_bare_names_reach_the_entries(conv, words, entry_id):
    r = conv.understand_turn(words, CHART)
    assert r["refusal"] is None and [e["id"] for e in r["named"]] == [entry_id], r


def test_F2_gator_is_a_whole_word_never_part_of_another():
    from api.services import named_indicators
    spelt = [a for a, _i in named_indicators.phrases()]
    assert "gator" in spelt and "alligator" in spelt
    # (whole words only: "navigator", "aggregator", "alligators' teeth" never read as the Gator)
    for words in ("show the aggregator line", "navigator style chart"):
        assert "gator_oscillator" not in [t.get("name") for t in conv_terms(words)]


def conv_terms(words):
    from api.services import definition_conversation as dc_
    return dc_.understand_turn(words, CHART).get("terms") or []


def test_F3_the_alligators_lines_are_bound_by_their_keys_in_any_order(conv):
    """Built lips, teeth, jaw (the reverse of the entry's order), each line keyed for what it is: the read-back says each
    line's own numbers (the order rule bound the lips as the jaw)."""
    e = ni.entry("williams_alligator")
    values = {"jaw_length": 21, "jaw_shift": 13, "teeth_length": 13, "teeth_shift": 8, "lips_length": 8, "lips_shift": 5}
    lines = [{"key": o["key"], "label": o["label"], "tree": ni.tree_at(o, values)} for o in reversed(e["outputs"])]
    (note,) = conv.named_notes(patch(create(lines)), None, [e])
    assert "jaw length 21, jaw shift 13, teeth length 13, teeth shift 8, lips length 8, lips shift 5" in note["text"]
    trees = [x["tree"] for x in lines]
    assert ni.ribbon_lines(trees, e, (), [x["key"] for x in lines]) == ["lips", "teeth", "jaw"]
    # CONTROL: unnamed lines fall back to the order rule
    assert ni.ribbon_lines(trees, e) == ["jaw", "teeth", "lips"]


def test_B2_no_shift_is_a_shift_of_zero_and_is_the_checked_formula(conv):
    e = ni.entry("williams_alligator")
    assert all(p["min"] == 0 for p in e["params"] if p["key"].endswith("_shift"))
    flat = {"jaw_shift": 0, "teeth_shift": 0, "lips_shift": 0}
    lines = [{"key": o["key"], "label": o["label"], "tree": ni.tree_at(o, flat)} for o in e["outputs"]]
    conv.check_named(patch(create(lines)), None, [e])



# ═══ 5. (re-review 2 of #3817) ONE formula per build; the checked one is preferred; the Gator's lower line ═══════════

def _mixed(words, entry_id, take_variant):
    """A build with some lines of the member's variant and the others of UCT's checked formula."""
    v = conv_named(words)[0]
    e = ni.entry(entry_id)
    lines = []
    for vo, eo in zip(v["outputs"], e["outputs"]):
        o = vo if eo["key"] in take_variant else eo
        lines.append({"key": o["key"], "label": o["label"], "tree": o["tree"]})
    return v, lines


def conv_named(words):
    from api.services import definition_conversation as dc_
    return dc_.understand_turn(words, CHART)["named"]


@pytest.mark.parametrize("words,entry_id,take", [
    ("elder impulse system using sma", "elder_impulse_system", {"green"}),       # green on SMA 13, red / blue on EMA 13
    ("gator oscillator using sma", "gator_oscillator", {"upper"}),               # upper on SMA, lower on RMA
])
def test_R1_a_build_mixing_the_variant_and_the_checked_formula_is_refused(conv, words, entry_id, take):
    v, lines = _mixed(words, entry_id, take)
    with pytest.raises(conv._Refused) as caught:
        conv.check_named(patch(create(lines, placement=_placement(v))), None, [v])
    assert caught.value.gate == conv.NAMED_GATE and "never some of each" in caught.value.detail
    # CONTROL: all lines of either one pass
    conv.check_named(patch(create(_whole(v), placement=_placement(v))), None, [v])
    conv.check_named(patch(create(_whole(ni.entry(entry_id)), placement=_placement(v))), None, [v])


@pytest.mark.parametrize("words,entry_id", [
    ("williams alligator using ema 8", "williams_alligator"),                    # the variant changes the teeth only
    ("gator oscillator using sma 5", "gator_oscillator"),                        # the variant changes the lips only
    ("the alligator line times 3 using ema 8", "williams_alligator"),
])
def test_R2_a_fully_checked_build_is_said_as_uct_checked_on_every_line(conv, words, entry_id):
    named = conv_named(words)
    assert named and named[0].get("variant"), named
    e = ni.entry(entry_id)
    built = patch(create(_whole(e), placement=_placement(e)))
    conv.check_named(built, None, named)
    notes = conv.named_notes(built, None, named)
    assert notes and all(n["text"].startswith("Built to UCT's checked formula") for n in notes), notes
    chosen, _problem = conv.chosen_alternative(named[0], built, None, [])
    assert chosen is ni.entry(entry_id)


def test_R3_the_checked_gators_lower_line_is_said_with_teeth_and_lips(conv):
    e = ni.entry("gator_oscillator")
    notes = conv.named_notes(patch(create(_whole(e), placement="pane")), None, [e])
    lower = next(n["text"] for n in notes if n["output"] == "lower")
    assert "teeth length 8, teeth shift 5, lips length 5, lips shift 3" in lower and "jaw" not in lower, notes


def test_R4_a_scale_written_before_the_line_is_the_same_variant(conv):
    named = conv_named("market facilitation index times 100000")
    e = ni.entry("market_facilitation_index")
    line = op("*", N(100000), e["outputs"][0]["tree"])
    built = patch(create([{"key": "mfi", "label": "Market Facilitation Index", "tree": line}], placement="pane"))
    conv.check_named(built, None, named)
    (note,) = conv.named_notes(built, None, named)
    assert note["text"].startswith("Built as your variant of Market Facilitation Index"), note


def test_R2_a_line_both_formulas_share_is_said_as_uct_checked(conv):
    """Under "gator oscillator using sma 5" the variant changes the lower line only: an upper line alone is BOTH the
    checked formula and the variant, and it is said as UCT's checked one (the checked entry is preferred)."""
    named = conv_named("gator oscillator using sma 5")
    e = ni.entry("gator_oscillator")
    upper = next(o for o in e["outputs"] if o["key"] == "upper")
    built = patch(create([{"key": "upper", "label": upper["label"], "tree": upper["tree"]}], placement="pane"))
    conv.check_named(built, None, named)
    (note,) = conv.named_notes(built, None, named)
    assert note["text"].startswith("Built to UCT's checked formula"), note


# ═══ 6. (door follow-ups 2026-12-03) part of the Alligator; the Super Smoother's longer periods ══════════════════════

def _alligator_lines(keys, named=True, values=None):
    e = ni.entry("williams_alligator")
    out = {o["key"]: o for o in e["outputs"]}
    return [{"key": k if named else f"line{i}", "label": out[k]["label"] if named else f"Line {i}",
             "tree": ni.tree_at(out[k], values or {})} for i, k in enumerate(keys)]


def _alligator_named(words):
    """The Alligator as the turn hands it on: with the lines the member's words asked for (`lines_asked`)."""
    (e,) = [x for x in conv_named(words) if x["id"] == "williams_alligator"]
    return e


def _alligator_view(keys):
    from tests.test_p2_truth_server import view
    lines = _alligator_lines(keys)
    return view(2, [{"key": x["key"], "label": {"untrusted_text": x["label"]}, "tree": x["tree"]} for x in lines],
                name="Williams Alligator")


@pytest.mark.parametrize("words,keys,said", [
    ("add the williams alligator, just the jaw and teeth lines", ("jaw", "teeth"), "Only its Jaw and Teeth lines are drawn."),
    ("williams alligator, only the teeth line", ("teeth",), "Only its Teeth line is drawn."),
    ("alligator with only the lips and the jaw", ("lips", "jaw"), "Only its Jaw and Lips lines are drawn."),
    ("williams alligator, just the lips", ("lips",), "Only its Lips line is drawn."),
    ("williams alligator without the lips", ("jaw", "teeth"), "Only its Jaw and Teeth lines are drawn."),
])
def test_FOLLOWUP_part_of_the_alligator_the_member_asked_for_is_built_and_said_as_part(conv, words, keys, said):
    """"Just the jaw and teeth": the member's words name the lines, and each line keyed for one of them IS that line,
    held to its checked formula; the read-back says which lines are drawn (never the whole indicator)."""
    e = _alligator_named(words)
    assert sorted(e["lines_asked"]) == sorted(keys)
    built = patch(create(_alligator_lines(keys)))
    conv.check_named(built, None, [e])
    conv.check_named_lines_exact(built, None, [e])
    (note,) = conv.named_notes(built, None, [e])
    assert note["text"].startswith("Built to UCT's checked formula for Williams Alligator") and note["text"].endswith(said)
    assert len(note["text"]) <= ni.SENTENCE_MAX
    # THE FINDING: the same lines held without their keys, or without the words asking for them, are no Alligator
    lines = _alligator_lines(keys)
    trees, names = [x["tree"] for x in lines], [x["key"] for x in lines]
    assert ni.held(trees, e) == [] and ni.held(trees, e, (), names) == []
    assert ni.held(trees, e, (), names, e["lines_asked"])


def test_FOLLOWUP_REVIEW_B3_the_whole_alligator_asked_for_is_never_one_line(conv):
    """(review of #3833, B3) One line keyed `jaw` for "add the Williams Alligator" is refused, and the repair asks for
    every line: the member named the whole indicator."""
    e = _alligator_named("add the Williams Alligator")
    assert "lines_asked" not in e
    with pytest.raises(conv._Refused) as caught:
        conv.check_named(patch(create(_alligator_lines(("jaw",)))), None, [e])
    assert caught.value.gate == conv.NAMED_GATE
    assert "build every one of its lines ('jaw', 'teeth', 'lips')" in caught.value.detail
    with pytest.raises(conv._Refused):
        conv.check_named_lines_exact(patch(create(_alligator_lines(("jaw",)))), None, [e])
    # a line asked for by a SETTING is no line asked for alone ("jaw 21" changes the jaw's length)
    assert "lines_asked" not in _alligator_named("add the williams alligator with jaw 21")
    # CONTROL: the whole Alligator still passes and is said as before
    conv.check_named(patch(create(_alligator_lines(("jaw", "teeth", "lips")))), None, [e])
    (note,) = conv.named_notes(patch(create(_alligator_lines(("jaw", "teeth", "lips")))), None, [e])
    assert "Only its" not in note["text"]


@pytest.mark.parametrize("words,built", [
    ("add the williams alligator with the jaw at 21", ("jaw",)),                       # a setting
    ("add the williams alligator with a jaw length of 21", ("jaw",)),
    ("add the williams alligator and alert when the lips cross the jaw", ("jaw", "lips")),   # a condition
    ("add the williams alligator (jaw, teeth and lips)", ("jaw",)),                    # a list of every line
    ("add the williams alligator, only the jaw, teeth and lips", ("jaw",)),            # "only" every line: the whole
    # (final review of #3833) a cue before a line's SETTING or LOOK leaves no line out
    ("add the williams alligator with no jaw shift", ("teeth", "lips")),
    ("williams alligator, hide the jaw label", ("teeth", "lips")),
    ("williams alligator, without jaw shift", ("teeth", "lips")),
    ("williams alligator but no teeth color change", ("jaw", "lips")),
])
def test_FOLLOWUP_REREVIEW_B3_a_line_named_without_a_restricting_cue_asks_for_nothing_alone(conv, words, built):
    """(re-review of #3833, B3) A line counts as asked for alone ONLY right after "only / just" (or before "only"), or
    as the rest after "without / except / no / hide / minus". Named in a setting, a condition or a list of every line,
    the member still asked for the whole Alligator: the part is refused, and the repair asks for every line."""
    e = _alligator_named(words)
    assert "lines_asked" not in e
    with pytest.raises(conv._Refused) as caught:
        conv.check_named(patch(create(_alligator_lines(built))), None, [e])
    assert "build every one of its lines ('jaw', 'teeth', 'lips')" in caught.value.detail


def test_FOLLOWUP_REREVIEW_B3_guppys_short_term_emas_only_is_part_of_it(conv):
    (e,) = [x for x in conv_named("add the guppy multiple moving average, only the short-term EMAs")
            if x["id"] == "guppy_multiple_moving_average"]
    shorts = [o for o in e["outputs"] if o["key"].startswith("short")]
    assert e["lines_asked"] == [o["key"] for o in shorts]
    built = patch(create([{"key": o["key"], "label": o["label"], "tree": o["tree"]} for o in shorts]))
    conv.check_named(built, None, [e])
    (note,) = conv.named_notes(built, None, [e])
    assert note["text"].endswith("Only its Short-term EMA 1, Short-term EMA 2, Short-term EMA 3, Short-term EMA 4, "
                                 "Short-term EMA 5 and Short-term EMA 6 lines are drawn."), note
    # CONTROL: the same six lines for the whole name are refused
    (whole,) = [x for x in conv_named("add the guppy multiple moving average")
                if x["id"] == "guppy_multiple_moving_average"]
    with pytest.raises(conv._Refused):
        conv.check_named(built, None, [whole])


def test_FOLLOWUP_REVIEW_B2_the_read_back_counts_the_lines_already_on_the_chart(conv):
    """(review of #3833, B2) With the whole Alligator on the chart, an edit of the jaw to length 21 still draws all three
    (no "Only its Jaw line"); with only the jaw on the chart, adding the teeth draws the jaw AND the teeth."""
    whole = _alligator_view(("jaw", "teeth", "lips"))
    e = _alligator_named("make the alligator's jaw length 21")
    jaw21 = {"op": "set_output_tree", "output": "jaw",
             "tree": ni.tree_at(next(o for o in ni.entry("williams_alligator")["outputs"] if o["key"] == "jaw"),
                                {"jaw_length": 21})}
    edit = patch(jaw21)
    (note,) = conv.named_notes(edit, whole, [e])
    assert "jaw length 21" in note["text"] and "Only its" not in note["text"], note
    jaw_only = _alligator_view(("jaw",))
    e = _alligator_named("only the alligator's jaw and teeth lines, add the teeth")
    (teeth,) = _alligator_lines(("teeth",))
    add = patch({"op": "add_output", **teeth})
    conv.check_named(add, jaw_only, [e])
    (note,) = conv.named_notes(add, jaw_only, [e])
    assert note["text"].endswith("Only its Jaw and Teeth lines are drawn."), note
    # ... and a line taken away is not counted
    gone = patch({"op": "remove_output", "output": "lips"}, jaw21)
    (note,) = conv.named_notes(gone, whole, [e])
    assert note["text"].endswith("Only its Jaw and Teeth lines are drawn."), note


def test_FOLLOWUP_CONTROL_part_of_the_alligator_unkeyed_or_wrong_is_still_refused(conv):
    e = _alligator_named("add the williams alligator, just the jaw and teeth lines")
    with pytest.raises(conv._Refused) as caught:
        conv.check_named(patch(create(_alligator_lines(("jaw", "teeth"), named=False))), None, [e])
    assert caught.value.gate == conv.NAMED_GATE
    assert "The member asked for only its 'jaw', 'teeth' line(s): build only those" in caught.value.detail
    # one line keyed twice is not two lines
    with pytest.raises(conv._Refused):
        conv.check_named(patch(create([dict(x, key=k) for x, k in zip(_alligator_lines(("jaw", "jaw")), ("jaw", "jaw2"))]
                                      )), None, [e])
    # a line keyed "jaw" that is not the checked jaw (an EMA of the close) is refused
    ema = {"type": "call", "name": "ema", "args": [S("close"), N(13)]}
    with pytest.raises(conv._Refused):
        conv.check_named(patch(create([{"key": "jaw", "label": "Jaw", "tree": ema}])), None, [e])
    # a line the words did not ask for (the lips, for "the jaw and teeth") is not one of them
    with pytest.raises(conv._Refused):
        conv.check_named(patch(create(_alligator_lines(("lips",)))), None, [e])


def test_FOLLOWUP_AT_THE_DOOR_just_the_jaw_and_teeth_is_built_in_one_call(conv, clean_env, model):
    lines = _alligator_lines(("jaw", "teeth"))
    client = model([emits(env(0, [{"op": "create", "name": "Williams Alligator", "placement": "price",
                                   "outputs": lines}], reply="Drew the Alligator's jaw and teeth."))])
    r = conv.converse("add the williams alligator, just the jaw and teeth lines", user_id="u1", view=empty_view(0),
                      chart=CHART)
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    assert any(a["text"].endswith("Only its Jaw and Teeth lines are drawn.") for a in r["envelope"]["assumptions"])
    assert "build only those, each with that output's own `key` and `label`" in conv.NAMED_RULE


def _ss_line(length, restart=None):
    e = ni.entry("super_smoother")
    tree = ni.tree_at(e["outputs"][0], {"length": length})
    if restart is not None:
        tree["args"][1] = {"type": "num", "value": restart}
    return patch(create([{"key": "filter", "label": "Super Smoother", "tree": tree}])), tree


@pytest.mark.parametrize("length", [150, 200])
def test_FOLLOWUP_the_super_smoother_at_a_long_period_is_restarted_as_far_back_as_it_needs(conv, length):
    """The checked tree's 300-bar restart reaches a critical period of 109, so a member's 150 or 200 was refused. Written
    as the checked tree with their number, the door restarts it as far back as that period needs (and no further): the
    same filter, held as UCT's checked formula, accepted by the running-value rule, equal to Ehlers' recursion restarted
    there."""
    from tests.named_indicators_values_sweep import super_smoother as reference
    e = ni.entry("super_smoother")
    need = ni.restart_for(e, e["outputs"][0], length)
    copied, _tree = _ss_line(length)
    mended, n = conv.mend_long_restarts(copied)
    assert n == 1
    tree = mended["ops"][0]["outputs"][0]["tree"]
    assert tree["args"][1] == {"type": "num", "value": need} and 300 < need
    conv.check_named(mended, None, [e])
    conv._refuse_unsettled_running_values("filter", tree, frozenset())
    (note,) = conv.named_notes(mended, None, [e])
    assert note["text"].startswith("Built to UCT's checked formula for Super Smoother") and f"period {length}" in note["text"]
    # THE FINDING: as copied (the checked restart) the running-value rule refuses it
    with pytest.raises(conv._Refused):
        conv._refuse_unsettled_running_values("filter", _tree, frozenset())
    # the values: Ehlers' filter restarted `need` bars back, on the last 150 bars of a walk long enough to have them
    bars = _walk(11, n=need + 200)
    got = ast_interpret.interpret(tree, bars)
    want = reference(bars, length=length, restart=need)
    for i in range(len(bars) - 150, len(bars)):
        assert got[i] is not None and abs(got[i] - want[i]) <= 1e-9 * max(1.0, abs(want[i])), (i, got[i], want[i])


def test_FOLLOWUP_a_short_super_smoother_keeps_the_checked_restart(conv):
    e = ni.entry("super_smoother")
    for length in (10, 109):
        built, tree = _ss_line(length)
        assert conv.mend_long_restarts(built) == (built, 0)
        conv.check_named(built, None, [e])
        conv._refuse_unsettled_running_values("filter", tree, frozenset())


def test_FOLLOWUP_CONTROL_a_long_super_smoother_restarted_too_short_or_past_its_longest_period_is_refused(conv):
    e = ni.entry("super_smoother")
    with pytest.raises(conv._Refused) as caught:                # 400 bars back does not settle at 150
        conv.check_named(_ss_line(150, 400)[0], None, [e])
    assert caught.value.gate == conv.NAMED_GATE
    longest = ni.LONG_RESTARTS["super_smoother"]["longest"]
    built, _tree = _ss_line(longest + 1)
    assert conv.mend_long_restarts(built) == (built, 0)         # nothing to write past the longest period
    with pytest.raises(conv._Refused) as caught:
        conv.check_named(built, None, [e])
    assert caught.value.gate == conv.NAMED_GATE and f"(2 to {longest})" in caught.value.detail


def test_FOLLOWUP_AT_THE_DOOR_a_super_smoother_200_is_built_in_one_call(conv, clean_env, model):
    built, _tree = _ss_line(200)
    client = model([emits(env(0, built["ops"], reply="Added the Super Smoother, period 200."))])
    r = conv.converse("add the ehlers super smoother, period 200", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    tree = r["envelope"]["ops"][0]["outputs"][0]["tree"]
    e = ni.entry("super_smoother")
    assert tree["args"][1]["value"] == ni.restart_for(e, e["outputs"][0], 200)
    assert conv.MEND_LONG_RESTART in (r["usage"].get("mended") or ""), r["usage"]
    # the assistant is told how far the number may go, and that the door writes the restart
    (term,) = [t for t in conv.understand_turn("add the ehlers super smoother, period 200", CHART)["notes"]["matched_terms"]
               if t.get("named_indicator") == "Super Smoother"]
    (number,) = term["numbers"]
    assert number["max"] == 203 and number["above"].startswith("above 109, copy the tree exactly")
