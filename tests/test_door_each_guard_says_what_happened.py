"""EACH GUARD OF THE DOOR SAYS WHAT REALLY HAPPENED.

Found by the live re-check of the day-length guard, as a member (2026-11-23, 3 of 24 requests). The assistant wrote
the days the member asked for as bars of the chart, twice; the guard refused it twice (right); and the member read:

    the assistant's change named a part of the indicator that does not exist, so nothing was offered to apply

That is FALSE. It is the member sentence of the gate `envelope:reference`, which eleven guards and the replay check
had borrowed for their own refusals. It shows only when the one repair fails too, so no check of a single answer saw
it. Measured over the 494 recorded final answers of the door: 3 were refused under that gate, and all 3 were the
day-length guard's.

Held here:
  * THE RAIL, read from the module's own syntax tree (its code, never a comment): `envelope:reference` is raised by
    `_check_references` alone; every gate of `GUARD_REFUSALS` is raised by exactly ONE function; a gate two functions
    raise is one of the two that are the same finding in two places, and nothing else; no two gates share a sentence;
  * THE RAIL CAN FAIL: one guard pointed back at `envelope:reference` turns it red, by name;
  * each guard's refusal resolves to ITS sentence, through the door's own lookup, for the member and for the model;
  * the day-length sentence is ONE string (the engine unit that lets a chart below a day build on daily bars changes
    it, and it alone);
  * ⭐⭐ U-DAILY (e96): that sentence promises a daily measure built on daily bars below a day, and THE TIE holds the
    promise to the capability (`daily_values_below_a_day`, the cross context's D, the door's vocabulary, both door
    checks passing a daily-read build); withdraw the capability and the tie names what broke;
  * the new gates are in the same class as the old one for the repair turn and for telemetry;
  * AT THE DOOR: a request refused twice by a guard tells the member what that guard found.

No paid calls: every model call is the scripted stub of ``test_p2_truth_server``.
"""
from __future__ import annotations

import ast
import copy
import json
from pathlib import Path

import pytest

from api.services import definition_conversation as dc
from tests.test_door_days_on_an_intraday_chart import DAILY_BUILD, FIVE, STAND_IN
from tests.test_door_days_on_an_intraday_chart import WORDS as DAYS_WORDS
from tests.test_door_fill_in_settings import CHART, LIVE, REPLY, SILENT
from tests.test_door_fill_in_settings import WORDS as SHARES_WORDS
from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

SOURCE = Path(dc.__file__).read_text(encoding="utf-8")
BORROWED = "envelope:reference"
THE_FALSE_SENTENCE = "the assistant's change named a part of the indicator that does not exist, so nothing was offered to apply"
#: a gate two functions raise ON PURPOSE: the same finding met in two places, so the one sentence is true in both
#: (2026-12-04) `envelope:schema` is raised by `check_envelope` (the answer fails the schema) and by `check_not_cut`
#: (the answer was cut off at the output limit, F022): the one sentence, "not in a form the chart can read ... asking
#: again usually works", is true of both
#: (2026-12-10) and, once the scan followed a gate raised through its module constant (`NAMED_GATE`,
#: `RUNNING_VALUE_GATE`): `named:formula` is raised by `check_named` and `check_named_lines_exact` (a line named for
#: a checked indicator does not hold its checked formula, read the same way in both: "did not build that named
#: indicator to UCT's checked formula" is true of each); `unsupported:running-value` by the three running-value checks
#: (`_refuse_unsettled_running_values`, `_refuse_edits_inside_linked`, `_refuse_closed_running_values`): each refuses
#: a running value the formula lane cannot hold, and "a kind of running value the assistant cannot write yet" is true
#: of each
SAME_FINDING_IN_TWO_PLACES = {"model:no-tool", "schema:node", "unsupported:scalar", "envelope:schema", "named:formula",
                              "unsupported:running-value"}


def module_gate_names(tree):
    """{NAME: gate} for every module-level `NAME = "<literal>"`: a gate raised through its constant is still raised."""
    return {node.targets[0].id: node.value.value for node in tree.body
            if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name)
            and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str)}


