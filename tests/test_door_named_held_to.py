"""⭐⭐ (2026-12-12, fix lane G, gate audit on Opus 5.5) A NAMED INDICATOR IS HELD TO ITS CHECKED FORMULA ONLY WHEN THE
STANDARD ONE WAS ASKED FOR (`with_held_to`, `check_named_held`). "An ATR trailing stop that WIDENS in high-vol regimes" was
refused or sent back 4 times of 4 for not being the fixed stop. Every model call is scripted."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import named_indicators as ni
from tests.test_p2_truth_server import CLOSE, call, conv, emits, empty_view, env, model, num, op  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "NVDA", "tf": "D"}
WIDENS = "ATR trailing stop that widens in high-vol regimes and tightens in low-vol"


def held(words):
    return {e["id"]: e["held_to"] for e in dc.understand_turn(words, CHART).get("named") or []}


@pytest.mark.parametrize("words, entry, to", [
    ("Add Chaikin Money Flow", "chaikin_money_flow", "formula"),
    ("plot the vortex indicator with length 14", "vortex_indicator", "formula"),
    ("ATR trailing stop", "atr_trailing_stop", "formula"),
    ("the McGinley Dynamic, and a ttm squeeze when volume is above the highest volume in 10 days",
     "mcginley_dynamic", "formula"),                                                  # two asks: the first is the standard one
    (WIDENS, "atr_trailing_stop", "said"),
    ("ATR trailing stop, but wider in high volatility", "atr_trailing_stop", "said"),
    ("I want a pocket pivot indicator: mark days where volume beats the highest down-day volume of the last 10 days",
     "pocket_pivot", "said"),
    ("I need a moving average that is super smooth but has zero lag", "super_smoother", "nothing"),
])
def test_WHAT_A_BUILD_IS_HELD_TO(words, entry, to):
    assert held(words).get(entry) == to


CMF = ni.entry("chaikin_money_flow")


def _patch(tree, reply="It is drawn in its own pane."):
    return env(0, [{"op": "create", "name": "x", "placement": "pane", "outputs": [
        {"key": "x", "label": "Line", "tree": tree}]}], reply=reply)


OWN = call("ema", CLOSE, num(21))


def test_THE_STANDARD_ONE_is_still_held_to_its_formula():
    with pytest.raises(dc._Refused) as got:
        dc.check_named_held(_patch(OWN), None, [{**CMF, "held_to": "formula"}])
    assert got.value.gate == "named:formula"
    with pytest.raises(dc._Refused):
        dc.check_named_held(_patch(OWN), None, [CMF])                           # no word on it: held
    whole = _patch(CMF["outputs"][0]["tree"])
    assert dc.check_named_held(whole, None, [{**CMF, "held_to": "formula"}]) == whole


def test_THEIR_OWN_RULE_is_built_and_said_and_a_misread_name_says_nothing():
    line = dc.NAMED_OWN_RULE_NOTE.format(name=CMF["name"])
    out = dc.check_named_held(_patch(OWN), None, [{**CMF, "held_to": "said"}])
    assert out["reply"].endswith(line) and out["ops"] == _patch(OWN)["ops"]
    assert dc.check_named_held(out, None, [{**CMF, "held_to": "said"}])["reply"].count(line) == 1
    whole = _patch(CMF["outputs"][0]["tree"])
    assert dc.check_named_held(whole, None, [{**CMF, "held_to": "said"}]) == whole      # it IS the checked formula
    assert dc.check_named_held(_patch(OWN), None, [{**CMF, "held_to": "nothing"}]) == _patch(OWN)


def test_THE_DOOR_builds_the_members_own_stop_in_one_call(conv, clean_env, model):
    stop = op("-", call("highest", CLOSE, num(20)), op("*", num(4), call("atr", {"type": "series", "name": "high"},
              {"type": "series", "name": "low"}, CLOSE, num(21))))
    client = model([emits(env(0, [{"op": "create", "name": "Vol stop", "placement": "price", "outputs": [
        {"key": "stop", "label": "Volatility stop", "tree": stop}]}], reply="A stop 4 ATR under the 20-day high."))])
    r = conv.converse(WIDENS, user_id="u1", view=empty_view(0), chart=CHART, admin=True)
    assert r["ok"] and len(client.calls) == 1, (r.get("gate"), len(client.calls))
    assert "does not use UCT's checked ATR Trailing Stop formula" in r["reply"]
    assert "build THEIR rule" in dc.NAMED_OWN_RULE and "build THEIR rule" in str(client.calls[0]["messages"])
