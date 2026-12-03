"""(2026-12-03 regression re-check of the Create Indicator door) six classes of fault, each held as a rule about the SHAPE
of what was built or said, never one request.

  1. A NUMBER USED AS A YES/NO (T057). "Within the last N bars" written as a bare ``barssince(X, n)`` under ``&&``: a count
     is 0 (NO) on its event bar and YES on every other, so the signal was the opposite of the words.
     ``check_yes_no_conditions`` asks the formula table's own ``yields`` resolver (``scan_definition.is_boolean_tree``).
     HARD.
  2. A TIME WINDOW COUNTED AS STAMP GAPS (T122, the JavaScript lane). "30 minutes below" on 5-minute bars counted the
     minutes between bar stamps from 0 and needed 7 closes. A contract rule (rule 13): N minutes on M-minute bars is N / M
     closes. Prompt rule, railed on its text.
  3. A NAMED SMOOTHING SWAPPED FOR A LOOKALIKE (T046). Twiggs Money Flow was built with a 21-bar EMA; Twiggs' published
     smoothing is Wilder's. It is now a checked library entry, so the named-formula gate holds its smoothing.
  4. AN INVENTED READ SUFFIX (T177). ``<read>@<the chart's own symbol>`` is the plain read (mended, never refused); a
     schema refusal tells the model the exact spelling; the member never reads "the change format".
  5. A DECLINE'S REASON CUT TO A FRAGMENT (T287). The held-data corrector cut the reason's opening sentence by its words
     ("Fund holdings data."). A decline's reason is never cut now.
  6. ASKED WHAT THE WORDS ALREADY SAID (T242). A prompt rule (what the words state is settled; default the rest and say
     so), railed on its text.

Every request below is paraphrased; every tree is written here by hand in the shape the grading recorded. No paid calls.
"""
from __future__ import annotations

import pathlib

import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as dc
from api.services import named_indicators as ni
from tests.test_door_variety_rule_classes_dec2 import N, S, back, call, create, marker, one, op, patch, refused_by
from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ROOT = pathlib.Path(__file__).resolve().parents[1]
CHART = {"sym": "AAPL", "tf": "D"}
GATE = "envelope:number-as-yes-no"


# ── 1. a number used as a yes/no ─────────────────────────────────────────────

RS = op("/", S("close"), {"type": "sym", "value": "SPY", "args": [S("close")]})
RS_HIGH = op(">=", RS, call("highest", RS, N(252)))
H52 = call("highest", S("high"), N(252))
BAND = op("&&", op("<=", op("*", N(0.85), H52), S("close")), op("<=", S("close"), op("*", N(0.95), H52)))
#: what the re-check built: the count bare under &&, its "< 5" dropped
T057_BUILD = op("&&", call("barssince", RS_HIGH, N(5)), BAND)
T057_RIGHT = op("&&", op("<", call("barssince", RS_HIGH, N(500)), N(5)), BAND)


@pytest.mark.parametrize("tree, said", [
    (T057_BUILD, "COUNT of bars"),                                                   # the finding
    (op("!", call("barssince", RS_HIGH, N(5))), "COUNT of bars"),                    # under !
    (op("||", BAND, call("barssince", RS_HIGH, N(5))), "COUNT of bars"),             # under ||, second
    (op("?:", call("barssince", RS_HIGH, N(5)), N(1), N(0)), "COUNT of bars"),        # as the ?: condition
    (op("&&", call("valuewhen", RS_HIGH, S("close"), N(5)), BAND), "held since"),     # a value held since an event
    (op("&&", S("close"), BAND), "a number"),                                        # a price
    (op("&&", op("-", S("close"), S("open")), BAND), "a number"),                    # arithmetic
    (op("&&", call("sma", S("volume"), N(50)), BAND), "a number"),                    # an average
    (op("&&", back(1, call("barssince", RS_HIGH, N(5))), BAND), "COUNT of bars"),     # under an offset
    (op("&&", N(5), BAND), "a number"),                                               # a literal other than 0 / 1
])
def test_THE_FINDING_a_number_where_a_yes_no_belongs_is_refused(tree, said):
    got = refused_by(dc.check_yes_no_conditions, one("Signal", tree))
    assert got is not None and got.gate == GATE, tree
    assert said in got.detail and "must be a yes/no" in got.detail


def test_THE_REPAIR_writes_the_comparison_the_words_mean():
    detail = refused_by(dc.check_yes_no_conditions, one("Signal", T057_BUILD)).detail
    assert "within the last N bars, this one included: barssince(X, n) < N" in detail
    assert "barssince(X, n) == 0" in detail and "barssince(X, n) >= N" in detail
    assert "NO on the event bar and YES on every other bar" in detail


