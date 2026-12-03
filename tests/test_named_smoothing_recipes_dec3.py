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
from tests.test_p2_truth_server import conv  # noqa: F401 -- fixture by name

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