def raisers(source=SOURCE):
    """{gate: the top-level functions that raise `_Refused` with that gate written as a literal, OR through a
    module-level constant holding the literal (2026-12-10: `BUILD_ANSWERED_GATE` / `LIVE_VALUE_GATE` were raised by
    name, so the scan saw no owner for them and the rail went red on master). A name it cannot resolve to one literal
    (a local `gate`, a gate derived with `next(...)` from the table) is not counted: those gates are raised as literals
    too, where their owner is held."""
    tree = ast.parse(source)
    names = module_gate_names(tree)
    out = {}
    for fn in tree.body:
        if isinstance(fn, ast.FunctionDef):
            for node in ast.walk(fn):
                if not (isinstance(node, ast.Call) and getattr(node.func, "id", None) == "_Refused" and node.args):
                    continue
                first = node.args[0]
                if isinstance(first, ast.Constant) and isinstance(first.value, str):
                    out.setdefault(first.value, set()).add(fn.name)
                elif isinstance(first, ast.Name) and first.id in names:
                    out.setdefault(names[first.id], set()).add(fn.name)
    return out


def problems(raised, guard_gates, refusals):
    """Every way a guard's refusal could resolve to a sentence that is not its own."""
    out = []
    if raised.get(BORROWED, set()) != {"_check_references"}:
        out.append(f"`{BORROWED}` is raised by {sorted(raised.get(BORROWED, set()))}: only `_check_references` names a part that does not exist")
    for gate in sorted(guard_gates):
        owners = raised.get(gate, set())
        if len(owners) != 1:
            out.append(f"`{gate}` is raised by {sorted(owners)}: a guard's gate has exactly one owner")
    shared = {gate for gate, owners in raised.items() if len(owners) > 1}
    if shared != SAME_FINDING_IN_TWO_PLACES:
        out.append(f"gates raised by more than one function: {sorted(shared)}; allowed, each for a stated reason: {sorted(SAME_FINDING_IN_TWO_PLACES)}")
    for gate in sorted(raised):
        # (the answer-shape gates, `envelope:*`: the class this finding is in. A gate of another class may say its
        # own clause through `member=` over the generic sentence, which is true of whatever it refuses.)
        if gate.startswith("envelope:") and gate not in refusals:
            out.append(f"`{gate}` has no sentence of its own: the member would read the generic one")
    by_sentence = {}
    for gate, sentence in refusals.items():
        by_sentence.setdefault(sentence, []).append(gate)
    for sentence, gates in sorted(by_sentence.items()):
        if len(gates) > 1:
            out.append(f"{sorted(gates)} share one sentence")
    return out


# ── the rail ──

