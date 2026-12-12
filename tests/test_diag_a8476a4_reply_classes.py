"""Diag a8476a4 (2026-12-07), reply classes of the Create Indicator door.

5. a one-sided ask ("above X%") is never built on abs() of the distance (`check_one_sided_distance`, plus a prompt rule);
6. "my entry / buy point / cost basis" asks ONE question (`entry_price`, held with every question in
   `tests/test_clarify_registry.py`);
7. a question-shaped ask to BUILD ("what would X look like as a line?") is a build, not words only;
8. a delivery channel named beside a built alert says where delivery is set (`data_catalogue.DELIVERY_LINE`).
Mutants (each seen red): `one_sided_ask` -> False; `entry_price_open` -> False; `build_question` -> False;
`delivery_asked` -> False."""
from __future__ import annotations

import pytest

from api.services import data_catalogue
from api.services import definition_conversation as dc

S = lambda n: {"type": "series", "name": n}  # noqa: E731
C = lambda name, *args: {"type": "call", "name": name, "args": list(args)}  # noqa: E731
N = lambda v: {"type": "num", "value": v}  # noqa: E731
O = lambda name, a, b: {"type": "op", "name": name, "args": [a, b]}  # noqa: E731

EMA = C("ema", S("close"), N(21))
DIST = O("*", O("/", O("-", S("close"), EMA), EMA), N(100))


def _env(tree):
    return {"disposition": "change", "ops": [{"op": "create", "name": "Extended", "placement": "price",
                                              "outputs": [{"key": "x", "tree": O(">", tree, N(8))}]}]}


# ── 5 ──
def test_one_sided_words_are_read():
    assert dc.one_sided_ask("mark when the close is more than 8% above its 21 EMA")
    assert dc.one_sided_ask("flag when price falls 5% under the 50 day")
    assert not dc.one_sided_ask("mark when price is 8% above or below its 21 EMA")
    assert not dc.one_sided_ask("mark when price is 8% away from the 21 EMA in either direction")


def test_abs_of_the_distance_is_refused_for_a_one_sided_ask():
    with pytest.raises(dc._Refused) as got:
        dc.check_one_sided_distance(_env(C("abs", DIST)), "mark when the close is more than 8% above its 21 EMA")
    assert got.value.gate == "envelope:one-sided-distance"


def test_CONTROL_the_signed_distance_and_a_two_sided_ask_pass():
    dc.check_one_sided_distance(_env(DIST), "mark when the close is more than 8% above its 21 EMA")
    dc.check_one_sided_distance(_env(C("abs", DIST)), "mark when price is 8% above or below its 21 EMA")
    # a range in abs() (no computed line) is no distance from a line
    dc.check_one_sided_distance(_env(C("abs", O("-", S("high"), S("low")))), "mark when the range is above 5")


def test_CONTROL_the_size_of_a_STATE_is_no_distance_and_a_distance_inside_a_state_still_is():
    """(canary state_machine-007, refused in 3 of 8 runs) +1 / 0 / -1 held from a one-sided distance: abs(state) < 1 is
    "neutral", never a two-sided threshold."""
    ask = "enter Uptrend when close is 2% above the 50 SMA, leave only when it falls 2% below; same for downtrend"
    state = C("accum", N(0), O("+", S("self"), DIST), N(300))
    dc.check_one_sided_distance(_env(O("<", C("abs", state), N(1))), ask)
    with pytest.raises(dc._Refused):
        dc.check_one_sided_distance(_env(C("accum", N(0), O(">", C("abs", DIST), N(2)), N(300))), ask)


def test_the_one_sided_rule_is_in_the_check_list():
    import inspect
    assert "(check_one_sided_distance, message)" in inspect.getsource(dc.check_formula_shapes)


# ── 6 ──
def test_the_member_price_is_asked():
    assert dc.entry_price_open("draw a line at my entry")
    assert dc.entry_price_open("alert me when price is 8% below my cost basis")
    assert not dc.entry_price_open("draw a line at my entry of 182.5")
    assert not dc.entry_price_open("mark my entry days")
    assert dc.clarify_question("entry_price")["text"] == "What price is your entry?"


# ── 7 ──
@pytest.mark.parametrize("ask", ["what would the 50 day high look like as a line?",
                                 "how would a 20 day low look as an indicator?",
                                 "can you show the prior day's high?"])
def test_a_question_to_build_is_a_build(ask):
    assert dc.build_question(ask) or dc.conversation_preflight.shape(ask) == "authoring", ask
    got = dc.understand_turn(ask, {"sym": "NVDA", "tf": "D"})
    assert not got.get("advisory"), ask


@pytest.mark.parametrize("ask", ["what does the RSI line mean?", "why is the MACD line below zero?",
                                 "what is a good length for an EMA?",
                                 "what is the rs line compared with the market?"])   # (S101 control)
def test_CONTROL_a_question_about_meaning_stays_a_question(ask):
    assert not dc.build_question(ask)


# ── 8 ──
def test_a_built_alert_with_a_channel_says_where_delivery_is_set():
    built = {"ok": True, "turn": "patch", "disposition": "change", "reply": "Added an alert when RSI crosses 70."}
    for ask in ("email me when RSI crosses 70", "send me a push notification when RSI crosses 70"):
        said = dc.with_actions_said(built, ask)["reply"]
        assert said.startswith("Added an alert") and data_catalogue.DELIVERY_LINE in said, ask
    for lane in ("script", "js"):
        said = dc.with_actions_said({**built, "turn": lane}, "email me when RSI crosses 70")["reply"]
        assert data_catalogue.DELIVERY_LINE in said, lane


def test_CONTROL_no_channel_no_line_and_never_twice():
    built = {"ok": True, "turn": "patch", "disposition": "change", "reply": "Added an alert when RSI crosses 70."}
    assert dc.with_actions_said(built, "alert when RSI crosses 70")["reply"] == built["reply"]
    said = dc.with_actions_said(built, "text me and email me when RSI crosses 70")["reply"]
    assert said.lower().count("uct alerts arrive in the alert bell") == 1, said
