"""(re-review of 2026-12-02 on #3701) the final-sweep gates, a second time. Each probe of the re-review, word for word,
is a rail here, with its CONTROL.

  * THE WORDING GATES FAIL SOFT (coordinator's ruling). A gate over the model's or the member's WORDING (a first-bar
    claim, the stop's event, the house rule a term names, a reply that disowns) may refuse an attempt to get a repair;
    on the LAST attempt it never dead-ends: the build ships with the claim or the disowning sentence taken out, or with
    an honest line saying what it does not do (`fail_soft`). The gates over the tree, the units and the data stay hard.
  * N1 a break, a cross or a gap below or through "it", "the stop", "the trail" or a bare "the line" is the standard
    stop's own reset. N2 a line or a level the member names ("the 50 day line", "the pivot level") is their event.
  * N3 "my entry" and "when I sell" are the member's own trades, which their journal holds (MY:OWN_ENTRIES,
    MY:OWN_EXITS); "the entry bar", "the signal bar" are no chart condition: the standard stop, with a note.
  * N4 a count of the days a monthly figure held is repaired as a COUNT of releases, never as an average.
  * N5 an indicator not named for a published term is held to its rule only when it is built like it.
  * N6 a question, a conditional, "I can", "we can", "could" offer; "I'll mark only the first bar of each run." claims.
  * N7 opposite labels on one line ("Buy" / "Sell") are refused. N8 an alternative offered after what was built is an
    offer. L3 "What each part reads is listed with it." only when it is.

No paid calls.
"""
from __future__ import annotations

import pytest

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


def create(outputs, placement="price", name="X"):
    return {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}


def patch(*ops, reply="Built it.", assumptions=()):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": reply, "assumptions": list(assumptions)}


def refused_by(fn, *args, **kw):
    try:
        fn(*args, **kw)
    except dc._Refused as exc:
        return exc
    return None


DAILY = {"sym": "AAPL", "tf": "D"}

DIST = op("-", S("close"), op("*", N(3), call("atr", S("high"), S("low"), S("close"), N(21))))
UP, DOWN = op(">", S("close"), S("self")), op("<", S("close"), S("self"))
STANDARD = call("accum", DIST, op("?:", UP, call("max", S("self"), DIST),
                                  op("?:", DOWN, op("+", S("close"), N(1)), DIST)), N(300))
STOP = patch(create([{"key": "stop", "label": "ATR Trailing Stop", "tree": STANDARD}]))
T242 = "atr trailing stop that only starts after a 20 day breakout and resets each new breakout"

EVERY = op(">", S("close"), call("sma", S("close"), N(50)))       # marks every bar it holds
CLAIMED = patch(create([{"key": "x", "label": "Cross", "tree": EVERY}]),
                reply="Built the cross marker. The arrow marks only the first bar above the 50-day average.")


def sma(n):
    return call("sma", S("close"), N(n))


def template(low=1.3):
    parts = [op(">", S("close"), sma(150)), op(">", S("close"), sma(200)), op(">", sma(150), sma(200)),
             op(">", sma(200), back(21, sma(200))), op(">", sma(50), sma(150)), op(">", sma(50), sma(200)),
             op(">", S("close"), sma(50)), op(">=", S("close"), op("*", N(low), call("lowest", S("low"), N(252)))),
             op(">=", S("close"), op("*", N(0.75), call("highest", S("high"), N(252))))]
    tree = parts[0]
    for p in parts[1:]:
        tree = op("&&", tree, p)
    return tree


T237 = "minervini trend template"
DISOWNED = patch(create([{"key": "v", "label": "AVWAP", "tree": call("vwap", S("close"))}]),
                 reply="I can only anchor to the most recent pivot. Would you like just the single anchored VWAP "
                       "instead? Say the word and I'll build that one line only.")


# ── the wording gates fail soft on the last attempt ──────────────────────────

def test_FAIL_SOFT_the_wording_gates_are_named_and_the_hard_ones_are_not():
    assert dc.SOFT_GATES == {"envelope:first-claim", "envelope:stop-variant-dropped", "envelope:house-rule-dropped",
                             "envelope:reply-disowns", "envelope:ttm-quarter",   # + T211 (#3751 F6)
                             # (#3764 re-review N4) a REPLY that presents the order book; a line NAMED for it stays hard
                             "envelope:no-data-build",
                             # (2026-12-02, H40) a house rule added to the member's own list: disclosed, never cut
                             "envelope:house-rule-added",
                             # (live re-check 2026-12-02, T129) a reply's bars the chart does not have
                             "envelope:reply-timeframe",
                             # (2026-12-02 variety set) "turns up" built as every rising bar: the member's words name it
                             "envelope:event-as-state",
                             # (#3869, 2026-12-04 verify) a removal the reply claims and the patch did not make
                             "envelope:removal-unmade",
                             # (#3869) a create whose primary line is an unasked constant: said, never refused
                             "envelope:stub-answer",
                             # (round 6, T077 / coordinator's ruling) an earlier value claimed of this bar's: soft
                             # everywhere, the assumption sentence cut and a label's read said
                             "envelope:prior-as-current",
                             # (2026-12-06, coordinator ruling, a7d0f39) lines on scales 10x apart in one new pane
                             "envelope:mixed-scale",
                             # (2026-12-07, self-verification) a new build that does not do what was asked on real bars
                             "envelope:self-verify",
                             # (2026-12-10, capability registry) a limit the registry proves false: the sentence is
                             # cut on the last attempt and what UCT serves is said
                             "envelope:false-limit",
                             # (2026-12-11, REPORT-1200 follow-up edits) an add that took away something drawn: the
                             # build ships on the last attempt with a line saying what was taken away
                             "envelope:unasked-removal"}


