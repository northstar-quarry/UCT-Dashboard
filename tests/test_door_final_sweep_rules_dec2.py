"""(2026-12-02 final sweep on prod) the Create Indicator door: a member's own stop, two published rules, and a change
shown with no reply.

  * T242 "atr trailing stop that only starts after a 20 day breakout and resets each new breakout". The first answer
    re-seeded the ratchet on every breakout and was refused as a stop that never resets (the rule read only a reset on
    the stop itself); its repair, pointed at UCT's ATR Trailing Stop, built the standard line in place of the member's
    and declined the rest. Now the member's variant passes (`_reseeds_on_event`), the standard line built in its place
    is refused (`envelope:stop-variant-dropped`), every repair keeps the variant, and a last answer refused for it goes
    to the script lane, which holds a stop's state exactly.
  * T237 "minervini trend template, use uct's rs rating >= 70 for the rs rule": built with the close 25% above the
    year's low (Minervini's rule is 30%), the repair's reply was EMPTY, and the RS Rating's history note was gone. The
    Trend Template is a house term with Minervini's published numbers (`trader_terms.PUBLISHED`), a change that leaves
    one out is refused (`check_house_rules`), a change is never shown with no reply (`mend_empty_reply`), and the door
    says where a built-in read's history begins on every change that reads it (`built_in_read_notes`).
  * T088 "ANTs like marketsmith shows": built as O'Neil accumulation and distribution days. MarketSmith's Ants are a
    house term too: 12 or more up closes in 15 sessions, up 20% or more over them, on rising volume.

Every tree and sentence below is written here by hand in the shape the sweep recorded (no prod reply is stored in this
repository). Each rail has its CONTROL. No paid calls: the door test's model is the scripted stub of
``test_p2_truth_server``.
"""
from __future__ import annotations

import pytest

from api.services import definition_concierge as concierge
from api.services import definition_conversation as dc
from api.services import trader_terms
from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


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


def sym(ticker):
    return {"type": "sym", "value": ticker, "args": [S("close")]}


def every(*tests):
    tree = tests[0]
    for t in tests[1:]:
        tree = op("&&", tree, t)
    return tree


def create(outputs, placement="price", name="X"):
    return {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}


def patch(*ops, reply="Built it.", assumptions=()):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": reply, "assumptions": list(assumptions)}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


# ── T242: the member's own stop ──────────────────────────────────────────────

T242 = "atr trailing stop that only starts after a 20 day breakout and resets each new breakout"
DIST = op("-", S("close"), op("*", N(3), call("atr", S("high"), S("low"), S("close"), N(21))))
BREAKOUT = op(">", S("close"), call("highest", back(1, S("high")), N(20)))
#: attempt 1 as the sweep recorded it: re-seeded on each breakout, ratcheting up between
RESEEDED = call("accum", DIST, op("?:", BREAKOUT, DIST, call("max", S("self"), DIST)), N(300))
#: the repair: UCT's ATR Trailing Stop, which flips on a close through it and knows nothing of the breakout
UP, DOWN = op(">", S("close"), S("self")), op("<", S("close"), S("self"))
STANDARD = call("accum", DIST, op("?:", UP, call("max", S("self"), DIST), op("?:", DOWN, op("+", S("close"), N(1)),
                                                                            DIST)), N(300))


def stop(tree):
    return patch(create([{"key": "stop", "label": "ATR Trailing Stop", "tree": tree}]))


def test_THE_FINDING_T242s_stop_restarted_on_each_breakout_is_the_members_and_passes():
    assert refused_by(dc.check_stop_resets, stop(RESEEDED), T242) is None


def test_THE_FINDING_the_standard_stop_built_in_place_of_the_members_is_refused_and_the_repair_keeps_the_variant():
    got = refused_by(dc.check_stop_resets, stop(STANDARD), T242)
    assert got is not None and got.gate == "envelope:stop-variant-dropped"
    assert "accum(0 / 0, E ? D : max(self, D), 300)" in got.detail and "starts on 'a 20 day breakout'" in got.detail
    assert "close > highest(high, 20)[1]" in got.detail          # the member's own event, at their length
    assert "never the standard ATR Trailing Stop in its place" in got.detail


def test_THE_FINDING_a_ratchet_that_neither_restarts_nor_resets_is_repaired_toward_the_variant():
    never = call("accum", DIST, call("max", S("self"), DIST), N(300))
    got = refused_by(dc.check_stop_resets, stop(never), T242)
    assert got is not None and got.gate == "envelope:stop-no-reset" and "accum(0 / 0" in got.detail