def test_THE_RAIL_no_guard_borrows_another_gates_sentence():
    assert problems(raisers(), dc.GUARD_REFUSALS, dc.REFUSALS) == []
    # what it read is real: sixteen guard gates (E101 added the intraday read's placement), each with its one owner, and the fourteen ways a reference can be wrong
    # (U-DAILY (e96) added the daily read's two: `check_daily_reads` had borrowed `envelope:reference`)
    raised = raisers()
    assert set(dc.GUARD_REFUSALS) <= set(raised) and len(dc.GUARD_REFUSALS) == 65  # (2026-12-12, gate audit) - envelope:false-limit (trace only)  # (2026-12-12, capable lane) + envelope:undeclared-limit  # (2026-12-12, one scale check) - envelope:mixed-scale (now advice)  # (2026-12-11, follow-up edits) + envelope:unasked-removal  # (2026-12-10, picture turns) - envelope:picture-number-unstated (now a mend)  # (2026-12-10, capability registry) + envelope:false-limit (master held 65)  # (2026-12-07 diag a8476a4) + envelope:one-sided-distance  # (2026-12-07) + envelope:self-verify  # (2026-12-06, a7d0f39 / exam class F) + envelope:mixed-scale, envelope:date-setting-asked  # (2026-12-05) + envelope:named-read-substituted  # (2026-12-04 verify, T149 + a sealed run) + envelope:stub-answer, envelope:removal-unmade  # (2026-12-03, review of #3851) + envelope:compacted-view-edit  # (2026-12-03 regression re-check, T057) + envelope:number-as-yes-no  # (2026-12-02 variety set) + envelope:breakout-includes-bar, envelope:event-as-state, envelope:within-off-by-one  # (2026-12-02, H05 / H40) + envelope:stop-flips-side, envelope:house-rule-added  # (2026-12-02, hidden set H14) + envelope:own-data-not-a-price  # (live re-check 2026-12-02, T129) + envelope:reply-timeframe  # (live re-check of 2026-12-02, T199) + envelope:release-changes  # (review of #3764, H1) + envelope:no-data-build  # (2026-12-02 live verify, T211; #3751 F6) + envelope:ttm-quarter  # (2026-12-02 final sweep, T218) + envelope:unit-scale  # (2026-12-02 final sweep, T242 / T237) + envelope:stop-variant-dropped, envelope:house-rule-dropped  # (2026-12-02 final sweep) + envelope:same-line-twice, envelope:reply-disowns, envelope:flat-around-level  # (2026-12-01, lane D1) + envelope:data-read-unserved  # (lane D2) + envelope:data-read-breadth, envelope:data-read-econ  # (lane L1) + envelope:release-average, envelope:first-claim, envelope:never-true  # (2026-12-01 re-sweep) + envelope:signal-every-bar  # (2026-12-01, sweep) + the five formula shapes and a price over a company total  # (2026-11-30) + envelope:data-read-symbol  # (2026-11-30, G6) + envelope:house-number-unused  # (2026-11-29, G1) + envelope:picture-number-unstated  # (2026-11-29) + envelope:data-read-current (E106 U7)  # (2026-11-29) + envelope:adjustable-claim  # (2026-11-29) + envelope:input-unwired, check_unwired_inputs
    assert {gate: next(iter(raised[gate])) for gate in dc.GUARD_REFUSALS} == {
        "envelope:days-as-bars": "check_day_lengths", "envelope:days-choice-in-days": "check_day_lengths",
        "envelope:date-number": "check_date_numbers", "envelope:bars-back-sign": "_refuse_negative_bars_back",
        "envelope:infinity-in-a-window": "_refuse_infinity_in_a_window",
        "envelope:event-window": "_refuse_a_value_at_an_event_that_cannot_look_back",
        "envelope:stand-in-drawn": "_refuse_a_stand_in_drawn_as_a_value",
        "envelope:compared-with-itself": "_refuse_a_reading_compared_with_itself",
        "envelope:number-for-a-value": "_refuse_a_scope_read_of_nothing",
        "envelope:reply-placeholder": "_refuse_a_placeholder_reply",
        "envelope:fill-in-drawn-bare": "_refuse_a_bare_fill_in_setting",
        "envelope:reply-silent-on-your-figure": "_refuse_a_reply_silent_on_a_figure_only_the_member_has",
        "envelope:replayed": "_converse_turn",
        "envelope:daily-read-on-days": "check_daily_reads", "envelope:daily-read-and-daily-bars": "check_daily_reads",
        # ⭐⭐ E101 (2026-11-28): the intraday read's placement
        "envelope:intraday-read-placement": "check_intraday_reads",
        # ⭐⭐ E106 (2026-11-28): a UCT data read's placement and its field
        "envelope:data-read-placement": "check_data_reads", "envelope:data-read-unserved": "check_data_reads", "envelope:input-unwired": "check_unwired_inputs", "envelope:adjustable-claim": "check_adjustable_claims", "envelope:data-field": "_check_scopes",
        # ⭐⭐ E106 Unit 7 (2026-11-29): a current level's past values
        "envelope:data-read-current": "check_current_reads",
        "envelope:named-read-substituted": "check_named_reads",
        # ⭐⭐ G6 (2026-11-30): a term built for the member's own house number uses it
        "envelope:house-number-unused": "check_house_overrides",
        # ⭐⭐ (2026-11-30): a data read of another symbol UCT does not serve that way
        "envelope:data-read-symbol": "_check_scopes",
        # ⭐⭐ (2026-12-01, capability sweep): five formula shapes that drew a wrong number under a right name
        "envelope:prior-as-current": "check_prior_reads", "envelope:blend-weights": "check_blend_weights",
        "envelope:stop-no-reset": "check_stop_resets", "envelope:rolling-base": "check_rolling_base",
        "envelope:event-after-every-bar": "check_event_windows",
        "envelope:price-over-company-total": "check_price_over_company_total",
        # (lane L1, 2026-12-02 sweep): an average of a release series, and a "only the first" read-back
        "envelope:release-average": "check_release_averages", "envelope:first-claim": "check_first_claims",
        "envelope:release-changes": "check_release_changes",
        "envelope:never-true": "check_never_true",
        # ⭐⭐ (2026-12-01 re-sweep, S010): a trade signal marks the bar its condition becomes true
        "envelope:signal-every-bar": "check_signal_transitions",
        # (lane D2, 2026-12-01): an economic series a formula never reads (PIT class L or X)
        "envelope:data-read-econ": "check_data_reads",
        # (lane D2, 2026-12-01): a Breadth Library read not served right now (not published, or not point in time)
        "envelope:data-read-breadth": "check_data_reads",
        # (2026-12-02 final sweep, T042 / T059): one line under several names, a reply that disowns its change, a flat line
        "envelope:same-line-twice": "check_same_line_twice", "envelope:reply-disowns": "check_reply_disowns",
        "envelope:flat-around-level": "check_flat_around_level",
        # (2026-12-02 final sweep, T242 / T237): the member's own stop swapped for the standard one; a published rule's number
        "envelope:stop-variant-dropped": "check_stop_resets", "envelope:house-rule-dropped": "check_house_rules",
        "envelope:unit-scale": "check_unit_scales",
        # (review of #3764, H1): data nobody holds, with no stand-in, builds nothing
        "envelope:no-data-build": "check_no_data_builds",
        # (live re-check 2026-12-02, T129): a reply never describes bars this chart does not have
        "envelope:reply-timeframe": "check_reply_timeframe",
        # (2026-12-02 live verify, T211; #3751 F6): a quarter's value from trailing-twelve-month reads
        "envelope:ttm-quarter": "check_ttm_quarter",
        # (2026-12-02 variety set): a breakout's window holding its own bar, an event built as a state, a window one bar long
        "envelope:breakout-includes-bar": "check_breakout_windows", "envelope:event-as-state": "check_event_words",
        "envelope:within-off-by-one": "check_within_windows",
        # (2026-12-02, hidden set H14): a member's own journal series used as a price
        "envelope:own-data-not-a-price": "check_own_data_units",
        # (2026-12-02, hidden set H05 / H40): a one-sided stop built as the flip; a house rule added to the member's list
        "envelope:stop-flips-side": "check_stop_side", "envelope:house-rule-added": "check_house_extras",
        "envelope:one-sided-distance": "check_one_sided_distance",
        # (2026-12-03 regression re-check, T057): a count, a price or a sum used as a yes/no
        "envelope:number-as-yes-no": "check_yes_no_conditions",
        # (2026-12-03, review of #3851): a part of the indicator left out of a compacted view, edited blind
        "envelope:compacted-view-edit": "check_compacted_edits",
        # (2026-12-04 verify, T149): a draft sent as the answer; (a sealed run) a removal the reply claims and never made
        "envelope:stub-answer": "_refuse_a_stub_answer", "envelope:removal-unmade": "check_removal_claims",
        "envelope:unasked-removal": "check_unasked_removals",
        # (2026-12-06): lines on scales 10x apart in one new pane (a7d0f39); a date the member sets asked as a question (exam class F)
        "envelope:date-setting-asked": "check_date_setting_asked",
        # (2026-12-07): a new build run on the chart's own bars that does not do what was asked
        "envelope:self-verify": "check_self_verify",
        # (2026-12-09 frontier run): a question asked again while the last turn's question is still open
        "envelope:asked-twice": "check_asked_twice",
        # (2026-12-11, canary multi_part-002): an edit of the bench turned down with nothing named that stops it
        "envelope:undeclared-limit": "check_undeclared_limit",
        # (2026-12-08 maint1 / h2h H08): a build ask, and a question about a value now, answered in words only (raised
        # through `BUILD_ANSWERED_GATE` / `LIVE_VALUE_GATE`)
        "envelope:build-answered-in-words": "_converse_turn", "envelope:live-value-answered-in-words": "_converse_turn"}


