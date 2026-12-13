"""THE CREATE INDICATOR DOOR, FINAL SWEEP OF 2026-12-02 (240 graded on cf308e63e9).

Each rail fails on the door the sweep measured and passes now. No paid call; every tree and sentence is hand-written in
the shape the sweep recorded (no prod reply is stored).

  * T047 / T224 / T013: UCT's standard average length (50) was filled into requests that asked for no average of their
    own ("volume weighted macd", "broad trade weighted dollar index", "ripster ema clouds"), and the read-back said
    "the 50 you gave"; neither happens now, and a read-back that says the member wrote a number they did not is refused;
  * T156: an earnings drift label goes to the formula lane first;
  * T300: FRED's VIXCLS is Cboe's VIX close, read as CBOE:VIX; a neighbouring index is never called VIX;
  * T298: the Pine lane is told no lane reads a FRED id off UCT's list;
  * T211: "quarterly revenue (EV-FRV-Q0) ... does not serve" is a false claim, corrected;
  * T270: an ES overnight session is the futures contract's own bars, refused by name;
  * T221: a data read inside `tf` is repaired toward its releases, never toward another refused spelling;
  * T176: "over whatever history there is" has a shape over the history the series has.
"""
from __future__ import annotations

import pytest

from api.services import ast_interpret
from api.services import conversation_preflight as cp
from api.services import data_catalogue
from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from tests.test_door_sweep_dec2 import (DAILY, N, S, call, create, empty_view, lane, offset, op, patch, refused_by,  # noqa: F401
                                        route, sym)


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


# ═══ T047 / T224 / T013: UCT's standard length is never the member's ═══════════════════════════════════════════════

@pytest.mark.parametrize("words", ["volume weighted macd", "broad trade weighted dollar index from fred",
                                   "ripster ema clouds pls"])
def test_THE_FINDING_no_standard_length_is_filled_into_a_request_with_no_average_of_its_own(words):
    understood = dc.understand_turn(words, DAILY)
    assert "average_length" not in dc.open_questions(understood)
    assert dc.standard_defaults(words, understood, empty_view(0), DAILY)[2] == []


@pytest.mark.parametrize("words, want", [("simple moving average", ["average_length"]),
                                         ("add a moving average", ["average_kind", "average_length"])])
def test_CONTROL_a_bare_average_still_gets_its_standards(words, want):
    assert dc.open_questions(dc.understand_turn(words, DAILY)) == want


@pytest.mark.parametrize("said", ["Slow volume-weighted average length set to the 50 you gave (diff#1.1).",
                                  'If by "50" you meant something else, tell me.',
                                  "You mentioned 50, so the slow pair is 34/50."])
def test_THE_FINDING_a_read_back_that_says_the_member_wrote_a_number_they_did_not_is_refused(said):
    built = patch(create([{"key": "diff", "tree": op("-", call("vwma", S("close"), N(12)), call("vwma", S("close"), N(26)))}],
                         placement="pane"), assumptions=[{"text": said}])
    got = refused_by(dc.check_named_not_said, built, "volume weighted macd", empty_view(0))
    assert got is not None and got.gate == "envelope:named-not-said" and "50" in got.detail
    # CONTROL: the member's own number may be said as theirs; UCT's default said as UCT's is no claim
    assert refused_by(dc.check_named_not_said, built, "volume weighted macd 12 50 9", empty_view(0)) is None
    own = patch(create([{"key": "a", "tree": S("close")}]), assumptions=[{"text": "Using 50 bars, UCT's standard length."}])
    assert refused_by(dc.check_named_not_said, own, "volume weighted macd", empty_view(0)) is None


def test_a_question_that_says_the_member_mentioned_a_number_is_refused_too():
    ask = {"disposition": "clarify", "ops": [], "reply": "Which pairs?",
           "questions": [{"id": "q", "text": "Given you mentioned 50, which pair do you want?", "choices": ["5/12", "34/50"]}]}
    assert refused_by(dc.check_named_not_said, ask, "ripster ema clouds pls", empty_view(0)).gate == "envelope:named-not-said"


# ═══ T156: an earnings drift label is the formula lane's first ═════════════════════════════════════════════════════

T156 = "post earnings drift: return from the first close after the report to 60 sessions later, one label per report"


def test_THE_FINDING_T156_an_earnings_drift_label_goes_to_the_formula_lane_first(monkeypatch):
    order = []
    lane(monkeypatch, order)
    assert sc.wants_script(T156) and dc.asks_an_event_read(T156, DAILY)
    got = route(T156, lambda: order.append("formula") or {"ok": True, "turn": "patch", "disposition": "change"})
    assert got["turn"] == "patch" and order == ["formula"]


# ═══ T300: VIX is VIX spot ═════════════════════════════════════════════════════════════════════════════════════════

def test_THE_FINDING_T300_fred_vixcls_is_read_as_vix_spot():
    got = dc.understand_turn("fred VIXCLS", DAILY)
    assert [r["read"] for r in got["notes"]["index_reads"]] == ["CBOE:VIX"]
    assert cp.served_index_reads_in("vix and vix9d") == ["CBOE:VIX", "CBOE:VIX9D"]