def test_CONTROL_without_the_members_event_words_a_breakout_reseed_is_still_a_stop_that_never_resets():
    got = refused_by(dc.check_stop_resets, stop(RESEEDED), "3 atr trailing stop")
    assert got is not None and got.gate == "envelope:stop-no-reset"
    assert "UCT's ATR Trailing Stop is exactly that" in got.detail and "accum(0 / 0" not in got.detail


def test_CONTROL_a_condition_that_reads_the_first_bar_is_a_start_not_an_event():
    first = call("accum", DIST, op("?:", S("isfirst"), DIST, call("max", S("self"), DIST)), N(300))
    assert refused_by(dc.check_stop_resets, stop(first), T242) is not None


def test_THE_LANE_a_last_answer_refused_for_dropping_the_members_stop_goes_to_the_script_lane():
    assert dc.STOP_VARIANT_GATE == "envelope:stop-variant-dropped" and dc.STOP_VARIANT_GATE in dc.SCRIPT_LANE_GATES
    assert "envelope:stop-no-reset" not in dc.SCRIPT_LANE_GATES     # the standard repair is a formula's


# ── T237 / T088: a published rule is built as written ────────────────────────

T237 = "minervini trend template, use uct's rs rating >= 70 for the rs rule"
T088 = "ANTs like marketsmith shows"


def sma(n):
    return call("sma", S("close"), N(n))


def template(low=1.3, high_form=None):
    high = high_form or op(">=", S("close"), op("*", N(0.75), call("highest", S("high"), N(252))))
    return every(op(">", S("close"), sma(150)), op(">", S("close"), sma(200)), op(">", sma(150), sma(200)),
                 op(">", sma(200), back(21, sma(200))), op(">", sma(50), sma(150)), op(">", sma(50), sma(200)),
                 op(">", S("close"), sma(50)),
                 op(">=", S("close"), op("*", N(low), call("lowest", S("low"), N(252)))), high)


RS = op(">=", sym("EV-FRR-D0"), N(70))


def built(tree, name="Minervini Trend Template", reply="Built it."):
    return patch(create([{"key": "pass", "label": "Trend Template Pass", "tree": tree}], name=name), reply=reply)


def test_THE_TERMS_the_trend_template_and_the_ants_are_house_terms_with_their_published_numbers():
    assert [h["id"] for h in trader_terms.found(T237)] == ["trend_template"]
    assert [h["id"] for h in trader_terms.found(T088)] == ["ants"]
    tt = concierge.formula_for(trader_terms.firm_tree(trader_terms.term("trend_template")))
    assert "(close >= (1.3 * lowest(low, 252)))" in tt and "(close >= (0.75 * highest(high, 252)))" in tt
    assert "(sma(close, 200) > sma(close, 200)[21])" in tt
    ants = concierge.formula_for(trader_terms.firm_tree(trader_terms.term("ants")))
    assert ants == ("(((sum(((close > close[1]) ? 1 : 0), 15) >= 12) && (close >= (1.2 * close[15]))) && "
                    "(sma(volume, 15) > sma(volume, 15)[15]))")
    assert trader_terms.found("the ant wants pants") == []


def test_THE_FINDING_T237s_template_25_percent_above_the_low_is_refused_with_minervinis_formula():
    got = refused_by(dc.check_house_rules, built(op("&&", template(low=1.25), RS)), T237)
    assert got is not None and got.gate == "envelope:house-rule-dropped"
    assert "does not build with 1.3" in got.detail and "(close >= (1.3 * lowest(low, 252)))" in got.detail
    assert "Mark Minervini's published rule" in got.detail


def test_THE_FINDING_T088s_accumulation_days_are_not_the_ants():
    up = op(">", S("close"), back(1, S("close")))
    acc = op("&&", op(">=", S("volume"), op("*", N(1.25), call("sma", S("volume"), N(50)))), up)
    got = refused_by(dc.check_house_rules, built(acc, name="ANTs"), T088)
    assert got is not None and got.gate == "envelope:house-rule-dropped" and "sum(((close > close[1]) ? 1 : 0), 15)" in got.detail


def test_CONTROL_the_rule_as_written_with_the_members_rs_rating_added_passes():
    assert refused_by(dc.check_house_rules, built(op("&&", template(), RS)), T237) is None
    ants = trader_terms.firm_tree(trader_terms.term("ants"))
    assert refused_by(dc.check_house_rules, built(ants, name="Ants"), T088) is None