@pytest.mark.parametrize("tree", [
    T057_RIGHT,                                                                      # the comparison the words mean
    op("&&", call("crossOver", S("close"), call("sma", S("close"), N(20))), call("rising", S("close"), N(3))),
    op("?:", RS_HIGH, N(1), N(0)),                                                   # cond ? 1 : 0
    op("&&", op("?:", RS_HIGH, N(1), N(0)), BAND),                                   # ... used as a yes/no
    op("&&", S("showSignals"), BAND),                                                # a member's 0/1 setting
    op("&&", {"type": "sym", "value": "SCR:STAGE2", "args": [S("close")]}, BAND),    # a UCT data flag (1 / 0)
    op("&&", op("!", call("na", call("pivothigh", S("high"), N(5), N(5)))), BAND),   # !na(...)
    op("&&", back(1, RS_HIGH), BAND),                                                # a yes/no a bar back
    op("&&", N(1), BAND),                                                            # a 0/1 literal
    op("&&", {"type": "tf", "value": "W", "args": [RS_HIGH]}, BAND),                  # a yes/no on weekly bars
    op("?:", BAND, S("close"), op("/", N(0), N(0))),                                 # a value where, else blank
    # a latch: a running value that starts as a yes/no and steps as one ("in a long" until the exit)
    op("&&", call("accum", N(0), op("?:", RS_HIGH, N(1), op("?:", op("<", S("close"), H52), N(0), S("self"))), N(300)),
       BAND),
])
def test_CONTROL_a_yes_no_by_the_table_a_setting_a_data_flag_and_a_latch_pass(tree):
    assert refused_by(dc.check_yes_no_conditions, one("Signal", tree)) is None, tree


UP = op(">", S("close"), S("open"))
#: a running value's own name, with its keys in the other order (a model's JSON keeps no key order)
SELF_REORDERED = {"name": "self", "type": "series"}


@pytest.mark.parametrize("tree", [
    op("&&", op("?:", S("useFilter"), S("trendOk"), N(1)), UP),                    # an output read by its key, or 1
    op("&&", op("?:", S("useWeekly"), S("weeklySig"), S("dailySig")), UP),          # one of two outputs by a setting
    op("&&", op("?:", S("useStage"), {"type": "sym", "value": "SCR:STAGE2", "args": [S("close")]}, N(1)), UP),
    op("&&", op("?:", S("useA"), S("flagB"), N(1)), UP),                            # a setting's own 0/1
    op("&&", op("?:", op(">", S("volume"), N(0)), call("crossOver", S("close"), call("sma", S("close"), N(20))),
                op("/", N(0), N(0))), UP),                                          # a cross, else blank
    op("&&", call("accum", N(0), op("?:", RS_HIGH, N(1), op("?:", op("<", S("close"), H52), N(0), SELF_REORDERED)),
                  N(300)), UP),                                                     # the latch, keys reordered
])
def test_REVIEW_F1_CONTROL_a_choice_between_untyped_leaves_passes_as_each_leaf_does_alone(tree):
    """(review of #3809, F1) a leaf no table can type is a 0/1 to the resolver wherever it sits: inside a ?: under &&
    exactly as bare."""
    assert refused_by(dc.check_yes_no_conditions, one("Signal", tree)) is None, tree


@pytest.mark.parametrize("tree", [
    op("&&", op("?:", S("useA"), call("barssince", RS_HIGH, N(5)), N(1)), UP),      # a count in one arm
    op("&&", op("?:", S("useA"), S("close"), N(1)), UP),                            # a price in one arm
    op("&&", op("?:", S("useA"), op("-", S("close"), S("open")), N(1)), UP),        # arithmetic in one arm
    op("&&", call("accum", N(0), op("+", S("self"), N(1)), N(300)), UP),            # a running COUNT is no latch
])
def test_REVIEW_F1_a_number_in_any_arm_is_still_refused(tree):
    got = refused_by(dc.check_yes_no_conditions, one("Signal", tree))
    assert got is not None and got.gate == GATE, tree


def _coloured(when):
    return patch(create([{"key": "line", "label": "Line", "tree": call("sma", S("close"), N(20))}]),
                 {"op": "set_color_states", "output": "line", "states": [{"when": when, "color": "#089981"}],
                  "otherwise": "#f23645"})