def test_FAIL_SOFT_a_first_claim_on_the_last_attempt_ships_with_the_claim_taken_out():
    assert refused_by(dc.check_formula_shapes, CLAIMED, "", DAILY).gate == "envelope:first-claim"   # before the last
    softened = []
    out = dc.check_formula_shapes(CLAIMED, "", DAILY, final=True, softened=softened)
    assert softened == ["envelope:first-claim"] and out["ops"] == CLAIMED["ops"]
    assert "marks only the first bar above" not in out["reply"]
    assert out["reply"] == "Built the cross marker."            # the claim's sentence out, nothing said in its place (B1)


def test_FAIL_SOFT_a_claim_in_an_assumption_is_taken_out_and_an_empty_assumption_dropped():
    answer = patch(create([{"key": "x", "label": "Cross", "tree": EVERY}]),
                   assumptions=[{"output": "x", "text": "Marks only the first bar above the average."},
                                {"output": "x", "text": "The average is a 50-bar simple average."}])
    out = dc.check_formula_shapes(answer, "", DAILY, final=True, softened=[])
    assert [a["text"] for a in out["assumptions"]] == ["The average is a 50-bar simple average."]


def test_FAIL_SOFT_the_standard_stop_in_place_of_the_members_ships_saying_which_event_it_does_not_start_on():
    assert refused_by(dc.check_formula_shapes, STOP, T242, DAILY).gate == "envelope:stop-variant-dropped"
    softened = []
    out = dc.check_formula_shapes(STOP, T242, DAILY, final=True, softened=softened)
    assert softened == ["envelope:stop-variant-dropped"] and out["ops"] == STOP["ops"]
    assert out["reply"] == ("Built it. This does not start or restart on 'a 20 day breakout'. It is the standard "
                            "trailing stop, which restarts when price closes through it.")


def test_FAIL_SOFT_a_house_rule_dropped_ships_naming_the_number_it_differs_from():
    built = patch(create([{"key": "p", "label": "Trend Template", "tree": template(low=1.25)}],
                         name="Minervini Trend Template"))
    assert refused_by(dc.check_formula_shapes, built, T237, DAILY).gate == "envelope:house-rule-dropped"
    out = dc.check_formula_shapes(built, T237, DAILY, final=True, softened=[])
    assert out["reply"] == ("Built it. This differs from Mark Minervini's published rule for 'minervini trend "
                            "template': it does not use 1.3.")


def test_FAIL_SOFT_a_disowning_reply_ships_with_the_disowning_sentences_taken_out():
    out = dc.check_formula_shapes(DISOWNED, "", DAILY, final=True, softened=[])
    assert out["reply"] == "I can only anchor to the most recent pivot."


def test_FAIL_SOFT_CONTROL_a_hard_gate_on_the_last_attempt_still_refuses():
    never = patch(create([{"key": "n", "label": "Never", "tree": op(">", S("close"), S("high"))}]))
    got = refused_by(dc.check_formula_shapes, never, "", DAILY, final=True, softened=[])
    assert got is not None and got.gate == "envelope:never-true"
    ratchet = patch(create([{"key": "s", "label": "Stop", "tree": call("accum", DIST, call("max", S("self"), DIST),
                                                                         N(300))}]))
    got = refused_by(dc.check_formula_shapes, ratchet, "3 atr trailing stop", DAILY, final=True, softened=[])
    assert got is not None and got.gate == "envelope:stop-no-reset"


CHART = {"sym": "AAPL", "tf": "D"}


def test_THE_SCRIPT_LANE_builds_the_members_stop_the_formula_lane_shipped_as_the_standard_one(monkeypatch):
    from tests.test_door_l1_final_sweep import _route
    order = []
    shipped = {"ok": True, "disposition": "change", "reply": "Built it. Not included: ...",
               "softened": [dc.STOP_VARIANT_GATE]}
    theirs = {"ok": True, "turn": "js", "disposition": "change", "reply": "Their stop."}
    assert _route(monkeypatch, order, shipped, theirs) == theirs and order == ["formula", "js"]
    order.clear()
    assert _route(monkeypatch, order, shipped, {"ok": False, "gate": "js:x"}) == shipped    # the formula build stands
    order.clear()
    plain = {"ok": True, "disposition": "change", "reply": "Built it."}
    assert _route(monkeypatch, order, plain, theirs) == plain and order == ["formula"]      # CONTROL