def test_THE_GATE_T300_a_neighbouring_index_is_never_called_vix():
    nine = patch(create([{"key": "vix", "label": "Cboe VIX close", "tree": sym("CBOE:VIX9D")}], placement="pane"),
                 reply="This draws UCT's own Cboe VIX close.")
    got = refused_by(dc.check_vix_names, nine)
    assert got is not None and got.gate == "envelope:vix-named" and "CBOE:VIX9D" in got.detail
    said = patch(create([{"key": "v9", "label": "VIX 9-day", "tree": sym("CBOE:VIX9D")}], placement="pane"),
                 reply="This draws UCT's own Cboe VIX close.")
    assert refused_by(dc.check_vix_names, said).gate == "envelope:vix-named"            # the reply alone
    labelled = patch(create([{"key": "v", "label": "VIX", "tree": sym("CBOE:VIX9D")}], placement="pane"),
                     reply="This draws Cboe's 9-day volatility index.")
    assert refused_by(dc.check_vix_names, labelled).gate == "envelope:vix-named"        # the label alone
    # CONTROLS: VIX spot, and a neighbour named for what it is
    spot = patch(create([{"key": "vix", "label": "VIX", "tree": sym("CBOE:VIX")}]), reply="VIX spot, Cboe's close.")
    assert refused_by(dc.check_vix_names, spot) is None
    term = patch(create([{"key": "a", "label": "VIX 3-month", "tree": sym("CBOE:VIX3M")},
                         {"key": "b", "label": "VIX", "tree": sym("CBOE:VIX")}]), reply="VIX against VIX3M.")
    assert refused_by(dc.check_vix_names, term) is None
    assert "envelope:vix-named" in dc.REFUSALS


# ═══ T298: no lane reads a FRED id off UCT's list ══════════════════════════════════════════════════════════════════

def test_THE_FINDING_T298_the_pine_lane_is_told_no_lane_reads_an_unlisted_fred_id():
    line = sc.formula_only_data_line()
    assert "ONLY these FRED ids" in line and "CPIAUCSL" in line and "FRED:CPIAUCSL" not in {
        r["ticker"] for r in dc.fred_data_reads()}


# ═══ T211: quarterly revenue is held ═══════════════════════════════════════════════════════════════════════════════

def test_THE_FINDING_T211_quarterly_revenue_said_unserved_is_a_false_claim():
    said = ("Not included: no single-quarter gross margin series: single quarters derived from TTM differences, "
            "revenue-weighted; derived quarters need quarterly revenue (EV-FRV-Q0) which this chart's list does not serve.")
    got = data_catalogue.false_claims(said)
    assert [c["ticker"] for c in got] == ["EV-FRV-Q0"]
    assert "no single-quarter gross margin series" in got[0]["keep"]                       # the true item stays
    assert data_catalogue.false_claims("UCT holds quarterly revenue (EV-FRV-Q0).") == []


# ═══ T270: a futures overnight session ═════════════════════════════════════════════════════════════════════════════

def test_THE_FINDING_T270_an_es_overnight_session_is_a_futures_contract():
    assert [m["what"] for m in data_catalogue.unheld_markets("ES overnight session high and low")] == ["ES overnight session"]
    assert data_catalogue.unheld_markets("the overnight gap on AAPL") == []
    assert data_catalogue.unheld_markets("ES rallied at the open") == []                   # (Eversource, the stock)


# ═══ T221: a data read inside tf ═══════════════════════════════════════════════════════════════════════════════════

def test_THE_FINDING_T221_a_data_read_inside_tf_is_repaired_toward_its_releases():
    m2 = sym("FRED:M2SL")
    inside = op("*", N(100), op("-", op("/", {"type": "tf", "value": "M", "args": [m2]},
                                        offset(12, {"type": "tf", "value": "M", "args": [m2]})), N(1)))
    got = refused_by(dc._check_tree, "yoy", inside)
    assert got is not None and dc.DATA_READ_RELEASES_REPAIR.format(read="FRED:M2SL") in got.detail
    wrapped = sym("FRED:M2SL", {"type": "tf", "value": "M", "args": [S("close")]})
    got = refused_by(dc._check_tree, "yoy", wrapped)
    assert got.gate == "envelope:data-field" and "valuewhenOccurrence(release, x, 12)" in got.detail
    release = op("!=", m2, offset(1, m2))
    yoy = op("*", op("-", op("/", m2, call("valuewhenOccurrence", release, m2, N(12))), N(1)), N(100))
    dc._check_tree("yoy", yoy)                                                              # the shape it teaches


# ═══ T176: over whatever history there is ══════════════════════════════════════════════════════════════════════════

def test_THE_FINDING_T176_a_rank_over_the_history_there_is_has_a_value_on_a_short_history():
    def hi(x):
        return call("accum", x, call("max", call("nz", S("self"), x), x), N(300))

    def lo(x):
        return call("accum", x, call("min", call("nz", S("self"), x), x), N(300))
    iv = sym("EV-FIV-D0")
    dc._check_tree("rank", op("*", N(100), op("/", op("-", iv, lo(iv)), op("-", hi(iv), lo(iv)))))
    # a series that begins 50 bars before the end (UCT's options log), over a chart of 450
    bars = [{"t": i, "o": 1, "h": 1, "l": 1, "c": (None if i < 400 else 20 + (i % 9)), "v": 1} for i in range(450)]
    x = S("close")
    rank = ast_interpret.interpret(op("*", N(100), op("/", op("-", x, lo(x)), op("-", hi(x), lo(x)))), bars, {}, None, None, {})
    assert all(v is not None for v in rank[-40:])                                           # a 252-bar window: blank
    assert ast_interpret.interpret(call("highest", x, N(252)), bars, {}, None, None, {})[-1] is None
    assert dc.AVAILABLE_HISTORY_RULE in dc.system_prompt()