@pytest.mark.parametrize("gate", sorted(dc.GUARD_REFUSALS))
def test_THE_RAIL_CAN_FAIL_a_guard_pointed_back_at_the_borrowed_gate_is_named(gate):
    """The mutation the coordinator asked for, run on a copy of the source: nothing on disk is touched."""
    assert SOURCE.count(f'"{gate}"') == 2, gate                      # once where it is raised, once where its sentence is held
    at = SOURCE.rindex(f'"{gate}"')                                    # the raise comes after the table
    mutated = SOURCE[:at] + f'"{BORROWED}"' + SOURCE[at + len(gate) + 2:]
    found = problems(raisers(mutated), dc.GUARD_REFUSALS, dc.REFUSALS)
    assert any(f"`{BORROWED}` is raised by" in line for line in found), found
    assert any(f"`{gate}` is raised by []" in line for line in found), found


def test_THE_RAIL_CAN_FAIL_the_other_ways():
    raised = raisers()
    # two guards sharing one gate
    two = {**raised, "envelope:stand-in-drawn": {"_refuse_a_stand_in_drawn_as_a_value", "_refuse_a_scope_read_of_nothing"}}
    assert any("a guard's gate has exactly one owner" in line for line in problems(two, dc.GUARD_REFUSALS, dc.REFUSALS))
    # a gate raised with no sentence of its own
    assert any("has no sentence of its own" in line for line in problems({**raised, "envelope:brand-new": {"_refuse_x"}}, dc.GUARD_REFUSALS, dc.REFUSALS))
    # two gates with one sentence
    same = {**dc.REFUSALS, "envelope:replayed": dc.REFUSALS["envelope:reply-placeholder"]}
    assert any("share one sentence" in line for line in problems(raised, dc.GUARD_REFUSALS, same))
    # a new shared gate nobody named
    extra = {**raised, "envelope:revision": raised["envelope:revision"] | {"_refuse_x"}}
    assert any("gates raised by more than one function" in line for line in problems(extra, dc.GUARD_REFUSALS, dc.REFUSALS))