def test_AT_THE_DOOR_a_first_claim_on_both_attempts_is_built_with_the_claim_taken_out(conv, clean_env, model):
    answer = env(0, [create([{"key": "x", "label": "Cross", "tree": EVERY}])],
                 reply="Built the cross marker. The arrow marks only the first bar above the 50-day average.")
    client = model([emits(answer), emits(answer)])
    r = conv.converse("mark when the close is above the 50 sma", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2, r
    assert r["usage"]["repair_gate"] == "envelope:first-claim" and r["softened"] == ["envelope:first-claim"]
    # (2026-12-11) a first build also names its settings (`reply_voice_shape`), after the reply's own words
    assert r["reply"].split(" You can change these in Create Indicator, in this indicator's settings:")[0] == "Built the cross marker."
    assert "not only the first" not in r["reply"]


def test_AT_THE_DOOR_CONTROL_a_first_claim_repaired_on_the_second_attempt_is_not_softened(conv, clean_env, model):
    first = env(0, [create([{"key": "x", "label": "Cross", "tree": EVERY}])],
                reply="Built the cross marker. The arrow marks only the first bar above the 50-day average.")
    second = env(0, [create([{"key": "x", "label": "Cross", "tree": EVERY}])],
                 reply="Built the cross marker. It marks every bar above the 50-day average.")
    client = model([emits(first), emits(second)])
    r = conv.converse("mark when the close is above the 50 sma", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2 and "softened" not in r, r


# ── N1 / N2 / N3: whose event a stop starts on ───────────────────────────────

@pytest.mark.parametrize("message", [
    "chandelier stop that resets on a break below it",
    "atr trailing stop that resets on a cross below it",
    "atr trailing stop that resets on a gap down through it",
    "atr trailing stop that resets on a cross under the line",
    "atr trailing stop that resets when the close crosses back above it",
    "atr trailing stop that resets when a candle crosses below the trail",
    "atr trailing stop that resets when price gaps below it",
    "atr trailing stop that resets when price crosses below the stop and flips short",
])
def test_N1_a_break_cross_or_gap_through_the_stop_itself_is_the_standard_stop(message):
    assert dc.stop_variant_event(message) is None
    assert refused_by(dc.check_stop_resets, STOP, message) is None


@pytest.mark.parametrize("message, event", [
    ("trailing stop that starts when price crosses above the 50 day line", "price crosses above the 50 day line"),
    ("atr trailing stop that starts when price breaks above the pivot level", "price breaks above the pivot level"),
    ("trailing stop that resets when price closes below it then starts again on the next breakout",
     "the next breakout"),
])
def test_N2_a_line_or_a_level_the_member_names_is_their_event(message, event):
    assert dc.stop_variant_event(message) == event
    got = refused_by(dc.check_stop_resets, STOP, message)
    assert got is not None and got.gate == "envelope:stop-variant-dropped" and repr(event) in got.detail


@pytest.mark.parametrize("message, series", [
    ("3 atr trailing stop that starts at my entry", "MY:OWN_ENTRIES"),
    ("trailing stop that resets when i sell", "MY:OWN_EXITS"),
    ("atr stop for my entry", "MY:OWN_ENTRIES"),            # no start or reset word: still their entry (N3)
    ("trailing stop from my last exit", "MY:OWN_EXITS"),
])
def test_N3_the_members_own_trades_are_their_journals(message, series):
    assert dc.stop_event_reading(message)[0] == "own"
    got = refused_by(dc.check_stop_resets, STOP, message)
    assert got is not None and f"sym('{series}', close) > 0 on a session with one" in got.detail
    assert "close > highest(high" not in got.detail


@pytest.mark.parametrize("message, event", [
    ("atr trailing stop that starts at the entry bar", "the entry"),
    ("atr trailing stop that starts from the signal bar", "the signal"),
    ("atr trailing stop that resets on each sell signal", "each sell signal"),
    ("trailing stop that starts after my buy signal", "my buy signal"),
    ("atr trailing stop that starts on the buy signal, resets when price closes below it", "the buy signal"),
    ("trailing stop after my buy signal", "my buy signal"),  # no start or reset word (N3)
])
def test_N3_a_bar_no_chart_condition_says_is_the_standard_stop_with_a_note(message, event):
    assert dc.stop_event_reading(message) == ("unheld", event)
    assert refused_by(dc.check_stop_resets, STOP, message) is None
    note = dc.stop_event_notes(STOP, message)[0]["text"]
    assert note.startswith(f"This does not start or restart on {event!r}: no chart condition says which bar")


def test_N3_CONTROL_a_signal_of_a_named_indicator_is_a_chart_condition():
    assert dc.stop_event_reading("atr trailing stop that resets on a macd buy signal") == ("variant", "a macd buy signal")
    assert dc.stop_event_notes(STOP, "3 atr trailing stop") == []
    assert dc.stop_event_reading("rsi for my entries") == (None, None)       # no stop asked for


# ── N4: a count of releases ──────────────────────────────────────────────────

def test_N4_a_count_of_days_a_monthly_figure_held_is_repaired_as_a_count_of_releases():
    unrate = sym("EV-FUR-D0")
    tree = op(">=", call("sum", op(">", unrate, N(4)), N(6)), N(3))
    got = refused_by(dc.check_release_averages, patch(create([{"key": "s", "tree": tree}])), DAILY)
    assert got is not None and "sum(..., 6) counts the BARS a condition on EV-FUR-D0 held" in got.detail
    # a monthly release is counted in the E/V form (#3703): once from the bar it is out, a repeated month once
    assert "(valuewhenOccurrence(E, V, 0) > 4 ? 1 : 0) + (valuewhenOccurrence(E, V, 1) > 4 ? 1 : 0) + " in got.detail
    assert "Q = monthfirst && barssince(" in got.detail and "E = C || Q || (Q[1] && C[1])" in got.detail
    assert "(k = 0 to 5)" in got.detail and "average" not in got.detail.lower()


# ── N5: an indicator not built like the term ─────────────────────────────────

RSI = call("rsi", S("close"), N(14))


@pytest.mark.parametrize("message", ["add an RSI pane under the minervini trend template",
                                     "next to the trend template, add a 14 rsi",
                                     "add an rsi pane; i already have the trend template on"])
def test_N5_an_unrelated_indicator_beside_the_term_is_not_held_to_its_rule(message):
    assert trader_terms.found(message)
    rsi = patch(create([{"key": "r", "label": "RSI", "tree": RSI}], name="RSI", placement="pane"))
    assert refused_by(dc.check_house_rules, rsi, message, DAILY) is None


def test_N5_CONTROL_an_indicator_built_like_the_term_is_held_whatever_its_name():
    alike = patch(create([{"key": "p", "label": "Pass", "tree": template(low=1.25)}], name="Stage 2 Screen"))
    got = refused_by(dc.check_house_rules, alike, T237, DAILY)
    assert got is not None and got.gate == "envelope:house-rule-dropped"
    assert not trader_terms.resembles(trader_terms.term("trend_template"), [RSI], "D")
    assert trader_terms.resembles(trader_terms.term("trend_template"), [template(low=1.25)], "D")


def test_N5_on_my_template_a_new_indicator_built_like_it_is_the_members_own_and_not_held():
    # H2 stands with N5: "my trend template" names the member's own one, so a new indicator built like it but not named
    # for it (their screen of their own numbers) is theirs; only one NAMED for the term is held
    alike = patch(create([{"key": "p", "label": "Pass", "tree": template(low=1.25)}], name="Stage 2 Screen"))
    assert refused_by(dc.check_house_rules, alike, "turn my minervini trend template into a screen", DAILY) is None


# ── N6: an offer ─────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text", ["I can switch it to mark only the first cross.",
                                  "I'll mark only the first cross if you'd like.",
                                  "Want me to mark only the first cross instead?",
                                  "I will mark only the first bar if you prefer.",
                                  "We can mark only the first bar instead.",
                                  "Should it mark only the first cross?"])
