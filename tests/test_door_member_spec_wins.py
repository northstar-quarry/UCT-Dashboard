"""⭐⭐ (2026-12-02, hidden set H05 / H40) THE MEMBER'S EXPLICIT SPEC WINS OVER A HOUSE RECIPE.

One failure class, found twice by a sealed hidden-set run (texts here are paraphrases; the repo is public):

  * H05: a trailing stop for LONGS that ratchets up, never moves down and restarts under price after a close below it
    was built as UCT's checked ATR Trailing Stop, a FLIP stop (above price and ratcheting down after a break);
  * H40: a member's own list of five trend-template rules was built as UCT's whole published template, with a rule
    they had not listed added (the close at least 1.3 times the year's low).

Held here (`api/services/door_member_spec.py`, the gates in `definition_conversation`):
  * the instructions say the member's spec wins and how a one-sided stop restarts (`SPEC_WINS_RULE`,
    `ONE_SIDED_STOP_RULE`, `trader_terms.DEFINED_RULE`);
  * `check_stop_side` (HARD): a stop for one side that ratchets the other way or sits on the other side of price is
    refused, and its repair names the member's words; a named checked formula that flips is handed as a starting
    point, never "copied exactly" (`constrained_names`);
  * `check_house_extras` (SOFT, a wording gate): a house rule added to the member's own list is refused, and on the
    last attempt it is taken OUT of the tree and offered in a note; the published-rule gate no longer "repairs" a
    member's list into the house rule (`held_numbers`);
  * CONTROLS: a member who asks for the flip gets it; "use UCT's trend template" gets the whole house rule, extras
    included; a request with no constraint gets the recipe unchanged;
  * AT THE DOOR (the converse fixtures): the house build first, then the spec build, and the spec build lands.
"""
from __future__ import annotations

import json

import pytest

from api.services import definition_conversation as dc
from api.services import door_member_spec as spec
from api.services import named_indicators as ni
from api.services import trader_terms as tt
from tests.test_door_general_variety_dec2 import DAILY, labelled, notes_of
from tests.test_p2_truth_server import call, conv, emits, empty_view, model, num, op  # noqa: F401 -- fixtures
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


def S(name):
    return {"type": "series", "name": name}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


# ── H05: a stop for one side ─────────────────────────────────────────────────────────────────────────────────────────

H05 = ("a trailing stop for my longs, 3 ATR under the close, that ratchets up and never moves down, and starts again "
       "under price after a close below it")
H05_NAMED = "ATR trailing stop for my longs that ratchets up and never moves down"
SHORTS = "a 3 ATR trailing stop for my shorts that never moves up"
FLIP_ASK = "an ATR trailing stop that flips between long and short"
PLAIN = "a 3 ATR trailing stop"

ATR = call("atr", S("high"), S("low"), S("close"), num(21))
UNDER = op("-", S("close"), op("*", num(3), ATR))
OVER = op("+", S("close"), op("*", num(3), ATR))
#: UCT's checked ATR Trailing Stop, as the library holds it (the house recipe: it flips)
HOUSE_STOP = ni.entry("atr_trailing_stop")["outputs"][0]["tree"]
#: the member's stop: ratchets up only, restarts UNDER price after a close below it
LONG_ONLY = call("accum", UNDER, op("?:", op("<", S("close"), S("self")), UNDER, call("max", S("self"), UNDER)), num(300))
SHORT_ONLY = call("accum", OVER, op("?:", op(">", S("close"), S("self")), OVER, call("min", S("self"), OVER)), num(300))
#: a hand-written flip (not the library's tree): after a close below, it jumps above price and ratchets down
HAND_FLIP = call("accum", UNDER, op("?:", op(">", S("close"), S("self")), call("max", S("self"), UNDER),
                                    call("min", S("self"), OVER)), num(300))
NEVER_DOWN = call("accum", UNDER, call("max", S("self"), UNDER), num(300))
#: each half of the flip on its own: it ratchets DOWN under price; it jumps ABOVE price and then ratchets up
RATCHETS_DOWN = call("accum", UNDER, op("?:", op(">", S("close"), S("self")), call("max", S("self"), UNDER),
                                        call("min", S("self"), UNDER)), num(300))
JUMPS_ABOVE = call("accum", UNDER, op("?:", op("<", S("close"), S("self")), OVER, call("max", S("self"), UNDER)), num(300))