def test_REVIEW_F3_a_colour_state_drawn_on_a_number_is_refused_and_on_an_output_key_is_not():
    got = refused_by(dc.check_yes_no_conditions, _coloured(op("-", S("close"), S("open"))))
    assert got is not None and got.gate == GATE and "colour state" in got.detail
    assert refused_by(dc.check_yes_no_conditions, _coloured(S("bullish"))) is None          # another output, by key
    assert refused_by(dc.check_yes_no_conditions, _coloured(UP)) is None                    # a comparison


def test_a_marker_or_a_yes_no_alert_on_a_count_is_refused_and_on_a_pivot_price_is_not():
    count = call("barssince", RS_HIGH, N(5))
    got = refused_by(dc.check_yes_no_conditions, patch(create([{"key": "sig", "label": "S", "tree": count}]), marker("sig")))
    assert got is not None and got.gate == GATE and "marker" in got.detail
    alert = {"op": "request_alert", "output": "sig", "triggerPolicy": "becomes_true"}
    got = refused_by(dc.check_yes_no_conditions, patch(create([{"key": "sig", "label": "S", "tree": count}]), alert))
    assert got is not None and "alert" in got.detail
    # CONTROLS: a pivot's price is blank off its event (the marker marks the pivots); a yes/no; a number alert
    pivot = call("pivothigh", S("high"), N(5), N(5))
    assert refused_by(dc.check_yes_no_conditions, patch(create([{"key": "p", "label": "P", "tree": pivot}]), marker("p"))) is None
    assert refused_by(dc.check_yes_no_conditions, patch(create([{"key": "s", "label": "S", "tree": RS_HIGH}]), marker("s"))) is None
    numeric = {"op": "request_alert", "output": "v", "condition": "above", "threshold": 5}
    assert refused_by(dc.check_yes_no_conditions, patch(create([{"key": "v", "label": "V", "tree": count}]), numeric)) is None


def test_every_checked_library_formula_passes_so_the_named_gate_and_this_one_never_disagree():
    for e in ni.entries():
        for o in e["outputs"]:
            assert refused_by(dc.check_yes_no_conditions, patch(create([{"key": "x", "label": "x", "tree": o["tree"]}],
                                                                       placement="pane"))) is None, (e["id"], o["key"])


def test_THE_GATE_is_hard_with_a_sentence_of_its_own():
    assert GATE in dc.GUARD_REFUSALS and GATE not in dc.SOFT_GATES
    assert "number" in dc.GUARD_REFUSALS[GATE] and "yes or no" in dc.GUARD_REFUSALS[GATE]