def test_N6_an_offer_is_no_claim(text):
    assert dc.first_claim_clauses(text) == []


@pytest.mark.parametrize("text, claim", [
    ("I'll mark only the first bar of each run.", "I'll mark only the first bar of each run."),
    ("It marks only the first cross, and if you'd rather every bar, say so.", "It marks only the first cross"),
    ("It marks only the first cross, and I could mark every bar instead.", "It marks only the first cross"),
])
def test_N6_CONTROL_a_statement_is_a_claim_and_what_comes_before_an_offer_is_still_said(text, claim):
    assert dc.first_claim_clauses(text) == [claim]


# ── N7 / N8 / L3 ─────────────────────────────────────────────────────────────

COND = op(">", S("close"), sma(20))


@pytest.mark.parametrize("labels", [("Buy", "Sell"), ("Long entry", "Short entry"), ("Breakout", "Breakdown"),
                                    ("Upper band", "Lower band")])
def test_N7_opposite_labels_on_one_line_are_refused(labels):
    built = patch(create([{"key": "a", "label": labels[0], "tree": COND}, {"key": "b", "label": labels[1],
                                                                             "tree": COND}]))
    got = refused_by(dc.check_same_line_twice, built)
    assert got is not None and got.gate == "envelope:same-line-twice"


def test_N7_CONTROL_one_meaning_under_two_names_passes():
    built = patch(create([{"key": "a", "label": "Buy signal", "tree": COND},
                          {"key": "b", "label": "Buy alert", "tree": COND}]))
    assert refused_by(dc.check_same_line_twice, built) is None


def test_N8_an_alternative_offered_after_what_was_built_is_an_offer():
    built = patch(create([{"key": "s", "label": "SMA", "tree": sma(20)}]),
                  reply="Built a 20 SMA. Would you like an EMA instead?")
    assert refused_by(dc.check_reply_disowns, built) is None
    assert refused_by(dc.check_reply_disowns, DISOWNED).gate == "envelope:reply-disowns"     # CONTROL


def test_L3_what_each_part_reads_is_said_only_when_each_part_has_its_note():
    line = sma(20)
    bare = patch(create([{"key": "a", "label": "Line", "tree": line}]), reply="")
    assert dc.mend_empty_reply(bare)[0]["reply"] == "Built “X” on the price chart, drawing Line."
    noted = patch(create([{"key": "a", "label": "Line", "tree": line}]), reply="",
                  assumptions=[{"output": "a", "text": "A 20-bar simple average of the close."}])
    assert dc.mend_empty_reply(noted)[0]["reply"].endswith("drawing Line. What each part reads is listed with it.")