def stop(tree, label="Long stop"):
    return labelled(tree, label, name="Stop", placement="price", reply="Built the stop.")


@pytest.mark.parametrize("tree", [HOUSE_STOP, HAND_FLIP, RATCHETS_DOWN, JUMPS_ABOVE],
                         ids=["house", "hand", "ratchets-down", "jumps-above"])
def test_THE_FINDING_H05_a_flip_stop_for_a_long_only_ask_is_refused_and_the_repair_names_the_constraint(tree):
    got = refused_by(dc.check_stop_side, stop(tree), H05)
    assert got is not None and got.gate == "envelope:stop-flips-side"
    assert '"for my longs"' in got.detail and '"never moves down"' in got.detail
    assert "accum(D, close < self ? D : max(self, D), 300)" in got.detail
    assert "never UCT's flip stop in its place" in got.detail


def test_THE_FINDING_H05_the_members_stop_passes_every_formula_shape():
    for tree in (LONG_ONLY, NEVER_DOWN):
        assert refused_by(dc.check_stop_side, stop(tree), H05) is None
        assert dc.check_formula_shapes(stop(tree), H05, DAILY)["ops"] == stop(tree)["ops"]


def test_THE_FINDING_the_short_mirror():
    assert refused_by(dc.check_stop_side, stop(HOUSE_STOP), SHORTS).gate == "envelope:stop-flips-side"
    assert refused_by(dc.check_stop_side, stop(LONG_ONLY), SHORTS).gate == "envelope:stop-flips-side"
    assert refused_by(dc.check_stop_side, stop(SHORT_ONLY), SHORTS) is None
    assert refused_by(dc.check_stop_side, stop(SHORT_ONLY), H05).gate == "envelope:stop-flips-side"


def test_HARD_the_side_gate_stays_hard_on_the_last_attempt():
    """A structural gate: the tree breaks the member's stated constraint, and their stop is always buildable."""
    assert "envelope:stop-flips-side" not in dc.SOFT_GATES
    with pytest.raises(dc._Refused):
        dc.fail_soft(stop(HOUSE_STOP), dc.check_stop_side, H05, final=True, softened=[])


@pytest.mark.parametrize("words", [FLIP_ASK, PLAIN, "long/short ATR stop", "an ATR stop that reverses sides on a close",
                                   "a flip stop for my longs that flips after a close below it",
                                   "a 3 ATR trailing stop, how long should the length be", "a long-term trailing stop"])
def test_CONTROL_a_member_who_asks_for_the_flip_or_states_no_side_gets_the_house_stop(words):
    assert spec.stop_side(words) is None
    assert refused_by(dc.check_stop_side, stop(HOUSE_STOP), words) is None
    assert dc.check_formula_shapes(stop(HOUSE_STOP), words, DAILY)["ops"] == stop(HOUSE_STOP)["ops"]


@pytest.mark.parametrize("words,side", [
    (H05, "long"), (SHORTS, "short"), ("a stop that never flips, for longs", "long"), ("long only ATR stop", "long"),
    ("an atr stop that only rises", "long"), ("a stop for short positions", "short"), ("for longs and for shorts", None)])
def test_the_side_is_read_only_from_words_about_a_side_or_a_direction(words, side):
    assert spec.stop_side(words) == side


def test_THE_FINDING_a_ratchet_for_a_long_only_ask_is_never_repaired_into_the_flip_stop():
    """The reset gate's repair named UCT's flip stop; for a one-sided ask it now names the one-sided stop."""
    got = refused_by(dc.check_stop_resets, stop(NEVER_DOWN), "a 3 ATR trailing stop for my longs")
    assert got is not None and got.gate == "envelope:stop-no-reset"
    assert "UCT's ATR Trailing Stop is exactly that" not in got.detail and "max(self, D)" in got.detail
    plain = refused_by(dc.check_stop_resets, stop(NEVER_DOWN), PLAIN)          # CONTROL: no side, the house repair
    assert plain is not None and "UCT's ATR Trailing Stop is exactly that" in plain.detail


def _named(words):
    return {"terms": [{"section": ni.SECTION, "name": "atr_trailing_stop", "matched_as": "atr trailing stop"}],
            "understood": words}