# ── each guard's sentence ──

@pytest.mark.parametrize("gate", sorted(dc.GUARD_REFUSALS))
def test_a_guards_refusal_resolves_to_ITS_sentence_for_the_member_and_names_its_gate_to_the_model(gate):
    refused = dc._Refused(gate, "outputs[0]: the diagnostic")
    assert refused.reason == dc.GUARD_REFUSALS[gate] == dc.REFUSALS[gate] != dc.member_voice(THE_FALSE_SENTENCE)
    # ⭐⭐ (2026-12-09, communication audit D10) TWO VOICES of ONE sentence: the model and the log read the gate's AUDIT
    # sentence (third person); the member reads it in the first person with a way forward, derived from it
    audit = dc.GUARD_AUDIT[gate]
    assert refused.for_model() == f"[{gate}] {audit} -- outputs[0]: the diagnostic"
    assert audit.startswith("the assistant ") and "nothing was offered to apply" in audit
    sentence = dc.GUARD_REFUSALS[gate]
    assert sentence == dc.member_voice(audit) and sentence.startswith(("I ", "My "))
    assert "the assistant" not in sentence and "nothing was offered to apply" not in sentence
    assert "I changed nothing" in sentence
    if gate in dc.UNSERVED_READ_GATES:
        # (2026-12-11, canary breadth-004) "ask again and I'll build it" is untrue of a series UCT is not serving
        assert "Asking again will not help until it is served" in sentence and dc.REFUSAL_WAY_FORWARD not in sentence
    else:
        assert dc.REFUSAL_WAY_FORWARD in sentence
    # a member's sentence carries no path, no code and no gate name
    assert not any(mark in sentence for mark in ("`", "[", "ops", "envelope", "outputs", "tf(", "_"))