# ── round 3: the fail-soft paths ─────────────────────────────────────────────
# B1 a first-claim that ships says nothing in place of the claim, and a first written another way is no false claim.
# B2 soft cuts take out WHOLE sentences. B3 every hard rule runs on the last attempt. B4 the member's own stop below a
# day reads the journal inside the last finished day. L1 an aside in brackets is no offer. L2 a conditional caveat is
# no disowning. L3 "on my entries" is the stop's only when it is said of the stop.

CLAIM = "Built the cross marker. The arrow marks only the first bar above the 50-day average."
COND20 = op(">", S("close"), call("sma", S("close"), N(20)))
NORESET = call("accum", DIST, call("max", S("self"), DIST), N(300))
BREAKOUT = "atr trailing stop that starts on a 20 day breakout"


@pytest.mark.parametrize("tree", [
    op("&&", EVERY, op("<=", back(1, S("close")), back(1, call("sma", S("close"), N(50))))),
    op("&&", EVERY, op("<", back(1, S("close")), call("sma", back(1, S("close")), N(50)))),
    op(">", EVERY, back(1, EVERY)),
    op("&&", EVERY, op("==", back(1, EVERY), N(0))),
    op(">", call("change", EVERY), N(0)),
], ids=["X && close[1] <= sma[1]", "X && close[1] < sma(close[1])", "X > X[1]", "X && X[1] == 0", "change(X) > 0"])
def test_B1_a_first_written_another_way_is_no_false_claim(tree):
    claimed = patch(create([{"key": "x", "label": "Cross", "tree": tree}]), reply=CLAIM)
    assert refused_by(dc.check_first_claims, claimed) is None


@pytest.mark.parametrize("tree", [
    EVERY,
    op("&&", EVERY, op(">", back(1, S("close")), N(0))),
    op("&&", EVERY, op(">", back(1, S("close")), back(1, call("sma", S("close"), N(50))))),
], ids=["every bar", "X && close[1] > 0", "X && the same on the bar before"])
def test_B1_CONTROL_a_condition_that_holds_on_every_bar_is_still_refused(tree):
    claimed = patch(create([{"key": "x", "label": "Cross", "tree": tree}]), reply=CLAIM)
    assert refused_by(dc.check_first_claims, claimed).gate == "envelope:first-claim"


@pytest.mark.parametrize("reply, kept", [
    ("Built arrows on the 20 SMA. Arrows mark only the first close above it.", "Built arrows on the 20 SMA."),
    ("Built arrows. Only the first bar of each run is marked.", "Built arrows."),
])
def test_B2_a_first_claim_comes_out_as_its_whole_sentence_and_nothing_is_said_in_its_place(reply, kept):
    answer = patch(create([{"key": "above", "label": "Above", "tree": COND20}]), reply=reply)
    softened = []
    out = dc.fail_soft(answer, dc.check_first_claims, final=True, softened=softened)
    assert softened == ["envelope:first-claim"] and out["reply"] == kept
    assert refused_by(dc.check_first_claims, out) is None


@pytest.mark.parametrize("reply, gone", [
    ("Arrows mark only the first close above the SMA, but I can also mark every close.",
     "but I can also mark every close"),
    ("Built it — it marks only the first bar — and colours it green.", "— —"),
    ("Marks only the first bar. Note: only the first bar is marked, the rest are skipped.", "the rest are skipped"),
])
def test_B2_a_reply_that_is_all_claim_is_mended_never_garbled(reply, gone):
    answer = patch(create([{"key": "above", "label": "Above", "tree": COND20}]), reply=reply)
    out = dc.fail_soft(answer, dc.check_first_claims, final=True, softened=[])
    assert gone not in out["reply"] and "only the first" not in out["reply"]
    assert out["reply"].startswith("Built") and "not only the first" not in out["reply"]


def test_B2_an_untrusted_assumption_that_is_all_claim_is_dropped_whole():
    answer = patch(create([{"key": "above", "label": "Above", "tree": COND20}]), reply="Built arrows.",
                   assumptions=[{"output": "above", "text": {
                       "untrusted_text": "It marks only the first close above the SMA; later closes are skipped."}}])
    out = dc.fail_soft(answer, dc.check_first_claims, final=True, softened=[])
    assert out["assumptions"] == [] and out["reply"] == "Built arrows."


def test_B3_a_stop_that_never_resets_is_refused_on_the_last_attempt_beside_a_softened_one():
    two = patch(create([{"key": "stop", "label": "Stop", "tree": STANDARD},
                        {"key": "stop2", "label": "Stop 2", "tree": NORESET}]))
    assert refused_by(dc.check_formula_shapes, two, BREAKOUT, DAILY).gate == "envelope:stop-variant-dropped"
    got = refused_by(dc.check_formula_shapes, two, BREAKOUT, DAILY, final=True, softened=[])
    assert got is not None and got.gate == "envelope:stop-no-reset"
    got = refused_by(dc.fail_soft, two, dc.check_stop_resets, BREAKOUT, final=True, softened=[])
    assert got is not None and got.gate == "envelope:stop-no-reset"