def test_AT_THE_DOOR_a_bare_count_is_repaired_to_the_comparison(conv, clean_env, model):
    first = env(0, [create([{"key": "sig", "label": "RS high, off the high", "tree": T057_BUILD}])],
                reply="Marks a fresh RS-line high in the last 5 sessions while price is 5-15% under its 52-week high.")
    second = env(0, [create([{"key": "sig", "label": "RS high, off the high", "tree": T057_RIGHT}])],
                 reply="Marks a fresh RS-line high in the last 5 sessions while price is 5-15% under its 52-week high.")
    client = model([emits(first), emits(second)])
    r = conv.converse("relative strength line at a fresh 52 week high within the past 5 sessions while price sits 5 to "
                      "15% under its high", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2, r
    assert r["usage"]["repair_gate"] == GATE


# ── 2. a time window below a day is a count of closes (the JavaScript lane's contract) ──

def test_THE_CONTRACT_says_a_time_window_is_n_over_m_closes_never_stamp_gaps():
    text = (ROOT / "api/data/script_lane_contract.md").read_text(encoding="utf-8")
    rule = next(line for line in text.splitlines() if line.startswith("13. "))
    assert "N minutes on M-minute bars is N / M bars, each a CLOSE" in rule
    assert "6 closes below it" in rule and "Never time the streak by the minutes BETWEEN bar stamps" in rule
    assert "needs one bar more than asked" in rule and "30 minutes, 6 bars on a 5-minute chart" in rule


def test_THE_CONTRACT_reaches_the_lanes_prompt():
    from api.services import script_js_conversation as js
    assert "A TIME WINDOW BELOW A DAY IS A COUNT OF CLOSES" in js.contract()


# ── 3. a named smoothing is the published one ────────────────────────────────

def _ad(trh, trl):
    return op("?:", op("==", trh, trl), N(0),
              op("*", op("/", op("-", op("-", S("close"), trl), op("-", trh, S("close"))), op("-", trh, trl)), S("volume")))


TRH = call("max", S("high"), back(1, S("close")))
TRL = call("min", S("low"), back(1, S("close")))
#: what the re-check built: Twiggs' true range, smoothed with a 21-bar EMA
T046_BUILD = op("/", call("ema", _ad(TRH, TRL), N(21)), call("ema", S("volume"), N(21)))


def test_twiggs_money_flow_is_a_checked_entry_with_wilders_smoothing():
    e = ni.entry("twiggs_money_flow")
    assert e is not None and e in ni.entries()
    formula = e["outputs"][0]["formula"]
    assert formula.startswith("rma(") and "/ rma(volume, {length})" in formula and "ema(" not in formula.replace("rma(", "")
    assert e["params"][0]["default"] == 21
    assert "Wilder" in e["evidence"]["published"]["says"] and e["evidence"]["published"]["by"] == "Colin Twiggs"


def test_the_words_reach_the_entry(conv):
    r = conv.understand_turn("twiggs money flow 21", CHART)
    assert r["refusal"] is None and [x["id"] for x in r["named"]] == ["twiggs_money_flow"], r


def test_the_checked_formula_is_accepted_and_the_ema_lookalike_is_not(conv):
    e = ni.entry("twiggs_money_flow")
    own = e["outputs"][0]
    conv.check_named(patch(create([{"key": own["key"], "label": own["label"], "tree": own["tree"]}], placement="pane")),
                     None, [e])
    with pytest.raises(conv._Refused) as caught:
        conv.check_named(patch(create([{"key": "tmf", "label": "TMF", "tree": T046_BUILD}], placement="pane")), None, [e])
    assert caught.value.gate == conv.NAMED_GATE


def test_CONTROL_the_entry_with_rma_written_by_hand_is_accepted(conv):
    e = ni.entry("twiggs_money_flow")
    rma_build = op("/", call("rma", _ad(TRH, TRL), N(21)), call("rma", S("volume"), N(21)))
    conv.check_named(patch(create([{"key": "tmf", "label": "Twiggs Money Flow", "tree": rma_build}], placement="pane")),
                     None, [e])


# ── 4. a read pinned to the chart's own symbol ───────────────────────────────

def _read(value):
    return {"type": "sym", "value": value, "args": [S("close")]}


def _ratio_patch(value):
    return patch(create([{"key": "ratio", "label": "P/C OI", "tree": _read(value)},
                         {"key": "avg20", "label": "20-day average", "tree": call("sma", _read(value), N(20))}],
                        placement="pane"), reply="A put/call open interest ratio with its 20-day average.")


def _values(envelope):
    return [n["value"] for _w, t in dc._trees_of(envelope) for n in dc._walk(t) if n.get("type") == "sym"]


def test_THE_FINDING_a_read_pinned_to_the_charts_own_symbol_is_the_plain_read():
    mended, n = dc.mend_chart_symbol_reads(_ratio_patch("EV-FOR-D0@AAPL"), CHART)
    assert n == 2 and _values(mended) == ["EV-FOR-D0", "EV-FOR-D0"]
    assert dc.check_envelope(mended, 0, None) is not None
    with pytest.raises(dc._Refused) as caught:                                     # as written, the schema refuses it
        dc.check_envelope(_ratio_patch("EV-FOR-D0@AAPL"), 0, None)
    assert caught.value.gate == "envelope:schema"


@pytest.mark.parametrize("value", [
    "EV-FOR-D0@NVDA",          # another symbol's pin: refused by name, never rewritten to this chart's
    "EV-FRA-D0@AAPL",          # a read the vocabulary serves for a symbol pin: valid as written, left alone
    "MY:OWN_ENTRIES@AAPL",     # a member's journal series: its own chart-scoped form, never touched
    "EV-FOR-D0",               # already plain
    "AAPL",                    # a ticker
])
def test_CONTROL_another_symbol_a_valid_pin_and_the_journal_form_are_left_as_written(value):
    envelope = _ratio_patch(value)
    mended, n = dc.mend_chart_symbol_reads(envelope, CHART)
    assert n == 0 and mended is envelope


def test_THE_REPAIR_says_another_symbols_read_is_not_served_and_never_offers_the_charts_own():
    """(review of #3809, F4) an NVDA pin on an AAPL chart is told it is not served, never handed AAPL's spelling (which
    would build AAPL's ratio under an NVDA label)."""
    with pytest.raises(dc._Refused) as caught:
        dc.check_envelope(_ratio_patch("EV-FOR-D0@NVDA"), 0, None)
    assert caught.value.gate == "envelope:schema"
    assert "of another symbol (NVDA) is not served" in caught.value.detail
    assert "do not substitute the chart's symbol" in caught.value.detail
    assert "sym('EV-FOR-D0', close)" not in caught.value.detail


def test_THE_REPAIR_names_the_plain_spelling_for_a_pin_written_in_the_wrong_case():
    with pytest.raises(dc._Refused) as caught:
        dc.check_envelope(_ratio_patch("ev-for-d0@aapl"), 0, None)
    assert caught.value.gate == "envelope:schema" and "sym('EV-FOR-D0', close)" in caught.value.detail


def test_THE_REPAIR_names_the_symbol_spelling_of_a_read_served_for_another_symbol():
    with pytest.raises(dc._Refused) as caught:
        dc.check_envelope(_ratio_patch("EV-FRA-D0@nvda"), 0, None)
    assert "EV-FRA-D0@<SYMBOL> in capitals" in caught.value.detail and "sym('EV-FRA-D0', close)" in caught.value.detail


def test_THE_MEMBER_never_reads_the_plumbings_change_format():
    said = dc.REFUSALS["envelope:schema"]
    assert "change format" not in said and "nothing was changed" in said
    assert dc._Refused("envelope:schema", "ops/0: x").reason == said


def test_AT_THE_DOOR_the_pinned_read_builds_and_says_it_was_mended(conv, clean_env, model):
    answer = _ratio_patch("EV-FOR-D0@AAPL")
    client = model([emits(answer)])
    r = conv.converse("put call open interest ratio for aapl, plus a 20 day average", user_id="u1",
                      view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 1, r
    assert dc.MEND_CHART_SYMBOL_READ in (r["usage"].get("mended") or ""), r["usage"]
    assert _values(r["envelope"]) == ["EV-FOR-D0", "EV-FOR-D0"]


# ── 5. a decline's reason is never cut ───────────────────────────────────────

#: the shape of the re-check's decline: a label-like opening, the true absence, then the offer (paraphrased)
DECLINE = ("Single-fund holdings: UCT reads no 13F filings by fund, so one mutual fund's position in AAPL cannot be "
           "charted. The closest is AAPL's institutional ownership summed across all institutions, never one fund's; "
           "say the word and I'll build it.")


@pytest.mark.parametrize("reason", [
    DECLINE,
    "Fund holdings data: UCT holds no 13F filings, so the fund's AAPL position can't be shown. The closest is the "
    "all-institution total.",
    "UCT has no 13F data here, so a single fund's stake can't be drawn. The closest is the aggregate.",
    "Options chains by strike are not served — UCT has no open interest this engine can read. Closest: realised volatility.",
])
def test_THE_FINDING_a_declines_reason_is_kept_whole_and_uct_adds_its_line_after(reason):
    out = dc.with_held_data_said({"ok": False, "gate": "script:unsupported", "reason": reason})
    assert out["reason"].startswith(reason)                    # every sentence as written, separators included
    tail = out["reason"][len(reason):]
    assert tail == "" or tail.startswith(" UCT does hold")


def test_CONTROL_an_answers_false_claim_is_still_taken_out():
    reply = "This engine doesn't have institutional ownership or 13F data. I built the volume line instead."
    out = dc.with_held_data_said({"ok": True, "turn": "js", "reply": reply, "envelope": {"reply": reply, "ops": []}})
    assert "doesn't have institutional ownership" not in out["reply"] and "(EV-FHS-D0)" in out["reply"]
    assert out["envelope"]["reply"] == out["reply"]


def test_the_corrector_keeps_a_spaced_dash_between_sentences_it_leaves():
    text = "Gamma by strike is not served — Nothing else is missing. UCT has no short interest data."
    fixed, claims = cat.corrected(text)
    assert [c["ticker"] for c in claims] == ["EV-FSI-D0"]
    assert fixed.startswith("Gamma by strike is not served — Nothing else is missing.")
    kept, _ = cat.corrected(text, cut=False)
    assert kept.startswith(text + " UCT does hold")


# ── 6. what the words already say is never asked ─────────────────────────────

def test_THE_PROMPT_says_what_the_words_state_is_settled_and_the_rest_is_defaulted():
    text = dc.CONVERSE_SYSTEM_PROMPT
    assert "WHAT THE WORDS ALREADY STATE IS SETTLED: never ask about a part of the rule the request says" in text
    assert "give each part the words leave open its common default, say each default in `assumptions`" in text
    assert any("WHAT THE WORDS ALREADY STATE IS SETTLED" in b.get("text", "") for b in dc.system_blocks())