def test_the_sentence_that_was_false_still_belongs_to_the_one_check_it_is_true_for():
    member = dc.member_voice(THE_FALSE_SENTENCE)                  # (2026-12-09, audit D10) said in the first person
    assert dc.REFUSALS[BORROWED] == member and BORROWED not in dc.GUARD_REFUSALS
    assert member.startswith("My change named a part of the indicator that does not exist, so I changed nothing.")
    assert dc._Refused(BORROWED, "ops[0] create: two outputs share one key").reason == member


def test_the_day_length_sentence_is_ONE_string():
    assert dc.GUARD_AUDIT["envelope:days-as-bars"] is dc.DAYS_BELOW_A_DAY_MEMBER
    assert dc.GUARD_REFUSALS["envelope:days-as-bars"] == dc.member_voice(dc.DAYS_BELOW_A_DAY_MEMBER)
    assert "counting the days you asked for as bars of this chart" in dc.DAYS_BELOW_A_DAY_MEMBER
    # ⭐⭐ U-DAILY (e96): below a day the assistant builds a daily measure on daily bars (the rail below holds it true)
    assert dc.DAYS_BELOW_A_DAY_MEMBER.endswith("Below a day it builds each daily measure on daily bars, as of the last "
                                               "finished day")
    # it is written once in the module: the constant, read by the table
    assert SOURCE.count("counting the days you asked for as bars of this chart") == 1


#: what the day-length sentence promises the member, and the capability that makes it true
PROMISE = "Below a day it builds each daily measure on daily bars"
CROSS_CONTEXT_JSON = Path(dc.CROSS_CONTEXT_PATH)
GATE_JS = Path(dc.CROSS_CONTEXT_PATH).parent / "applyPatch.js"


def the_promise_is_kept(chart=FIVE):
    """Everything the sentence's promise needs, each read where it is decided: the ONE function says yes on a chart
    below a day; the cross context lists D for such a chart (the file the browser's tree gate reads, by the code
    `tfBelowADayCodes`); the door's tree vocabulary offers it; and a daily-read build on that chart passes both door
    checks (the day-length guard and the daily read's own). [] when every part holds."""
    out = []
    if not dc.daily_values_below_a_day(chart):
        out.append("daily_values_below_a_day says a chart below a day cannot build a daily measure")
    if "D" not in dc.cross_context()["tfBelowADayCodes"]:
        out.append("the cross context does not list D for a chart below a day")
    if "D" not in dc._scope_defs()["tf"]["properties"]["value"]["enum"]:  # noqa: SLF001
        out.append("the door's tree vocabulary does not offer a daily read")
    build = copy.deepcopy(DAILY_BUILD)
    for check in (dc.check_day_lengths, dc.check_daily_reads):
        exc = refused_by(check, build, DAYS_WORDS, chart)
        if exc is not None:
            out.append(f"{check.__name__} refuses the daily-read build: {exc.gate}")
    return out


def test_THE_SENTENCE_IS_TIED_TO_THE_CAPABILITY_what_it_promises_the_door_does():
    assert PROMISE in dc.DAYS_BELOW_A_DAY_MEMBER
    assert the_promise_is_kept() == []
    # the browser's gate reads the same file and the same code (never a list of its own)
    gate = GATE_JS.read_text(encoding="utf-8")
    assert "crossContext.json" in gate and "CROSS_CONTEXT.tfBelowADayCodes.includes(n.value)" in gate
    assert json.loads(CROSS_CONTEXT_JSON.read_text(encoding="utf-8"))["tfBelowADayCodes"] == ["D"]