def test_B3_CONTROL_the_standard_stop_alone_ships_once_with_its_note():
    softened = []
    out = dc.check_formula_shapes(STOP, BREAKOUT, DAILY, final=True, softened=softened)
    assert softened == ["envelope:stop-variant-dropped"]
    assert out["reply"].count("This does not start or restart on 'a 20 day breakout'.") == 1


def test_B3_every_house_rule_held_is_said_not_only_the_first(monkeypatch):
    real = trader_terms.found

    def twice(message):
        hits = real(message)
        return hits + [{**h, "wrote": h["wrote"].upper()} for h in hits]
    monkeypatch.setattr(trader_terms, "found", twice)
    built = patch(create([{"key": "p", "label": "Trend Template", "tree": template(low=1.25)}],
                         name="Minervini Trend Template"))
    out = dc.check_formula_shapes(built, T237, DAILY, final=True, softened=[])
    assert out["reply"] == ("Built it. This differs from Mark Minervini's published rule for 'minervini trend "
                            "template': it does not use 1.3. This differs from Mark Minervini's published rule for "
                            "'MINERVINI TREND TEMPLATE': it does not use 1.3.")


OWN_ENTRY = "atr stop for my entry"
HOURLY = {"sym": "AAPL", "tf": "60"}


def own_stop(read):
    return call("accum", op("/", N(0), N(0)), op("?:", op(">", read, N(0)), DIST, call("max", S("self"), DIST)),
                N(300))


def test_B4_the_members_own_stop_below_a_day_is_repaired_inside_the_last_finished_day():
    got = refused_by(dc.check_stop_resets, STOP, OWN_ENTRY, HOURLY)
    assert got.gate == "envelope:stop-variant-dropped"
    assert "tf(sym('MY:OWN_ENTRIES', close), 'D') > 0" in got.detail
    built = patch(create([{"key": "s", "label": "Stop", "tree": own_stop(
        {"type": "tf", "value": "D", "args": [sym("MY:OWN_ENTRIES")]})}]))
    assert refused_by(dc.check_data_reads, built, HOURLY) is None
    assert refused_by(dc.check_stop_resets, built, OWN_ENTRY, HOURLY) is None
    assert dc.stop_event_notes(built, OWN_ENTRY, HOURLY) == [{"text": (
        "It draws from your first journal entry in this symbol: before one it draws nothing. Your journal is read on "
        "daily bars, so below a day the stop starts on the first bar of the session after the entry.")}]


def test_B4_CONTROL_on_a_daily_chart_the_journal_is_read_as_it_is():
    got = refused_by(dc.check_stop_resets, STOP, OWN_ENTRY, DAILY)
    assert "sym('MY:OWN_ENTRIES', close) > 0 on a session with one)" in got.detail and "tf(sym(" not in got.detail
    built = patch(create([{"key": "s", "label": "Stop", "tree": own_stop(sym("MY:OWN_ENTRIES"))}]))
    assert refused_by(dc.check_data_reads, built, HOURLY).gate == "envelope:data-read-placement"   # bare, below a day
    assert dc.stop_event_notes(built, OWN_ENTRY, DAILY) == [{"text": (
        "It draws from your first journal entry in this symbol: before one it draws nothing.")}]
    assert dc.stop_event_notes(STOP, OWN_ENTRY, DAILY) == []         # the standard stop reads no journal


def test_L1_an_aside_in_brackets_never_makes_the_claim_an_offer():
    assert dc.first_claim_clauses(
        "Marks only the first bar where RSI crosses 30 (if you prefer 20, change the setting).") == [
        "Marks only the first bar where RSI crosses 30 (if you prefer 20, change the setting)."]   # as said (H1)


def test_L2_a_conditional_caveat_is_no_disowning():
    said = "Three VWAPs from the swing lows. The lines would be identical if the lows coincide, so check them."
    vwaps = patch(create([{"key": "v", "label": "SMA", "tree": call("vwap", S("close"))}]), reply=said)
    assert refused_by(dc.check_reply_disowns, vwaps) is None
    assert dc.check_formula_shapes(vwaps, "", DAILY, final=True, softened=[])["reply"] == said
    same = patch(create([{"key": "v", "label": "SMA", "tree": call("vwap", S("close"))}]),
                 reply="All three lines would be the same VWAP.")
    assert refused_by(dc.check_reply_disowns, same).gate == "envelope:reply-disowns"     # CONTROL


@pytest.mark.parametrize("message, kind", [
    ("rsi on my entries plus a 3 atr trailing stop", None),
    ("atr trailing stop, and mark my entries on the chart", None),
    ("atr stop for my entry", "own"),
    ("3 atr trailing stop that starts at my entry", "own"),
])
def test_L3_my_entries_are_the_stops_only_when_said_of_the_stop(message, kind):
    assert dc.stop_event_reading(message)[0] == kind


# ── round 4: H1 a claim with an aside in brackets is cut where the member reads it ───────────────────────────────