def test_THE_FINDING_a_named_flip_stop_asked_for_one_side_is_a_starting_point_not_a_formula_to_copy():
    understanding, dropped = spec.constrained_names(_named(H05_NAMED), H05_NAMED)
    assert understanding["terms"] == [] and [d["entry"] for d in dropped] == ["atr_trailing_stop"]
    note = spec.constrained_notes(dropped)[0]
    assert note["not"] == "ATR Trailing Stop" and "close > self && close[1] > self" in note["start_from"]
    assert '"never moves down"' in note["constraint"] and note["rule"] == spec.CONSTRAINED_NAME_RULE


@pytest.mark.parametrize("words", [FLIP_ASK, "atr trailing stop", "ATR trailing stop 3x 21"])
def test_CONTROL_a_named_stop_with_no_side_or_asked_to_flip_keeps_its_checked_formula(words):
    assert spec.constrained_names(_named(words), words) == (_named(words), [])


def test_the_instructions_say_how_a_one_sided_stop_restarts_and_that_the_spec_wins():
    text = dc.system_prompt()
    assert spec.ONE_SIDED_STOP_RULE in text and spec.SPEC_WINS_RULE in text
    assert "FLIPS to the other side of price when a close" in text           # the flip stays for every other stop
    assert "never add a rule, filter or condition they did not list" in spec.SPEC_WINS_RULE
    assert ("A LIST of rules the member gives is their rule: build exactly the rules they list, never one of "
            "UCT's they did not list" in tt.DEFINED_RULE)


# ── H40: the member's own list of rules ──────────────────────────────────────────────────────────────────────────────

H40 = ("My trend template. Exactly these five rules: 1) close above the 150-day and 200-day SMA 2) the 150-day SMA "
       "above the 200-day SMA 3) the 200-day SMA higher than it was a month ago 4) the 50-day SMA above both 5) the "
       "close within 25% of its 52-week high")
HOUSE_ASK = "use UCT's trend template"
FULL_ASK = "the full trend template, all of its rules: 1) the averages stacked 2) near the high"
TEMPLATE = tt.term("trend_template")
FULL = tt.published_tree(TEMPLATE, "D")
EXTRA = spec.conjuncts(FULL)[7]                       # the close at least 1.3 times the year's lowest low
assert 1.3 in [v for _k, v in tt.tree_values(EXTRA)]


def _all(parts):
    out = parts[0]
    for p in parts[1:]:
        out = op("&&", out, p)
    return out


FIVE = _all([p for p in spec.conjuncts(FULL) if p is not EXTRA])


def template(tree):
    return labelled(tree, "Trend Template", name="Trend Template", placement="pane", reply="Built your template.")


def test_THE_FINDING_H40_a_house_rule_added_to_the_members_list_is_refused_with_drop_or_offer():
    assert spec.listed_rules(H40) == 5 and spec.own_list(H40)
    got = refused_by(dc.check_house_extras, template(FULL), H40, DAILY)
    assert got is not None and got.gate == "envelope:house-rule-added"
    assert "1.3 * lowest(low, 252)" in got.detail and "OFFER it in `reply`" in got.detail
    assert "listed 5 rules" in got.detail


def test_THE_FINDING_H40_the_members_five_rules_pass_both_house_gates():
    assert refused_by(dc.check_house_extras, template(FIVE), H40, DAILY) is None
    # before: the published-rule gate refused the member's list for leaving out the house's 1.3 and "repaired" it
    # into the whole house rule
    assert refused_by(dc.check_house_rules, template(FIVE), H40, DAILY) is None
    assert dc.check_formula_shapes(template(FIVE), H40, DAILY)["ops"] == template(FIVE)["ops"]


def test_SOFT_on_the_last_attempt_the_extra_is_taken_out_of_the_tree_and_offered():
    assert "envelope:house-rule-added" in dc.SOFT_GATES
    softened = []
    out = dc.fail_soft(template(FULL), dc.check_house_extras, H40, DAILY, final=True, softened=softened)
    assert softened == ["envelope:house-rule-added"]
    assert out["ops"][0]["outputs"][0]["tree"] == FIVE
    assert "also uses" in out["reply"] and "1.3 * lowest(low, 252)" in out["reply"] and "say if you want it" in out["reply"]


