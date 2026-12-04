"""(round 6, lane B) Create Indicator, from the capability sweep's final5 run (paraphrased; no stored reply copied).

  T042 "anchored VWAPs from the last 3 swing lows (pivot low 10 / 10)": the FORMULA lane answered, with 2 of the 3 lines,
       the second anchored on a condition that can never be true (barssince(...) < 0), and NO reply. The anchored-sum
       build rule was in that lane's prompt, but it described the script lane's mechanics (re-adding past bars), which a
       formula cannot do. The formula lane now gets its OWN recipe: `pivotlow` is written on the pivot bar itself, so the
       k-th most recent pivot's line is cum(p * volume) - valuewhenOccurrence(c, offset 1 of cum(p * volume), k) over the
       same for volume -- checked here against the sums taken straight from each pivot bar. A change shipped with no
       reply key at all is now given the door's reply from its ops, like an empty one; and a total differenced against
       its own earlier value draws no "running total" note (its level does not move with the history loaded).
  T257 "kalman filter on close, smooth it out" ASKED which noise setting: the clarify rule for "make it smoother" (an
       instruction for CHANGING a built indicator, 2026-10-06) caught a NEW named build with a standard default. It is
       now scoped: a new named indicator is built at its standard settings, stated, with the tuning offered. (The
       question's "R is already at its maximum" is TRUE inside UCT: the entry bounds R to 1 so its slowest gain still
       forgets its start within the 300-bar restart; the bound is left as it is.)
  T242 the reply called a running stop reset to max(stop, new) "the wider of" the two: a max keeps the HIGHER (for a long
       stop, the tighter) one, and keeping the higher is a ratchet, not a restart. A build rule says so in every lane.
"""
from __future__ import annotations

import json

import pytest

from api.services import ast_interpret
from api.services import call_expansions
from api.services import definition_conversation as dc
from api.services import door_build_rules as rules
from api.services import script_conversation as pine_lane
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import empty_view, env


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def back(x):
    return {"type": "offset", "value": 1, "args": [x]}


L = R = 10
PIVOT = op("!", call("na", call("pivotlow", S("low"), N(L), N(R))))
TYPICAL = op("/", op("+", op("+", S("high"), S("low")), S("close")), N(3))


def since(x, k):
    """The recipe's sum of ``x`` from the k-th most recent pivot bar."""
    return op("-", call("cum", x), call("valuewhenOccurrence", PIVOT, back(call("cum", x)), N(k)))


def avwap(k):
    pv = op("*", TYPICAL, S("volume"))
    return op("/", since(pv, k), since(S("volume"), k))


def _ev(tree):
    return ast_interpret.interpret(call_expansions.expand_calls(tree), dc._probe_bars(), inputs={})


# ── T042 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_THE_FACT_T042_pivotlow_is_written_on_the_pivot_bar_itself():
    # the recipe stands on this: the value sits on the low itself, not on the bar R later that confirms it
    bars = dc._probe_bars()
    col = _ev(call("pivotlow", S("low"), N(L), N(R)))
    hits = [i for i, v in enumerate(col) if v is not None and v == v]
    assert len(hits) >= 3
    for i in hits:
        window = [b["l"] for b in bars[max(0, i - L):i + R + 1]]
        assert bars[i]["l"] == min(window) and col[i] == bars[i]["l"]


@pytest.mark.parametrize("k", [0, 1, 2])
def test_THE_RECIPE_T042_the_kth_anchored_vwap_sums_from_the_kth_pivot_bar(k):
    bars = dc._probe_bars()
    pivots = [i for i, v in enumerate(_ev(call("pivotlow", S("low"), N(L), N(R)))) if v is not None and v == v]
    got = _ev(avwap(k))
    hl = [(b["h"] + b["l"] + b["c"]) / 3 for b in bars]
    for i in (len(bars) - 1, len(bars) - 40):
        a = [j for j in pivots if j <= i][-1 - k]
        want = sum(hl[j] * bars[j]["v"] for j in range(a, i + 1)) / sum(bars[j]["v"] for j in range(a, i + 1))
        assert got[i] == pytest.approx(want, rel=1e-9)


def test_THE_RECIPE_T042_the_newest_is_the_same_as_vwapanchor():
    a, b = _ev(avwap(0)), _ev(call("vwapAnchor", TYPICAL, PIVOT, S("volume")))
    assert a[-1] == pytest.approx(b[-1], rel=1e-9)


def test_THE_RULE_T042_the_formula_lane_reads_its_own_recipe_and_the_script_lanes_do_not():
    assert rules.ANCHORED_SUM_FORMULA in dc.system_prompt()
    for text in (sjs.system_blocks()[0]["text"], pine_lane.system_blocks()[0]["text"]):
        assert rules.ANCHORED_SUM_FORMULA not in text
    for words in ("valuewhenOccurrence(c, offset 1 of cum(p * volume), k)", "Build ONE output per anchor",
                  "never a condition that cannot be true (barssince(x, n) < 0)", "once it is known, R bars after it prints"):
        assert words in rules.ANCHORED_SUM_FORMULA, words


THREE = env(0, [{"op": "create", "name": "Swing Low AVWAPs", "placement": "price", "primary": "v0",
                 "outputs": [{"key": f"v{k}", "label": f"AVWAP {k}", "tree": avwap(k)} for k in range(3)]}],
            reply="Three anchored VWAPs, each summed from its swing low.")


def test_THE_DOOR_T042_the_three_line_recipe_is_a_valid_change_with_no_running_total_note():
    assert dc.check_envelope(THREE, 0, empty_view(0))
    assert dc.running_total_notes(THREE) == []