H1_TEXTS = [
    "Arrows mark only the first close (green) above the band.",
    "Built it. It marks only the first bar (the breakout bar) of each run.",
    "Marks only the first bar where RSI crosses 30 (if you prefer 20, change the setting).",
]


@pytest.mark.parametrize("reply", H1_TEXTS)
def test_H1_a_first_claim_with_an_aside_never_ships_over_a_tree_that_marks_every_bar(reply):
    answer = patch(create([{"key": "x", "label": "Cross", "tree": EVERY}]), reply=reply)
    assert refused_by(dc.check_formula_shapes, answer, "", DAILY).gate == "envelope:first-claim"
    softened = []
    out = dc.check_formula_shapes(answer, "", DAILY, final=True, softened=softened)
    assert softened == ["envelope:first-claim"] and "only the first" not in out["reply"]
    assert refused_by(dc.check_formula_shapes, out, "", DAILY) is None


@pytest.mark.parametrize("reply", H1_TEXTS)
def test_H1_the_clause_is_the_text_the_member_reads(reply):
    for clause in dc.first_claim_clauses(reply):
        assert clause in reply


def test_H1_a_clause_that_cannot_be_found_cuts_every_sentence_saying_only_the_first():
    assert dc._sentences_saying("Built it. Marks only the first bar. Green.", "not in it") == [
        "Marks only the first bar."]


def test_H1_a_cut_that_takes_nothing_out_fails_closed(monkeypatch):
    monkeypatch.setattr(dc, "_sentences_saying", lambda text, part: ["(nothing the reply says)"])
    got = refused_by(dc.check_formula_shapes, CLAIMED, "", DAILY, final=True, softened=[])
    assert got is not None and got.gate == "envelope:first-claim"


SOFT_CASES = [
    ("claimed", CLAIMED, ""),
    ("stop", STOP, T242),
    ("disowned", DISOWNED, ""),
    ("template", patch(create([{"key": "p", "label": "Trend Template", "tree": template(low=1.25)}],
                              name="Minervini Trend Template")), T237),
] + [(f"h1-{i}", patch(create([{"key": "x", "label": "Cross", "tree": EVERY}]), reply=r), "")
     for i, r in enumerate(H1_TEXTS)]


@pytest.mark.parametrize("name, answer, message", SOFT_CASES, ids=[c[0] for c in SOFT_CASES])
def test_H1_whatever_is_softened_ships_clean_of_what_was_cut_and_says_what_it_noted(name, answer, message):
    """The general rail: a gate whose soft form CUTS (first-claim, reply-disowns) re-checks clean on what ships; a gate
    whose soft form is a NOTE (the stop's event, a house rule) ships saying it."""
    softened = []
    out = dc.check_formula_shapes(answer, message, DAILY, final=True, softened=softened)
    assert softened, name
    got = refused_by(dc.check_formula_shapes, out, message, DAILY)
    for gate in softened:
        if gate in ("envelope:first-claim", "envelope:reply-disowns"):
            assert got is None or got.gate != gate, (name, got.detail)
        else:
            assert "This does not start" in out["reply"] or "This differs from" in out["reply"], name


@pytest.mark.parametrize("tree", [
    op("==", back(1, EVERY), N(0)),
    op("&&", op("!", EVERY), op("==", back(1, EVERY), N(0))),
    op("&&", EVERY, op("||", op(">", S("volume"), N(0)),
                       op("<=", back(1, S("close")), back(1, call("sma", S("close"), N(50)))))),
], ids=["X[1] == 0 alone", "!X && X[1] == 0", "X && (v > 0 || the other way before)"])
def test_H1_LOW_a_bar_before_test_marks_a_first_only_beside_the_same_condition_on_this_bar(tree):
    claimed = patch(create([{"key": "x", "label": "Cross", "tree": tree}]), reply=CLAIM)
    assert refused_by(dc.check_first_claims, claimed).gate == "envelope:first-claim"


def test_H1_LOW_CONTROL_the_other_way_before_beside_a_longer_chain_is_a_first():
    tree = op("&&", op("&&", EVERY, op(">", S("volume"), N(0))),
              op("<=", back(1, S("close")), back(1, call("sma", S("close"), N(50)))))
    assert refused_by(dc.check_first_claims, patch(create([{"key": "x", "label": "Cross", "tree": tree}]),
                                                   reply=CLAIM)) is None


# ── round 5: fail closed per ROUND, never per refusal ────────────────────────────────────────────────────────────

ONLY = "Only the first bar is marked."


@pytest.mark.parametrize("reply, assumptions", [
    ("Built it. Only the first bar is marked.", [{"output": "x", "text": ONLY}]),
    ("Built it. It marks only the first bar - only the first close above the band.", []),
    ("It marks only the first bar; only the first close counts.", []),
    ("Built it.", [{"output": "x", "text": ONLY}, {"output": "x", "text": ONLY}]),
], ids=["reply + assumption", "two claims, one sentence (dash)", "two claims, one sentence (semicolon)",
        "two identical assumptions"])
