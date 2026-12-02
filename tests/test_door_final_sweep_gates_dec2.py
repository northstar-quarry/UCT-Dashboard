"""(2026-12-02 final sweep on prod, 158 requests) the Create Indicator door's gates that dead-ended RIGHT builds, and the
three shapes that shipped WRONG ones.

  * The first-claim gate (`check_first_claims`) tripped on 13 of 158 requests and dead-ended 5, on sentences that never
    said only the first bar is marked: an OFFER of that build ("if you'd rather only mark the first new high, just say
    so", T134; "say the word if you'd rather mark only the first bar of each stretch", T137; "tell me if you'd rather it
    mark only the first such bar in a run", T067) and a DENIAL ("every bar ... is marked, not only the first", T239).
    A claim is a clause that STATES it, held to the output it names (`first_claim_clauses`, `_claim_about`).
  * T149's claim was genuine ("the arrow marks only the FIRST of the three sessions after the gap day ...") and is still
    caught; its repair dropped the offset of `offset 1 of barssince(X, n) >= barssince(E, n)` and the turn ran out of
    calls. That one-meaning shape is now given its offset (`mend_first_after_event`), and its first answer's count of the
    bars a condition held is no longer read as an average of the release (`_is_a_bar_count`).
  * T042 shipped three AVWAPs with ONE tree under three labels (`check_same_line_twice`) and a reply asking whether to
    build just one instead (`check_reply_disowns`).
  * T059's "RS-Momentum centred on 100" was 100 + (x / x[10] - 1) / 100, flat on 100 (`check_flat_around_level`).

Every tree and sentence below is written here by hand in the shape the sweep recorded (no prod reply is stored in this
repository). Each rail has its CONTROL. No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc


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


def marker(output):
    return {"op": "set_marker", "output": output, "shape": "arrowUp", "position": "belowBar", "color": "#089981"}


def patch(*ops, reply="Built it.", assumptions=()):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": reply, "assumptions": list(assumptions)}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


# ── the first-claim gate: an offer and a denial are no claim ─────────────────

RATIO = op("/", sym("SOXX"), sym("QQQ"))
NEW_HIGH = op(">=", RATIO, call("highest", RATIO, N(252)))
Z = op("/", op("-", S("spread"), call("sma", S("spread"), N(60))), call("stdev", S("spread"), N(60)))
AVWAP = call("vwapAnchor", op("/", op("+", op("+", S("high"), S("low")), S("close")), N(3)),
             op(">", sym("EV-FRG-D0"), N(0)), S("volume"))


@pytest.mark.parametrize("built", [
    # T134: the offer of the first-only build, after a dash and after a semicolon
    patch(create([{"key": "ratio", "label": "SOXX/QQQ", "tree": RATIO},
                  {"key": "newHigh", "label": "Ratio new 52-week high", "tree": NEW_HIGH}], placement="pane"),
          marker("newHigh"),
          reply="I built the ratio in its own pane with an arrow on every bar at its 252-bar high; if you'd rather only "
                "mark the first new high after a gap, just say so."),
    patch(create([{"key": "ratio", "label": "SOXX/QQQ", "tree": RATIO},
                  {"key": "newHigh", "label": "Ratio new 52-week high", "tree": NEW_HIGH}], placement="pane"),
          marker("newHigh"),
          reply="Every bar at the ratio's 252-bar high gets an arrow, so a run is marked on each of its bars. If you "
                "want only the first new high of each run, just say so."),
    # T137: an offer after a dash, and a denial in an assumption
    patch(create([{"key": "z", "label": "Z-Score", "tree": Z},
                  {"key": "zHigh", "label": "Z above +2", "tree": op(">=", Z, N(2))},
                  {"key": "zLow", "label": "Z below -2", "tree": op("<=", Z, N(-2))}], placement="pane"),
          marker("zHigh"), marker("zLow"),
          reply="A red arrow marks every bar at or above +2 and a green one every bar at or below -2 — say the word "
                "if you'd rather mark only the first bar of each stretch.",
          assumptions=[{"text": "Markers show on every bar the z-score is at or beyond 2, not only the first bar it "
                                "crosses."},
                       {"text": "Markers are drawn on EVERY bar beyond 2, not just the first bar of a stretch."}]),
    # T067: "tell me if you'd rather it mark only the first"
    patch(create([{"key": "sig", "label": "Weekly inside + daily NR7",
                   "tree": op("<=", S("high"), back(1, S("high")))}]), marker("sig"),
          reply="It marks each bar where the last closed week was an inside week and today is an NR7; tell me if you'd "
                "rather it mark only the first such bar in a run."),
    # T239: a denial
    patch(create([{"key": "av", "label": "AVWAP from earnings gap up", "tree": AVWAP},
                  {"key": "below", "label": "Close below AVWAP", "tree": op("<", S("close"), AVWAP)}]),
          marker("below"),
          reply="Every bar that closes below the line gets a red arrow.",
          assumptions=[{"text": "Every bar whose close is below the line is marked, not only the first."}]),
])
def test_THE_FINDING_an_offer_or_a_denial_of_the_first_only_build_is_no_claim(built):
    assert refused_by(dc.check_first_claims, built) is None


def test_the_clauses_that_state_it_are_the_claims():
    assert dc.first_claim_clauses("It marks only the first close above the gap high.") != []
    assert dc.first_claim_clauses("The arrow marks only the FIRST of the next 3 sessions.") != []
    for said in ("If you'd rather only mark the first, say so.", "Say the word and I'll mark only the first bar.",
                 "Every bar is marked, not only the first.", "It does not mark just the first bar.",
                 "Would you like me to mark only the first bar instead?"):
        assert dc.first_claim_clauses(said) == [], said
    # a denial far before the claim is not a denial of it
    assert dc.first_claim_clauses("It does not repaint and marks only the first bar of each run.") != []


GAP_DAY = op("&&", op(">", sym("EV-FRG-D0"), N(0)), op("!=", sym("EV-FRG-D0"), back(1, sym("EV-FRG-D0"))))
ABOVE = op(">", S("close"), S("gapHigh"))
WITHIN = op("<=", call("barssince", S("gapDay"), N(500)), N(3))
T149_SAID = [{"text": "The arrow marks only the FIRST of the three sessions after the gap day that closes above the gap "
                      "day's high, not every such bar."}]


def _t149(follow):
    return patch(create([{"key": "gapDay", "label": "Earnings gap up day", "tree": GAP_DAY},
                         {"key": "gapHigh", "label": "Gap day high",
                          "tree": call("valuewhen", S("gapDay"), S("high"), N(300))},
                         {"key": "followThrough", "label": "Closed above gap day high within 3 days", "tree": follow}],
                        name="Earnings Gap Up Follow-Through"),
                 marker("followThrough"), assumptions=T149_SAID)


def test_THE_FINDING_T149s_genuine_claim_is_still_caught_and_held_to_the_marked_output():
    every = op("&&", ABOVE, WITHIN)
    got = refused_by(dc.check_first_claims, _t149(every))
    assert got is not None and got.gate == "envelope:first-claim"
    assert got.detail.startswith("ops[0].outputs[2]")                 # the arrow's output, not the gap day
    assert "the offset 1 is what makes it the first" in got.detail


def test_THE_REPAIR_T149s_first_after_the_event_without_its_offset_is_given_it():
    # the repair as it came back: barssince(X, n) >= barssince(E, n), with no offset -- true on the gap day only
    x = op("&&", ABOVE, WITHIN)
    no_offset = op("&&", ABOVE, op("&&", WITHIN, op(">=", call("barssince", x, N(500)),
                                                    call("barssince", S("gapDay"), N(500)))))
    built = _t149(no_offset)
    assert refused_by(dc.check_first_claims, built) is not None      # as it came, it is refused
    mended, did = dc.mend_first_after_event(built)
    assert did is True and refused_by(dc.check_first_claims, mended) is None
    tree = mended["ops"][0]["outputs"][2]["tree"]
    assert tree["args"][1]["args"][1]["args"][0] == back(1, call("barssince", x, N(500)))
    assert built["ops"][0]["outputs"][2]["tree"] == no_offset          # the answer handed in is untouched


def test_CONTROL_the_mend_leaves_a_barssince_of_another_condition_alone():
    other = op("&&", ABOVE, op(">=", call("barssince", op(">", S("close"), S("open")), N(50)),
                               call("barssince", S("gapDay"), N(50))))
    assert dc.mend_first_after_event(_t149(other)) == (_t149(other), False)
    right = op("&&", op("&&", ABOVE, WITHIN), op(">=", back(1, call("barssince", op("&&", ABOVE, WITHIN), N(500))),
                                                 call("barssince", S("gapDay"), N(500))))
    assert dc.mend_first_after_event(_t149(right))[1] is False
    assert refused_by(dc.check_first_claims, _t149(right)) is None


def test_THE_FINDING_a_count_of_bars_a_condition_held_is_not_an_average_of_the_release():
    held = op("?:", op("&&", op(">", S("close"), call("valuewhen", GAP_DAY, S("high"), N(300))), WITHIN), N(1), N(0))
    counted = patch(create([{"key": "n", "tree": op(">", call("sum", held, N(3)), N(1))}]))
    assert refused_by(dc.check_release_averages, counted, {"sym": "AAPL", "tf": "D"}) is None
    # CONTROL: an average of the release itself is still refused
    averaged = patch(create([{"key": "a", "tree": call("sma", sym("EV-FUR-D0"), N(3))}], placement="pane"))
    assert refused_by(dc.check_release_averages, averaged, {"sym": "AAPL", "tf": "D"}) is not None


def test_CONTROL_an_unbound_claim_over_several_unmarked_conditions_is_not_held_to_every_one():
    two = patch(create([{"key": "a", "label": "Up", "tree": op(">", S("close"), S("open"))},
                        {"key": "b", "label": "Down", "tree": op("<", S("close"), S("open"))}]),
                reply="It marks only the first bar.")
    assert refused_by(dc.check_first_claims, two) is None
    named = patch(create([{"key": "a", "label": "Up bar", "tree": op(">", S("close"), S("open"))},
                          {"key": "b", "label": "Down bar", "tree": op("<", S("close"), S("open"))}]),
                  reply="The Up bar line marks only the first bar of a run.")
    got = refused_by(dc.check_first_claims, named)
    assert got is not None and got.detail.startswith("ops[0].outputs[0]")


# ── T042: one line under three names, and a reply that disowns it ─────────────

PIVOT = op("!", call("na", call("pivotlow", S("low"), N(10), N(10))))
VWAP_FROM_LAST = call("vwapAnchor", op("/", op("+", op("+", S("high"), S("low")), S("close")), N(3)), PIVOT, S("volume"))


def test_THE_FINDING_three_labels_on_one_tree_are_refused():
    built = patch(create([{"key": f"vwap{k}", "label": f"AVWAP from swing low {k}", "tree": VWAP_FROM_LAST}
                          for k in (1, 2, 3)]))
    got = refused_by(dc.check_same_line_twice, built)
    assert got is not None and got.gate == "envelope:same-line-twice" and "valuewhenOccurrence" in got.detail


def test_CONTROL_different_trees_a_hidden_twin_and_a_plain_read_pass():
    ok = patch(create([{"key": "a", "label": "Fast", "tree": call("sma", S("close"), N(10))},
                       {"key": "b", "label": "Slow", "tree": call("sma", S("close"), N(20))},
                       {"key": "c", "label": "Helper", "tree": call("sma", S("close"), N(10)), "hidden": True},
                       {"key": "d", "label": "Close", "tree": S("close")},
                       {"key": "e", "label": "Close again", "tree": S("close")}]))
    assert refused_by(dc.check_same_line_twice, ok) is None


def test_THE_FINDING_a_reply_asking_whether_to_build_something_else_instead_is_refused():
    built = patch(create([{"key": "vwap1", "label": "AVWAP", "tree": VWAP_FROM_LAST}]),
                  reply="I can only anchor to the most recent pivot. Would you like just the single anchored VWAP "
                        "instead? Say the word and I'll build that one line only.")
    got = refused_by(dc.check_reply_disowns, built)
    assert got is not None and got.gate == "envelope:reply-disowns"
    said = patch(create([{"key": "v", "label": "AVWAP", "tree": VWAP_FROM_LAST}]),
                 reply="All three lines would be the same VWAP from the latest pivot.")
    assert refused_by(dc.check_reply_disowns, said) is not None


@pytest.mark.parametrize("reply", [
    "I built one anchored VWAP from the latest confirmed pivot low; say the word if you'd rather anchor it elsewhere.",
    "Two lines in a pane. Want an alert on the cross too?",
    "It marks every new high; tell me if you'd rather mark only the first.",
    # (review of 2026-12-02, M2) follow-up offers, word for word as the review probed them
    "Built a 20-day SMA. Would you like me to also add an arrow only on the first cross?",
    "Built it. Do you want an alert that fires only on the close?",
    "I added the line. Would you like it shown only on daily charts?",
    "Built the RSI pane. Should I shade only the overbought zone too?",
])
def test_CONTROL_an_offer_of_an_addition_or_an_alternative_is_not_a_disowning(reply):
    assert refused_by(dc.check_reply_disowns, patch(create([{"key": "v", "tree": VWAP_FROM_LAST}]), reply=reply)) is None


def test_CONTROL_a_question_turn_is_not_judged_here():
    asked = {"disposition": "question", "ops": [], "reply": "Would you like just the single anchored VWAP?"}
    assert refused_by(dc.check_reply_disowns, asked) is None


# ── T059: a momentum line centred on 100 must move ───────────────────────────

RS = op("/", S("close"), sym("SPY"))


def test_THE_FINDING_a_ratio_less_one_divided_by_100_around_100_is_refused():
    flat = op("+", N(100), op("/", op("-", op("/", RS, back(10, RS)), N(1)), N(100)))
    got = refused_by(dc.check_flat_around_level, patch(create([{"key": "rsMom", "tree": flat}], placement="pane")))
    assert got is not None and got.gate == "envelope:flat-around-level" and "multiply by 100" in got.detail


@pytest.mark.parametrize("tree", [
    op("+", N(100), op("*", N(100), op("-", op("/", RS, back(10, RS)), N(1)))),             # 100 + 100 (x / x[10] - 1)
    op("*", N(100), op("/", RS, back(10, RS))),                                              # 100 x / x[10]
    op("+", N(100), op("/", op("-", RS, call("sma", RS, N(63))), call("stdev", RS, N(63)))),  # 100 + a z-score
    op("+", N(100), op("-", op("/", RS, back(10, RS)), N(1))),                                # moves ~0.1: not flat
])
def test_CONTROL_a_line_that_moves_around_100_passes(tree):
    assert refused_by(dc.check_flat_around_level, patch(create([{"key": "m", "tree": tree}], placement="pane"))) is None


def test_AT_THE_DOOR_the_three_shape_gates_run_with_the_others():
    chart = {"sym": "AAPL", "tf": "D"}
    twice = patch(create([{"key": f"v{k}", "label": f"AVWAP {k}", "tree": VWAP_FROM_LAST} for k in (1, 2)]))
    assert refused_by(dc.check_formula_shapes, twice, "avwaps", chart).gate == "envelope:same-line-twice"
    disowns = patch(create([{"key": "v", "tree": VWAP_FROM_LAST}]), reply="Would you like just the single VWAP instead?")
    assert refused_by(dc.check_formula_shapes, disowns, "avwaps", chart).gate == "envelope:reply-disowns"
    flat = op("+", N(100), op("/", op("-", op("/", RS, back(10, RS)), N(1)), N(100)))
    flat_built = patch(create([{"key": "m", "tree": flat}], placement="pane"))
    assert refused_by(dc.check_formula_shapes, flat_built, "rrg", chart).gate == "envelope:flat-around-level"


def test_the_flat_line_shape_is_the_models_not_a_library_entrys():
    """Where T059's shape came from: no checked formula, house term or trader term holds `(x / x[n] - 1) / 100`."""
    import json
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    for path in (root / "app/src/components/chart/builder/authoring/checkedLibrary.json", root / "api/data/trader_terms.json"):
        text = path.read_text(encoding="utf-8")
        for line in text.splitlines():
            if not line.strip().startswith("{"):
                continue
            try:
                entry = json.loads(line.rstrip(","))
            except ValueError:
                continue
            for o in entry.get("outputs") or []:
                assert refused_by(dc.check_flat_around_level,
                                  patch(create([{"key": "x", "tree": o.get("tree")}], placement="pane"))) is None, entry["id"]