def test_THE_TIE_CAN_FAIL_withdraw_the_capability_and_the_promise_is_broken(monkeypatch):
    withdrawn = {**dc.cross_context(), "tfBelowADayCodes": []}
    monkeypatch.setattr(dc, "cross_context", lambda: withdrawn)
    broken = the_promise_is_kept()
    assert any("daily_values_below_a_day" in line for line in broken), broken
    assert any("does not list D" in line for line in broken), broken
    monkeypatch.undo()
    # and the function pointed back at "no" breaks it too, by name
    monkeypatch.setattr(dc, "daily_values_below_a_day", lambda chart=None: False)
    assert the_promise_is_kept() == ["daily_values_below_a_day says a chart below a day cannot build a daily measure"]


def test_the_new_gates_are_in_the_old_ones_class_for_the_repair_and_for_telemetry():
    for gate in dc.GUARD_REFUSALS:
        assert gate.startswith("envelope:") and gate.startswith(dc._MODEL_GATE_PREFIXES), gate
        assert gate not in dc._TERMINAL_GATES                        # each still gets its one repair
    assert BORROWED.startswith(dc._MODEL_GATE_PREFIXES) and BORROWED not in dc._TERMINAL_GATES


# ── each guard, raising its own gate ──

def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


def test_the_guards_found_live_raise_their_own_gates():
    assert refused_by(dc.check_day_lengths, STAND_IN, DAYS_WORDS, FIVE).gate == "envelope:days-as-bars"
    assert refused_by(dc._refuse_a_bare_fill_in_setting, {"ops": LIVE["ops"]}).gate == "envelope:fill-in-drawn-bare"
    assert refused_by(dc._refuse_a_reply_silent_on_a_figure_only_the_member_has, SILENT).gate == "envelope:reply-silent-on-your-figure"
    assert refused_by(dc._refuse_a_placeholder_reply, {"ops": LIVE["ops"], "reply": "Placeholder"}).gate == "envelope:reply-placeholder"


# ── at the door ──

def test_THE_FINDING_days_refused_twice_tell_the_member_what_happened(conv, clean_env, model):
    client = model([emits(STAND_IN), emits(STAND_IN)])
    r = conv.converse(DAYS_WORDS, user_id="u1", view=empty_view(0), chart=FIVE)
    assert r["ok"] is False and len(client.calls) == 2
    assert r["gate"] == "envelope:days-as-bars" and r["reason"] == dc.member_voice(dc.DAYS_BELOW_A_DAY_MEMBER)
    assert "does not exist" not in r["reason"] and "envelope" not in r                      # nothing false, nothing to apply


def test_a_bare_setting_refused_twice_tells_the_member_what_happened(conv, clean_env, model):
    bare = {**env(0, copy.deepcopy(LIVE["ops"])), "reply": REPLY}
    client = model([emits(bare), emits(bare)])
    r = conv.converse(SHARES_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is False and len(client.calls) == 2
    assert r["gate"] == "envelope:fill-in-drawn-bare" and r["reason"] == dc.GUARD_REFUSALS["envelope:fill-in-drawn-bare"]


def test_a_silent_reply_refused_twice_tells_the_member_what_happened(conv, clean_env, model):
    silent = {**env(0, copy.deepcopy(SILENT["ops"])), "reply": SILENT["reply"]}
    client = model([emits(silent), emits(silent)])
    r = conv.converse(SHARES_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is False and len(client.calls) == 2
    assert r["gate"] == "envelope:reply-silent-on-your-figure"
    assert r["reason"] == dc.GUARD_REFUSALS["envelope:reply-silent-on-your-figure"]


def test_CONTROL_a_part_that_does_not_exist_still_reads_as_one(conv, clean_env, model):
    close = {"type": "series", "name": "close"}
    bad = env(0, [{"op": "create", "name": "Two", "placement": "pane", "outputs": [{"key": "a", "tree": close}, {"tree": close}]}], reply="Built it.")
    client = model([emits(bad), emits(bad)])
    r = conv.converse("plot the close twice", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is False and len(client.calls) == 2 and r["gate"] == BORROWED and r["reason"] == dc.member_voice(THE_FALSE_SENTENCE)