def test_R5_two_refusals_of_one_sentence_are_one_cut_and_never_a_dead_end(reply, assumptions):
    answer = patch(create([{"key": "x", "label": "Cross", "tree": EVERY}]), reply=reply, assumptions=assumptions)
    assert refused_by(dc.check_formula_shapes, answer, "", DAILY).gate == "envelope:first-claim"
    softened = []
    out = dc.check_formula_shapes(answer, "", DAILY, final=True, softened=softened)
    assert softened == ["envelope:first-claim"] and out["assumptions"] == []
    assert "only the first" not in out["reply"].lower()
    assert refused_by(dc.check_formula_shapes, out, "", DAILY) is None


def test_R5_rounds_that_run_out_while_a_claim_stands_fail_closed(monkeypatch):
    monkeypatch.setattr(dc, "_SOFT_ROUNDS", 0)
    got = refused_by(dc.check_formula_shapes, CLAIMED, "", DAILY, final=True, softened=[])
    assert got is not None and got.gate == "envelope:first-claim"


def test_R5_CONTROL_rounds_that_run_out_with_only_a_note_standing_ship(monkeypatch):
    monkeypatch.setattr(dc, "_SOFT_ROUNDS", 0)
    softened = []
    out = dc.check_formula_shapes(STOP, T242, DAILY, final=True, softened=softened)
    assert out["ops"] == STOP["ops"]
    # (fail-soft LOWs, L2) it ships SAYING its note, and named as softened
    assert softened == ["envelope:stop-variant-dropped"]
    assert out["reply"] == ("Built it. This does not start or restart on 'a 20 day breakout'. It is the standard "
                            "trailing stop, which restarts when price closes through it.")


# ── fail-soft LOWs (follow-up to #3701 / #3703) ──────────────────────────────────────────────────────────────────

def test_LOW1_a_label_that_says_only_the_first_is_not_echoed_by_the_mend():
    answer = patch(create([{"key": "x", "label": "Only first cross", "tree": EVERY}]),
                   reply="Only the first cross above the SMA is marked.")
    softened = []
    out = dc.check_formula_shapes(answer, "", DAILY, final=True, softened=softened)
    assert softened == ["envelope:first-claim"] and "first" not in out["reply"].lower()
    assert refused_by(dc.check_formula_shapes, out, "", DAILY) is None


def test_LOW1_a_reply_the_cut_empties_is_mended_inside_the_round_and_re_checked(monkeypatch):
    """Whatever the mend says is checked by the next round: a mend that says only the first is cut in turn."""
    real = dc.mend_empty_reply

    def mend(candidate):
        out, mended = real(candidate)
        return ({**out, "reply": "Built it. It marks only the first bar."}, True) if mended else (out, mended)
    monkeypatch.setattr(dc, "mend_empty_reply", mend)
    answer = patch(create([{"key": "x", "label": "Cross", "tree": EVERY}]),
                   reply="Only the first cross above the SMA is marked.")
    # ONE round of one check: a mend after the round (not inside it) would ship what it said unchecked
    out = dc.fail_soft(answer, dc.check_first_claims, final=True, softened=[])
    assert out["reply"] == "Built it."
    out = dc.check_formula_shapes(answer, "", DAILY, final=True, softened=[])
    assert "only the first" not in out["reply"].lower()
    assert refused_by(dc.check_formula_shapes, out, "", DAILY) is None


@pytest.mark.parametrize("reply, kept", [
    ("It does not mark every bar. It marks only the first bar.", None),
    ("Built it. It marks only the first bar. It does not mark every bar.", "Built it."),
    ("Built it. It marks only the first bar. Check the settings.", "Built it. Check the settings."),
])
def test_LOW3_a_sentence_denying_every_bar_beside_a_refused_claim_goes_with_it(reply, kept):
    answer = patch(create([{"key": "x", "label": "Cross", "tree": EVERY}]), reply=reply)
    out = dc.check_formula_shapes(answer, "", DAILY, final=True, softened=[])
    assert "every bar" not in out["reply"] and "only the first" not in out["reply"]
    if kept is not None:
        assert out["reply"] == kept
    assert refused_by(dc.check_formula_shapes, out, "", DAILY) is None


def test_LOW3_CONTROL_a_build_that_marks_a_first_keeps_both_sentences():
    said = "It does not mark every bar. It marks only the first bar."
    first = patch(create([{"key": "x", "label": "Cross", "tree": call("crossOver", S("close"),
                                                                       call("sma", S("close"), N(50)))}]), reply=said)
    assert refused_by(dc.check_formula_shapes, first, "", DAILY) is None
    assert dc.check_formula_shapes(first, "", DAILY, final=True, softened=[])["reply"] == said


def test_LOW1_an_indicator_named_only_the_first_is_not_echoed_by_the_mend():
    answer = patch(create([{"key": "x", "label": "Cross", "tree": EVERY}], name="Only First Cross"),
                   reply="Only the first cross above the SMA is marked.")
    out = dc.check_formula_shapes(answer, "", DAILY, final=True, softened=[])
    assert out["reply"] == "Built \u201cthe indicator\u201d on the price chart, drawing Cross."
    assert refused_by(dc.check_formula_shapes, out, "", DAILY) is None