def test_CONTROL_use_UCTs_trend_template_gets_the_whole_house_rule_extras_included():
    for words in (HOUSE_ASK, "minervini trend template", FULL_ASK):
        assert not spec.own_list(words)
        assert refused_by(dc.check_house_extras, template(FULL), words, DAILY) is None
        assert refused_by(dc.check_house_rules, template(FULL), words, DAILY) is None
    got = refused_by(dc.check_house_rules, template(FIVE), HOUSE_ASK, DAILY)      # the house rule is still held whole
    assert got is not None and got.gate == "envelope:house-rule-dropped"


def test_CONTROL_a_list_with_no_house_term_is_never_read_for_extras():
    rsi = op(">", call("rsi", S("close"), num(14)), num(50))
    words = "these two rules: 1) RSI above 50 2) close above the 20 EMA"
    answer = labelled(_all([rsi, op(">", S("close"), call("ema", S("close"), num(20)))]), "Both", placement="pane",
                      reply="Built.")
    assert refused_by(dc.check_house_extras, answer, words, DAILY) is None


@pytest.mark.parametrize("words,n", [
    (H40, 5), ("rules:\n- close above the 50\n- 50 above the 200", 2), ("a) above the 50 b) above the 200", 2),
    ("my template: 1) close above the 150 2) the 150 above the 200 3) near the high", 3),
    ("these three conditions: above the 50, above the 150, above the 200", 3), (HOUSE_ASK, None),
    ("close above 1.5. 2 bars later", None), ("5 day EMA above the 20", None)])
def test_a_list_is_read_from_its_marks_only(words, n):
    assert spec.listed_rules(words) == n


# ── at the door ──────────────────────────────────────────────────────────────────────────────────────────────────────

def _tree_of(r):
    """The landed tree, read back in house names (the door swaps in the Pine-parity twins: `with_pine_twins`)."""
    return dc.house_tree(r["envelope"]["ops"][0]["outputs"][0]["tree"])


def test_AT_THE_DOOR_H05_the_flip_stop_first_then_the_members_stop_lands(conv, clean_env, model):
    client = model([emits(stop(HOUSE_STOP, "ATR Trailing Stop")), emits(stop(LONG_ONLY))])
    r = conv.converse(H05, user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True, r.get("gate")
    assert _tree_of(r) == LONG_ONLY
    assert "envelope:stop-flips-side" in json.dumps(r.get("refused_attempts"))


def test_AT_THE_DOOR_a_named_atr_stop_for_longs_is_handed_as_a_starting_point_and_the_members_stop_lands(
        conv, clean_env, model):
    client = model([emits(stop(LONG_ONLY, "Long-only ATR stop"))])
    r = conv.converse(H05_NAMED, user_id="u1", view=empty_view(0), chart=DAILY)
    got = notes_of(client.calls[0]).get("constrained_names") or []
    assert [g["not"] for g in got] == ["ATR Trailing Stop"]
    assert len(client.calls) == 1 and r["ok"] is True, r.get("gate")
    assert _tree_of(r) == LONG_ONLY


def test_AT_THE_DOOR_CONTROL_a_named_atr_stop_with_no_side_is_still_the_checked_formula(conv, clean_env, model):
    client = model([emits(stop(HOUSE_STOP, "ATR Trailing Stop"))])
    r = conv.converse("add the ATR trailing stop", user_id="u1", view=empty_view(0), chart=DAILY)
    assert "constrained_names" not in notes_of(client.calls[0])
    assert len(client.calls) == 1 and r["ok"] is True, r.get("gate")


def test_AT_THE_DOOR_H40_the_house_template_first_then_the_members_five_rules_land(conv, clean_env, model):
    client = model([emits(template(FULL)), emits(template(FIVE))])
    r = conv.converse(H40, user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True, r.get("gate")
    assert _tree_of(r) == FIVE
    assert "envelope:house-rule-added" in json.dumps(r.get("refused_attempts"))


def test_AT_THE_DOOR_H40_the_house_template_twice_ships_the_members_list_with_the_extra_offered(conv, clean_env, model):
    client = model([emits(template(FULL)), emits(template(FULL))])
    r = conv.converse(H40, user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True, r.get("gate")
    assert _tree_of(r) == FIVE and "say if you want it added" in r["envelope"]["reply"]


def test_AT_THE_DOOR_CONTROL_use_UCTs_trend_template_lands_whole_first_time(conv, clean_env, model):
    client = model([emits(template(FULL))])
    r = conv.converse(HOUSE_ASK, user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 1 and r["ok"] is True, r.get("gate")
    assert _tree_of(r) == FULL
