"""LANE L1, the final 2026-12-02 sweep (run.json / grades.json): what the coordinator added.

  * T011 JMA presented as "Jurik's adaptive moving average", T059 RRG as "the standard RRG pair": a name whose formula
    is NOT public (`indicator_names.proprietary_of`) is built as a declared approximation. The door says so in its own
    note, and a reply that presents it as the original is refused (`named:proprietary-as-original`).
  * T129 "inside day yesterday, then an arrow when price breaks yesterday's high" was `close > high`: never true
    (`envelope:never-true`).
  * T093 an undercut of the 50-day average built as the member asked, and the door's note said it was UCT's
    undercut-and-rally (the prior lowest low): a term is said to be UCT's definition only when the build holds its
    reads (`trader_terms.built_as_house`, the term's `holds`).
  * T247 the distribution-day count dropped O'Neil's 5% rally expiry unsaid: the term says what a fixed-window count
    does not test (`not_built`).
  * T244 a KAMA ratchet (a running value inside a running value) was refused twice under `unsupported:running-value`
    and never handed to the JavaScript lane, which builds such state: it is now.

No paid calls: every lane and model below is a stub.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import indicator_names as names
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services import trader_terms
from tests.test_p2_truth_server import empty_view


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


CHART = {"sym": "AAPL", "tf": "D"}


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def back(n, x):
    return {"type": "offset", "value": n, "args": [x]}


def patch(tree, reply="Built it.", assumptions=()):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change",
            "ops": [{"op": "create", "name": "X", "placement": "price", "primary": "a",
                     "outputs": [{"key": "a", "label": "A", "tree": tree}]}],
            "reply": reply, "assumptions": list(assumptions)}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dconv._Refused as exc:
        return exc
    return None


# ── T011 / T059: a proprietary name is an approximation, said ────────────────

JMA = [{"id": "jurik_moving_average", "name": "Jurik Moving Average"}]
RRG = [{"id": "relative_rotation_graph", "name": "Relative Rotation Graph"}]


def test_the_proprietary_names_and_their_owners_are_the_catalogues():
    assert names.proprietary_of("jurik_moving_average") == "Jurik Research"
    assert names.proprietary_of("relative_rotation_graph").startswith("RRG Research")
    assert names.proprietary_of("mesa_adaptive_moving_average") is None          # public, just not checked here


@pytest.mark.parametrize("withheld, reply", [
    (JMA, "Built Jurik's adaptive moving average with Jurik's constants, the standard formulation."),      # T011
    (RRG, "Built the standard RRG pair: RS-Ratio and RS-Momentum against SPY."),                            # T059
])
def test_THE_FINDING_an_approximation_presented_as_the_proprietary_original_is_refused(withheld, reply):
    got = refused_by(dconv.check_proprietary, patch(call("ema", S("close"), N(7)), reply=reply), withheld)
    assert got is not None and got.gate == dconv.PROPRIETARY_GATE and "approximation of" in got.detail
    assert dconv.PROPRIETARY_GATE in dconv.REFUSALS


def test_CONTROL_a_declared_approximation_passes_and_a_public_name_is_not_held_to_it():
    said = patch(call("ema", S("close"), N(7)), reply="An approximation of the JMA, not the original (it is proprietary).")
    assert refused_by(dconv.check_proprietary, said, JMA) is None
    plain = patch(call("ema", S("close"), N(7)), reply="Built a volume oscillator.")
    assert refused_by(dconv.check_proprietary, plain, [{"id": "mesa_adaptive_moving_average", "name": "Mesa"}]) is None


def test_the_doors_own_note_says_approximation_and_proprietary():
    (note,) = dconv.withheld_notes(patch(call("ema", S("close"), N(7))), JMA)
    assert "proprietary (Jurik Research)" in note["text"] and "approximation of it, not the original" in note["text"]
    (plain,) = dconv.withheld_notes(patch(call("ema", S("close"), N(7))), [{"id": "x", "name": "Mesa"}])
    assert "not in UCT's checked library yet" in plain["text"]


def test_the_rrg_words_reach_the_withheld_name():
    assert "relative_rotation_graph" in names.names_in("relative rotation graph rs ratio and rs momentum vs spy")


# ── T129: a price above its own bar's high is never true ─────────────────────

def test_THE_FINDING_close_above_its_own_high_is_refused():
    t129 = op("&&", op("&&", op("<=", S("high"), back(1, S("high"))), op(">=", S("low"), back(1, S("low")))),
              op("&&", op(">", S("close"), S("high")), op("<=", back(1, S("close")), S("high"))))
    got = refused_by(dconv.check_never_true, patch(t129))
    assert got is not None and got.gate == "envelope:never-true" and "high[1]" in got.detail
    assert refused_by(dconv.check_never_true, patch(op("<", S("low"), S("close")))) is None     # low < close: can be
    assert refused_by(dconv.check_never_true, patch(op("<", S("high"), S("close")))) is not None  # high < close: never


def test_CONTROL_the_break_of_the_prior_high_passes():
    assert refused_by(dconv.check_never_true, patch(op(">", S("close"), back(1, S("high"))))) is None
    assert refused_by(dconv.check_never_true, patch(op(">=", S("close"), S("high")))) is None    # a close AT the high


# ── T093: UCT's definition is said only of a build that holds it ─────────────

def test_THE_FINDING_an_ma_undercut_is_not_said_to_be_ucts_undercut_and_rally():
    hits = trader_terms.found("undercut and rally of the 50 day ma")
    ma = op("&&", op("<", S("low"), call("sma", S("close"), N(50))), op(">", S("close"), call("sma", S("close"), N(50))))
    (said,) = trader_terms.door_notes(hits, "undercut and rally of the 50 day ma", (), [ma])
    assert "built from your own rule, not UCT's definition" in said["text"]
    house = op("&&", op("<", S("low"), back(1, call("lowest", S("low"), N(50)))), op(">", S("close"), back(1, call("lowest", S("low"), N(50)))))
    (theirs,) = trader_terms.door_notes(hits, "undercut and rally of the 50 day ma", (), [house])
    assert "read as UCT's definition" in theirs["text"]
    # and with no trees to read (an older caller), the sentence is as before
    (before,) = trader_terms.door_notes(hits, "undercut and rally of the 50 day ma")
    assert "read as UCT's definition" in before["text"]


# ── T247: the distribution count says what it does not test ──────────────────

def test_the_distribution_day_term_names_the_5_percent_expiry_it_does_not_test():
    t = trader_terms.term("distribution_day")
    assert "5% above that day's close" in t["not_built"] and "25 sessions" in t["not_built"]
    notes = trader_terms.door_notes(trader_terms.found("spy distribution day count"), "spy distribution day count")
    assert any(n["text"].startswith("Not tested here: O'Neil's count also drops") for n in notes)


# ── T244: a running value the formula language cannot hold goes to the script lane ──

def _route(monkeypatch, order, formula_result, js_result):
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: True)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append("pine") or {"ok": False, "gate": "script:x"})
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: order.append("js") or dict(js_result))

    def formula():
        order.append("formula")
        return dict(formula_result)
    return dconv._with_script_lane(formula, "kama minus 2 atr trailing stop that only ratchets up", user_id="u1",
                                   view=empty_view(0), authoring=None, snippets=None, chart=CHART, cap_usd=1.0,
                                   calls=[], trace={}, admin=True, accepts=["script", "js"], script_refusal=None,
                                   cancelled=None)


def test_THE_FINDING_a_running_value_refusal_is_handed_to_the_javascript_lane(monkeypatch):
    order = []
    refused = {"ok": False, "gate": dconv.RUNNING_VALUE_GATE, "reason": "a running value"}
    built = {"ok": True, "turn": "js", "disposition": "change", "reply": "A KAMA ratchet."}
    assert _route(monkeypatch, order, refused, built) == built and order == ["formula", "js"]


def test_CONTROL_any_other_refusal_is_the_answer(monkeypatch):
    order = []
    refused = {"ok": False, "gate": "named:formula", "reason": "not the checked formula"}
    assert _route(monkeypatch, order, refused, {"ok": True}) == refused and order == ["formula"]