def test_CONTROL_a_fraction_written_another_way_is_the_same_number():
    # (close - low) / low >= 0.3 is 30% above the low; (high - close) / high <= 0.25 is within 25% of the high
    low = call("lowest", S("low"), N(252))
    hi = call("highest", S("high"), N(252))
    swapped = every(op(">", S("close"), sma(150)), op(">", S("close"), sma(200)), op(">", sma(150), sma(200)),
                    op(">", sma(200), back(21, sma(200))), op(">", sma(50), sma(150)), op(">", sma(50), sma(200)),
                    op(">", S("close"), sma(50)), op(">=", op("/", op("-", S("close"), low), low), N(0.3)),
                    op("<=", op("/", op("-", hi, S("close")), hi), N(0.25)))
    assert refused_by(dc.check_house_rules, built(swapped), T237) is None


def test_CONTROL_a_member_who_gives_their_own_number_for_the_term_gets_theirs():
    assert refused_by(dc.check_house_rules, built(template(low=1.25)), "trend template 25% above the low") is None


def test_CONTROL_a_term_from_any_other_source_is_not_held_by_this_rule():
    pocket = built(call("sma", S("close"), N(10)), name="Pocket pivots")
    assert refused_by(dc.check_house_rules, pocket, "mark pocket pivots") is None
    # (review of #3851, FR-10) the source decides, never only the absence of constants: no term outside the published
    # ones has a rule's constants today, so the pocket pivot above cannot tell a missing source check from a kept one.
    # The same rule's constants under another source are not held; under its published source they are.
    sma10 = call("sma", S("close"), N(10))
    published = trader_terms.term("trend_template")
    other = {**published, "source": {**(published.get("source") or {}), "kind": "checked_library"}}
    assert trader_terms.dropped_numbers(other, [sma10]) == []
    assert trader_terms.dropped_numbers(published, [sma10]) != []


# ── T237: no change is shown silent, and a read says where its history begins ─

def test_THE_MEND_a_change_with_an_empty_reply_is_given_one_from_its_ops():
    mended, did = dc.mend_empty_reply(built(op("&&", template(), RS), reply=""))
    assert did is True
    assert mended["reply"].startswith("Built “Minervini Trend Template” on the price chart, drawing Trend Template Pass.")
    kept, did = dc.mend_empty_reply(built(template(), reply="I built Minervini's template."))
    assert did is False and kept["reply"] == "I built Minervini's template."
    # (2026-12-04 re-measure, T042 / T149) an answer with no `reply` at all shipped with nothing said: the door writes it,
    # from the build's own facts, on every attempt; an EMPTY one only on the last (the gate sends it back before)
    unsaid = {k: v for k, v in built(template()).items() if k != "reply"}
    written, did = dc.mend_empty_reply(unsaid)
    assert did is True and written["reply"].startswith("Built “Minervini Trend Template”")
    assert dc.mend_empty_reply(built(template(), reply=""), final=False)[1] is False
    question = {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "clarify", "ops": [],
                "questions": [{"id": "q", "text": "Which?"}]}
    assert dc.mend_empty_reply(question) == (question, False)


def test_THE_NOTE_the_rs_rating_read_says_where_its_history_begins():
    rating = next(e for e in dc.named_indicators.entries() + dc.named_indicators.held_names()
                  if dc.named_indicators.formula_read(e) == "EV-FRR-D0")
    note = dc.built_in_read_notes({"disposition": "change"}, [rating])[0]["text"]
    assert "(EV-FRR-D0); its history begins with the first night UCT recorded it (recording began 2026-11-29)" in note
    assert dc.history_clause("UCT's rating (as recorded; history begins on 2026-11-29); more") == "history begins on 2026-11-29"
    assert dc.history_clause("no word of it") is None


CHART = {"sym": "AAPL", "tf": "D"}


def test_AT_THE_DOOR_T237_is_repaired_to_minervinis_rule_and_the_silent_repair_is_said(conv, clean_env, model):
    first = env(0, [create([{"key": "pass", "label": "Trend Template Pass", "tree": op("&&", template(low=1.25), RS)}],
                           name="Minervini Trend Template")], reply="Built the template.")
    second = env(0, [create([{"key": "pass", "label": "Trend Template Pass", "tree": op("&&", template(), RS)}],
                            name="Minervini Trend Template")], reply="")
    client = model([emits(first), emits(second)])
    r = conv.converse(T237, user_id="u1", view=empty_view(0), chart=CHART, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 2, r
    assert r["usage"]["repair_gate"] == "envelope:house-rule-dropped"
    assert r["reply"].startswith("Built “Minervini Trend Template”")
    said = " ".join(a["text"] for a in r["envelope"]["assumptions"] if a.get("by") == "uct")
    assert "recording began 2026-11-29" in said
