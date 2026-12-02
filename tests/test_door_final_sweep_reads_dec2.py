"""(2026-12-02 final sweep on prod) the Create Indicator door: what a word means, a release, and a unit.

  * T045 "VPCI volume price confirmation indicator 5 20". "VPCI" was read as ANOTHER SYMBOL as well as the library's
    Volume Price Confirmation Indicator, so the formula lane's right build of the checked entry was refused for not
    reading VPCI's bars, and the JavaScript lane, handed only the member's words, wrote a VPCI from recall with a price
    ratio for Dormeier's volume multiplier (VWMA5 / VWMA20 for SMA(volume, 5) / SMA(volume, 20)). Now a word the library
    reads as an indicator is no ticker (`library_words`), and every script lane is told UCT's checked formula, Dormeier's
    published definition, and UCT's trader-term definitions (`script_definitions`).
  * T199 the Sahm rule. The script counted a monthly unemployment release only when the rate CHANGED, so an unchanged
    month (common) was skipped and "the last 3" or "the prior 12" months reached further back than that. The script lane
    is told that a release series is one release per calendar month (week), an unchanged one included
    (`script_release_rule`), and the formula lane's repair reads one release per period (`RELEASE_PERIOD_STARTS`).
  * T218 "net liquidity: fed balance sheet minus TGA minus reverse repo". ECON:USFEDBAL and ECON:USTGA are in millions
    of dollars and ECON:USRRP in dollars, so the line subtracted dollars from millions while the reply said "all in
    millions". A sum or difference of economic reads in different units is refused with the factor, read from the
    economic series registry (`check_unit_scales`, `econ_unit`), never from a table of its own.

Every tree below is written here by hand in the shape the sweep recorded (no prod reply is stored in this repository).
Each rail has its CONTROL. No paid calls.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import script_js_conversation as js
from api.services.econ import registry


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def sym(ticker):
    return {"type": "sym", "value": ticker, "args": [S("close")]}


def create(outputs, placement="pane", name="X"):
    return {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}


def patch(*ops, reply="Built it."):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": reply, "assumptions": []}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


DAILY = {"sym": "AAPL", "tf": "D"}


# ── T045: the library's word is no ticker, and the script lane is told what UCT means by it ─────────────────────

T045 = "VPCI volume price confirmation indicator 5 20"


def test_THE_FINDING_T045s_vpci_is_the_library_indicator_not_another_symbol():
    got = dc.understand_turn(T045, DAILY)
    assert [e["id"] for e in got["named"]] == ["volume_price_confirmation_indicator"]
    assert got["other_sym"] is None and "other_symbols" not in got["notes"]
    assert "VPCI" in dc.library_words(got["terms"])


def test_CONTROL_a_ticker_the_library_does_not_name_is_still_another_symbol():
    got = dc.understand_turn("rsi of close compared with MSFT", DAILY)
    assert got["other_sym"] == "MSFT"


def test_THE_FINDING_the_script_lane_is_told_dormeiers_vpci_as_uct_checked_it():
    said = " ".join(dc.script_definitions(T045, DAILY))
    assert "(sma(volume, {short}) / sma(volume, {long}))" in said
    assert "Buff Pelz Dormeier published it: " in said and "VM = SMA(volume, short) / SMA(volume, long)" in said
    assert "settings short = 5, long = 20" in said
    text = js._request_text(T045, DAILY)
    assert "UCT's definitions of the words in this request" in text and "VM = SMA(volume, short)" in text


def test_THE_FINDING_the_script_lane_is_told_a_trader_terms_definition():
    said = " ".join(dc.script_definitions("ANTs like marketsmith shows", DAILY))
    assert "“ANTs” is read as UCT's definition: " in said and "sum(((close > close[1]) ? 1 : 0), 15)" in said


def test_CONTROL_a_request_that_names_nothing_is_told_nothing_more():
    assert dc.script_definitions("a line at the 20 day high", DAILY) == []
    assert "UCT's definitions of the words" not in js._request_text("a line at the 20 day high", DAILY)


# ── T199: one release per month, an unchanged one included ───────────────────────────────────────────────────

def test_THE_FINDING_T199_the_script_lane_counts_one_release_per_month_unchanged_or_not():
    rule = dc.script_release_rule(["EV-FUR-D0", "SPY"])
    assert rule is not None and rule.startswith("RELEASES (a read whose meaning says each month's figure): ")
    assert "count ONE release per calendar period" in rule and "repeats the figure before still counts" in rule
    assert "a new month where the month of bar.session.day differs from the bar before's" in rule
    assert "never count a release only where the value changes" in rule and "a new week" not in rule
    weekly = dc.script_release_rule(["ECON:USFEDBAL"])
    assert weekly.startswith("RELEASES (a read whose meaning says each week's figure)") and "bar.session.weekday is lower" in weekly
    text = js._request_text("sahm rule recession indicator", DAILY)
    assert "each month's on the session its Employment Situation release came out" in text and "RELEASES (" in text and "count ONE release per calendar period" in text


def test_CONTROL_reads_with_no_monthly_or_weekly_release_are_told_no_release_rule():
    assert dc.script_release_rule(["SPY", "EV-FRR-D0"]) is None
    assert dc.script_release_rule([]) is None


def test_THE_FINDING_the_formula_repair_reads_one_release_per_month():
    avg = call("sma", sym("EV-FUR-D0"), N(3))
    got = refused_by(dc.check_release_averages, patch(create([{"key": "u", "tree": avg}])), DAILY)
    assert got is not None and got.gate == "envelope:release-average"
    assert 'valuewhenOccurrence(month != month[1], sym("EV-FUR-D0", close)[1], 0)' in got.detail
    assert "a release that repeats the one before still counts" in got.detail
    assert "!= sym(" not in got.detail


def test_CONTROL_a_release_with_no_calendar_period_keeps_the_change_reading():
    quarterly = next(t for t, (code, word) in dc._release_cadences().items() if code is None)
    avg = call("sma", sym(quarterly), N(4))
    got = refused_by(dc.check_release_averages, patch(create([{"key": "q", "tree": avg}])), DAILY)
    assert got is not None and f'valuewhenOccurrence(sym("{quarterly}", close) != sym("{quarterly}", close)[1]' in got.detail


# ── T218: economic reads in one unit ─────────────────────────────────────────────────────────────────────────

NET = op("-", op("-", sym("ECON:USFEDBAL"), sym("ECON:USTGA")), sym("ECON:USRRP"))


def test_THE_UNITS_are_the_registrys():
    assert dc.econ_unit("ECON:USFEDBAL") == ("usd", 1_000_000.0, "Millions USD")
    assert dc.econ_unit("ECON:USRRP") == ("usd", 1.0, "USD")
    assert dc.econ_unit("SPY") is None and dc.econ_unit("ECON:NOT_A_SERIES") is None
    # derived, never restated: the registry's own scale is the one read
    assert dc.econ_unit("ECON:USTGA")[1] == float(registry.get("USTGA")["units"]["scale"])


def test_THE_FINDING_T218s_net_liquidity_subtracts_dollars_from_millions_and_is_refused():
    got = refused_by(dc.check_unit_scales, patch(create([{"key": "nl", "tree": NET}])))
    assert got is not None and got.gate == "envelope:unit-scale"
    assert "ECON:USFEDBAL is in Millions USD and ECON:USRRP in USD" in got.detail and 'sym("ECON:USRRP", close) / 1000000' in got.detail
    assert "say in `reply` which unit the line is in" in got.detail


def test_CONTROL_the_same_line_in_one_unit_passes():
    one = op("-", op("-", sym("ECON:USFEDBAL"), sym("ECON:USTGA")), op("/", sym("ECON:USRRP"), N(1_000_000)))
    assert refused_by(dc.check_unit_scales, patch(create([{"key": "nl", "tree": one}]))) is None
    scaled = op("-", op("*", sym("ECON:USFEDBAL"), N(1_000_000)), sym("ECON:USRRP"))
    assert refused_by(dc.check_unit_scales, patch(create([{"key": "nl", "tree": scaled}]))) is None
    same = op("-", sym("ECON:USFEDBAL"), sym("ECON:USTGA"))
    assert refused_by(dc.check_unit_scales, patch(create([{"key": "nl", "tree": same}]))) is None


def test_CONTROL_reads_in_different_base_units_are_not_this_rule():
    # a ratio, or jobs beside dollars, is the member's own choice: only one base unit at two scales is held
    ratio = op("/", sym("ECON:USFEDBAL"), sym("ECON:USRRP"))
    assert refused_by(dc.check_unit_scales, patch(create([{"key": "r", "tree": ratio}]))) is None
    assert dc.econ_unit("ECON:USNFP")[:2] == ("jobs", 1000.0)          # thousands of jobs: another unit, another scale
    mixed = op("-", sym("ECON:USFEDBAL"), sym("ECON:USNFP"))
    assert refused_by(dc.check_unit_scales, patch(create([{"key": "m", "tree": mixed}]))) is None


def test_AT_THE_SHAPES_the_unit_rule_runs_with_the_others():
    got = refused_by(dc.check_formula_shapes, patch(create([{"key": "nl", "tree": NET}])), "net liquidity", DAILY)
    assert got is not None and got.gate == "envelope:unit-scale"
