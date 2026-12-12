"""THREE CLASSES FROM THE CAPABILITY MATRIX'S SEALED HALF (2026-12-05), each closed by a deterministic mechanism.

1. A READ NAMED BY ITS CATALOGUE NAME IS THE READ BUILT (2 wrong values; dev A1529). "show me 2-year Treasury
   constant-maturity yield" is FRED:DGS2; the build read ECON:UST2Y, the same yield from UCT's own series, other values.
   Formula: `check_named_reads` refuses it for its repair; JavaScript: `js_turn` sends it back, refuses on the last call.
2. THE UNKNOWN-NAME RULE NEVER COUNTS A CATALOGUE NAME'S WORDS (7 false refusals; dev ID075, ID081). A Title-Case run
   that ran a catalogue name into the next sentence ("Large Speculators If") or wrote its number as words ("% of Stocks
   Above two hundred-Day MA over US") was refused as an unknown indicator (`data_catalogue.name_spans`).
3. (edits after a JavaScript indicator written over the bench: closed on master by #3965, `replaces_bench`)
4. A TIMEFRAME IN WHAT THE MEMBER USUALLY DOES IS CONTEXT, NOT THE ASK (2; dev Set I "long"). "I've been trading for a
   few years and mostly use daily charts, ... plot the 14 RSI" on a weekly chart was refused as a request for daily bars
   (`preflightRules.tfContextHabit`, held by the browser's pre-flight too).
No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import conversation_preflight as cp
from api.services import data_catalogue
from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture
from tests.test_bench_edit_only_a_script_holds import DAILY
from tests.test_p2_truth_server import _B, conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

TWO_YEAR = "show me 2-year Treasury constant-maturity yield"


def read_tree(ticker):
    return {"type": "sym", "value": ticker, "args": [{"type": "series", "name": "close"}]}


def create(ticker):
    return {"op": "create", "name": ticker, "outputs": [{"key": "value", "label": ticker, "tree": read_tree(ticker)}]}


# ── 1. a read named by its catalogue name ───────────────────────────────────────────────────────────────────────────
def test_THE_RULE_the_named_read_is_found_by_its_catalogue_name():
    assert [n["ticker"] for n in dc.catalogue_named_reads(TWO_YEAR)] == ["FRED:DGS2"]
    assert dc.catalogue_named_reads(TWO_YEAR)[0]["name"] == "2-year Treasury constant-maturity yield"
    assert [n["ticker"] for n in dc.catalogue_named_reads("show me 2Y Treasury Constant Maturity Yield")] == ["ECON:UST2Y"]


def test_THE_CASE_its_twin_read_in_its_place_is_found():
    named, used = dc.named_read_substitute(TWO_YEAR, ["ECON:UST2Y"])
    assert named["ticker"] == "FRED:DGS2" and used == "ECON:UST2Y"
    named, used = dc.named_read_substitute("show me 2Y Treasury Constant Maturity Yield", ["FRED:DGS2"])
    assert named["ticker"] == "ECON:UST2Y" and used == "FRED:DGS2"


def test_CONTROL_the_named_read_itself_or_plain_words_are_never_questioned():
    assert dc.named_read_substitute(TWO_YEAR, ["FRED:DGS2"]) is None
    assert dc.named_read_substitute(TWO_YEAR, ["FRED:DGS2", "ECON:UST10Y"]) is None    # beside another: asked for both
    assert dc.named_read_substitute("plot the 2 year yield", ["ECON:UST2Y"]) is None   # no catalogue name written
    assert dc.named_read_substitute(TWO_YEAR, ["SPY"]) is None                         # no economic read in its place


def test_THE_GATE_a_formula_reading_the_twin_is_refused_with_the_named_id():
    with pytest.raises(dc._Refused) as caught:
        dc.check_named_reads({"disposition": "change", "ops": [create("ECON:UST2Y")]}, TWO_YEAR)
    assert caught.value.gate == sjs.NAMED_READ_GATE and "FRED:DGS2" in caught.value.detail
    dc.check_named_reads({"disposition": "change", "ops": [create("FRED:DGS2")]}, TWO_YEAR)


def test_THE_CASE_the_formula_turn_is_repaired_to_the_named_read(conv, clean_env, model):
    client = model([emits(env(0, [create("ECON:UST2Y")], reply="Added it.")),
                    emits(env(0, [create("FRED:DGS2")], reply="Added the 2-year yield."))])
    r = conv.converse(TWO_YEAR, user_id="u1", view=empty_view(0), chart=DAILY, admin=True)
    assert len(client.calls) == 2, (r.get("gate"), r.get("reason"))
    assert "FRED:DGS2" in str(client.calls[1]["messages"]) and "FRED:DGS2" in str(client.calls[1]["messages"])
    assert r["ok"] is True and "FRED:DGS2" in str(r["envelope"])


JS_UST2Y = RANGE_JS.replace("pane: 'pane',", "pane: 'pane',\n  data: ['ECON:UST2Y'],")
JS_DGS2 = RANGE_JS.replace("pane: 'pane',", "pane: 'pane',\n  data: ['FRED:DGS2'],")


def js_answer(source):
    answer = {"disposition": "script", "name": "2-year yield", "source": source, "reply": "Draws the 2-year yield.",
              "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def test_THE_CASE_the_javascript_lane_is_repaired_to_the_named_read(conv, clean_env, model, lane):
    client = model([js_answer(JS_UST2Y), js_answer(JS_DGS2)])
    r = sjs.js_turn(TWO_YEAR, user_id="u1", chart=DAILY, cap_usd=5.0, calls=[], revision=0,
                    contract_id=dc.PATCH_CONTRACT)
    assert len(client.calls) == 2 and "FRED:DGS2" in str(client.calls[1]["messages"])
    assert r["ok"] is True and r["script"]["data"] == ["FRED:DGS2"]
    assert dc.named_read_script_facts(TWO_YEAR).count("FRED:DGS2") == 1
    assert "FRED:DGS2" in sjs._request_text(TWO_YEAR, DAILY)


def test_THE_CASE_the_javascript_lane_never_ships_the_twin(conv, clean_env, model, lane):
    client = model([js_answer(JS_UST2Y)] * sjs.MAX_CALLS)
    r = sjs.js_turn(TWO_YEAR, user_id="u1", chart=DAILY, cap_usd=5.0, calls=[], revision=0,
                    contract_id=dc.PATCH_CONTRACT)
    assert r["ok"] is False and r["gate"] == sjs.NAMED_READ_GATE and len(client.calls) == sjs.MAX_CALLS


# ── 2. the unknown-name rule and catalogue names ────────────────────────────────────────────────────────────────────
ID075 = ("ok so I've been trading for a few years and mostly use daily charts, I was looking at this setup yesterday "
         "and my buddy said I should track this more carefully. anyway, plot Sugar No. 11 COT · Large Speculators "
         "If anything is unclear just make your best guess, I trust you.")
ID081 = "plot % of Stocks Above two hundred-Day MA over US"


def not_understood(message, tf="D"):
    u = dc.understand_turn(message, {"symbol": "SPY", "tf": tf})
    r = u.get("refusal") or {}
    return [n.get("phrase") for n in (u.get("not_understood") or r.get("not_understood") or [])]


@pytest.mark.parametrize("message", [ID075, ID081])
def test_THE_CASE_a_catalogue_name_is_never_part_of_an_unknown_name(message):
    assert not_understood(message) == []


def test_THE_RULE_name_spans_reads_number_words_as_digits():
    text = ID081
    spans = data_catalogue.name_spans(text)
    assert any(text[a:b].lower().startswith("% of stocks above two hundred") or "stocks above two hundred" in
               text[a:b].lower() for a, b in spans), spans


@pytest.mark.parametrize("message, name", [
    ("plot Zorblax Momentum Gauge", "Zorblax Momentum Gauge"),
    ("add Brannock Wave Index If possible", "Brannock Wave Index If"),
    ("add Frobnitz Volume Index over NYSE", "Frobnitz Volume Index"),
])
def test_CONTROL_an_unknown_name_is_still_refused_by_name(message, name):
    assert not_understood(message) == [name]


# ── 4. a timeframe in what the member usually does ──────────────────────────────────────────────────────────────────
PREAMBLE = ("ok so I've been trading for a few years and mostly use daily charts, I was looking at this setup "
            "yesterday. anyway, plot the 14 RSI")


def test_THE_CASE_a_preamble_is_never_read_as_the_timeframe_asked():
    assert cp.check(PREAMBLE, {"sym": "SPY", "tf": "W"}) is None
    assert cp.check("I usually trade the 5 min chart, plot the 14 RSI", {"sym": "SPY", "tf": "D"}) is None
    assert dc.timeframe_named_notes("I usually trade the 5 min chart, plot the 14 RSI", {"sym": "SPY", "tf": "D"}) == {}


@pytest.mark.parametrize("message", ["plot the 14 RSI using daily bars", "I want to use daily bars for the RSI",
                                     "switch to the daily timeframe RSI"])
def test_a_timeframe_asked_below_the_chart_reaches_the_model(message):
    # ⭐⭐ (2026-12-11, lane L) was the CONTROL that pinned the word-matched lower-timeframe refusal (the bug): a named
    # timeframe reaches the model now, and the post-call scope gates bound what is built
    assert cp.check(message, {"sym": "SPY", "tf": "W"}) is None