def test_CONTROL_T042_a_plain_running_total_still_carries_its_note():
    plain = env(0, [{"op": "create", "name": "OBV-ish", "placement": "pane", "primary": "t",
                     "outputs": [{"key": "t", "tree": call("cum", S("volume"))}]}])
    assert dc.running_total_notes(plain) == [{"output": "t", "text": dc.RUNNING_TOTAL_NOTE}]
    # and a difference against ANOTHER total is no sum since an anchor
    other = env(0, [{"op": "create", "name": "Mixed", "placement": "pane", "primary": "t",
                     "outputs": [{"key": "t", "tree": op("-", call("cum", S("volume")),
                                                          call("valuewhenOccurrence", PIVOT, back(call("cum", S("close"))), N(0)))}]}])
    assert dc.running_total_notes(other) == [{"output": "t", "text": dc.RUNNING_TOTAL_NOTE}]


def test_THE_MEND_T042_a_change_with_no_reply_key_is_given_the_doors_reply():
    bare = {k: v for k, v in THREE.items() if k != "reply"}
    mended, did = dc.mend_empty_reply(bare)
    assert did is True and mended["reply"].startswith("Built “Swing Low AVWAPs” on the price chart")
    kept, did = dc.mend_empty_reply(THREE)
    assert did is False and kept["reply"] == THREE["reply"]


# ── T257 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_THE_RULE_T257_a_new_named_build_with_a_default_is_built_not_asked():
    prompt = dc.system_prompt()
    assert "That is for CHANGING an indicator already built." in prompt
    assert '"kalman filter on close, smooth it out"' in prompt and "Ask only when no reasonable default exists." in prompt
    # CONTROL: the clarify rule for a change still stands
    assert "A DIRECTION WITH NO VALUE where more than one setting could move" in prompt


# ── T242 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("lane", ["formula", "js", "pine"])
def test_THE_RULE_T242_every_lane_is_told_what_a_max_keeps_and_that_a_restart_re_seeds(lane):
    text = {"formula": dc.system_prompt, "js": lambda: sjs.system_blocks()[0]["text"],
            "pine": lambda: pine_lane.system_blocks()[0]["text"]}[lane]()
    assert rules.STOP_RESTART_RULE in text


def test_AGREES_T242_the_restart_rule_is_the_formula_gates_own_reading():
    # check_stop_resets: "a ratchet re-seeded on the event passes"
    assert "re-seeded on the event passes" in dc.check_stop_resets.__doc__
    assert "RE-SEEDED ON IT" in rules.STOP_RESTART_RULE
    assert "max(stop, new) keeps the HIGHER one" in rules.STOP_RESTART_RULE
    assert 'Never call a max "the wider of" for a long stop' in rules.STOP_RESTART_RULE


# ── 4. (sealed run, generic) a state asked to be left uncoloured ─────────────────────────────────────────────────

@pytest.mark.parametrize("lane", ["formula", "js", "pine"])
def test_THE_RULE_UNCOLOURED_every_lane_reads_it_once(lane):
    text = {"formula": dc.system_prompt, "js": lambda: sjs.system_blocks()[0]["text"],
            "pine": lambda: pine_lane.system_blocks()[0]["text"]}[lane]()
    assert text.count(rules.UNCOLOURED_STATE_RULE) == 1


def test_AGREES_UNCOLOURED_with_the_formula_lanes_one_colour_rule():
    # the formula lane's own guidance: "give that element one colour (the other bars unpainted)"
    assert "give that element one colour (the other bars unpainted)" in dc.system_prompt()
    assert "a one-colour paint or fill, the other bars unpainted" in rules.UNCOLOURED_STATE_RULE
    assert "is binding" in rules.UNCOLOURED_STATE_RULE and "not even a second colour said in the reply" in rules.UNCOLOURED_STATE_RULE
    # and no build rule permits colouring a state the member asked to leave plain
    assert "never a two-colour fill or paint that colours the state asked to be left plain" in rules.UNCOLOURED_STATE_RULE


# ── review of #3887: the formula lane never hears two stories about a pivot ──────────────────────────────────────

def test_AGREES_B2_the_formula_block_never_says_drawn_from_the_confirmation_beside_the_pivot_bar_recipe():
    prompt = dc.system_prompt()
    assert rules.ANCHORED_SUM_FORMULA in prompt and rules.ANCHORED_SUM_RULE not in prompt
    assert "drawn from the confirmation" not in prompt and "drawn from the bar it is confirmed" not in prompt
    assert "newest R bars are redrawn (a preview that repaints)" in rules.ANCHORED_SUM_FORMULA
    # the script lanes keep the script mechanics (the JS lane in its contract, Pine in the shared rule)
    assert rules.ANCHORED_SUM_RULE in pine_lane.system_blocks()[0]["text"]


def test_AGREES_B2_the_same_line_twice_repair_uses_the_one_bar_offset_from_the_pivot_bar():
    import inspect
    src = inspect.getsource(dc)
    at = src.index('"envelope:same-line-twice",\n')
    repair = src[at:at + 1800]
    assert "written on the pivot bar itself" in repair and "never [n + 1]" in repair
    assert "read the sums n + 1 bars back" not in src


def test_NIT_an_uncoloured_state_of_a_line_or_histogram_keeps_its_default_colour():
    assert "A LINE OR HISTOGRAM keeps its own default colour in the plain state, never transparent" in \
        rules.UNCOLOURED_STATE_RULE
    assert "a paint or fill that must be given a colour for the plain state gets transparent" in rules.UNCOLOURED_STATE_RULE


def test_NIT_the_t257_example_is_a_named_indicator_only():
    assert '"a smooth moving average"' not in dc.system_prompt()
