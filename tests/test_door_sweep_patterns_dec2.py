"""⭐⭐ (2026-12-02 final capability sweep, fix lane "patterns") rails for the items that lost a reply's OPENING sentence.

T277 ("hang seng index") and T287 ("fidelity contrafund's aapl position") were refused rightly, but the member read no
"why": the held-data corrector (`data_catalogue.corrected`) took a TRUE absence ("no economic data from Hong Kong", "no
fund-level 13F data") for a false claim, cut the whole opening sentence, and added an unrelated "UCT does hold" line
(the 10-year Treasury yield on a Hang Seng request). The openings below reproduce the production reasons byte for byte
under the corrector as it stood.

T298 ("fred CPIAUCSL index level") lost its opening sentence to the adjustable-claim mend
(`definition_conversation.mend_adjustable_claims`, `usage.mended = adjustable-claim-cut`): "seasonally adjusted" in the
series' own description was read as calling "1982" a setting.

Each rail has CONTROLS: what the corrector and the mend must still do.
"""
import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as dc

T277_REST = ("The closest I can build is a comparison line against a symbol this engine does serve (for example "
             "INDEX:SPX, INDEX:NDX or INDEX:RUT) — say the word and I'll write that.")
T287_REST = ("The closest institutional figures available are the stock's own institutional ownership series "
             "(institutional holders, shares held by institutions, quarter-over-quarter change in institutional shares, "
             "and fund adds), which are read by a formula or a JavaScript indicator, not inside a Pine script; tell me "
             "if you'd like one of those built instead.")

T277_OPENINGS = [
    "UCT doesn't serve the Hang Seng Index or any foreign index — this engine has no bars for non-US markets or "
    "economic data from Hong Kong.",
    "This engine reads no Hang Seng Index bars and no economic data from outside the US.",
    "There's no Hang Seng Index data in this engine, nor any foreign economic data series.",
]
T287_OPENINGS = [
    "There's no fund-level 13F data here, so Fidelity Contrafund's AAPL position can't be shown.",
    "UCT doesn't hold 13F holdings for Fidelity Contrafund or any single fund.",
    "This engine has no 13F holdings for Fidelity Contrafund, only aggregates.",
    "UCT has no mutual fund 13F holdings, so Contrafund's AAPL position can't be charted.",
]


@pytest.mark.parametrize("opening, rest", [(o, T277_REST) for o in T277_OPENINGS] + [(o, T287_REST) for o in T287_OPENINGS])
def test_a_refusals_opening_why_survives_the_held_data_corrector(opening, rest):
    fixed, claims = cat.corrected(opening + " " + rest)
    assert claims == [], claims
    assert fixed == opening + " " + rest
    assert "UCT does hold" not in fixed                       # (T277: no 10-year Treasury offer on a Hang Seng request)


def test_a_spaced_dash_keeps_the_clause_before_a_false_claim():
    fixed, claims = cat.corrected("UCT doesn't serve the Hang Seng Index — this engine has no open interest either. X.")
    assert [c["ticker"] for c in claims] == ["EV-FOC-D0"]
    assert fixed.startswith("UCT doesn't serve the Hang Seng Index.")


@pytest.mark.parametrize("text, ticker", [
    ("UCT has no short interest data. The closest is X.", "EV-FSI-D0"),
    ("This engine doesn't have institutional ownership or 13F data. Closest X.", "EV-FHS-D0"),
    ("There is no economic data here. X.", "ECON:UST10Y"),
    ("UCT has no short interest for AAPL. X.", "EV-FSI-D0"),                     # a ticker is not a named holder
    ("UCT has no open interest for This chart's options. X.", "EV-FOC-D0"),      # nor a capitalised common word
    ("The engine has no 13F data, so I can't build that. X.", "EV-FHS-D0"),
])
def test_controls_the_corrector_still_takes_out_a_false_claim(text, ticker):
    fixed, claims = cat.corrected(text)
    assert [c["ticker"] for c in claims] == [ticker]
    assert f"({ticker})" in fixed


#: (review of #3715) a NAME after the data word is no exemption unless it is a fund or a place outside the US: a company,
#: an exchange or the US names the stock's own data, which UCT holds. Each of these was caught before this lane and must be.
NAMED_BUT_HELD = [
    "UCT has no short interest data for Tesla.",
    "UCT does not serve open interest for Nvidia options.",
    "UCT has no implied volatility from Cboe.",
    "UCT doesn't have shares outstanding for Alphabet.",
    "UCT has no put/call ratio for Amazon.",
    "UCT has no economic data for the United States.",
    "No short interest is available for Tesla — so I built the volume line instead.",
    "UCT has no 13F institutional ownership data for Microsoft.",
    "UCT doesn't hold institutional ownership data on Berkshire Hathaway shares.",
    # (re-review of #3715) a fund-like NAME is an exemption for a 13F / institutional-holdings claim only, and only a
    # whole-word Fund / Contrafund or a firm noun not followed by a company's own word (Corp, stock)
    "UCT has no short interest for Apollo Global Management.",
    "UCT has no options data / implied volatility for Brookfield Asset Management.",
    "UCT has no implied volatility for Brookfield Asset Management.",
    "UCT has no short interest data for KKR Investments.",
    "UCT has no open interest for Blackstone Capital stock.",
    "UCT has no institutional ownership for Ares Management Corp.",
    "UCT has no short interest for the Fundamental Global stock.",
    "UCT has no 13F holdings for Fundamental Global.",
    "UCT has no short interest for the Invesco QQQ Trust fund.",
    # (final re-review of #3715) the name goes on past the firm noun, or is a possessive: a stock
    "UCT has no institutional ownership data for Capital One.",
    "UCT has no institutional ownership for Ares Management's shares.",
    "UCT has no institutional ownership for Fundrise.",          # "fund" only as a WHOLE word
    "UCT has no 13F holdings for Blackstone Capital stock.",     # a company's own word after the firm noun
]


@pytest.mark.parametrize("text", NAMED_BUT_HELD)
def test_a_company_an_exchange_or_the_us_after_the_data_word_is_still_a_false_claim(text):
    assert cat.false_claims(text), text


@pytest.mark.parametrize("text", [
    "UCT has no 13F holdings for Fidelity Contrafund.",
    "UCT doesn't hold 13F positions for the Vanguard Total Stock Market Index Fund.",
    "UCT has no 13F data for Renaissance Technologies LLC.",
    "UCT has no 13F institutional ownership data for Renaissance Technologies LLC.",
    "UCT has no 13F holdings for Apollo Global Management.",
    "UCT has no 13F holdings for the Magellan Fund's portfolio.",   # a fund's own possessive is still the fund
    "UCT has no 13F holdings for Third Point Partners' book.",
    "UCT has no economic data from Japan.",
    "UCT does not hold Treasury yields from Europe.",
])
def test_a_named_fund_or_a_place_outside_the_us_after_it_is_a_true_absence(text):
    assert cat.false_claims(text) == [], text


# ── T298: the adjustable-claim mend ──────────────────────────────────────────────────────────────────────────────────

T298_REST = ("Each month's release is placed on the session after the day it was published (never a later revision put "
             "back on an earlier date) and held flat until the next release.")
CPI = {"type": "sym", "value": "FRED:CPIAUCSL", "args": [{"type": "series", "name": "close"}]}
CLOSE = {"type": "series", "name": "close"}


def env(reply, tree=CPI):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "reply": reply,
            "ops": [{"op": "create", "name": "x", "placement": "pane", "outputs": [{"key": "a", "label": "A", "tree": tree}]}]}


@pytest.mark.parametrize("opening", [
    "I plotted the Consumer Price Index for All Urban Consumers (FRED:CPIAUCSL, index 1982-1984 = 100, seasonally "
    "adjusted) as a line in its own pane.",
    "I plotted FRED's CPI index level (CPIAUCSL, seasonally adjusted, 1982-84 = 100) in a pane below the chart.",
    "This draws the 20-day split-adjusted close average, not the dividend-adjusted one.",
    "I plotted CPI (inflation-adjusted dollars, 1982-84 = 100) in its own pane.",
])
def test_adjusted_describing_the_data_is_no_settings_claim_and_the_opening_survives(opening):
    e = env(opening + " " + T298_REST)
    mended, n = dc.mend_adjustable_claims(e, {"empty": True})
    assert n == 0 and mended["reply"] == opening + " " + T298_REST
    dc.check_adjustable_claims(e, {"empty": True})          # and no repair is asked for


SMA20 = {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": 20}]}


#: (re-review of #3715) the opening sentences a clause cut garbled ("Built ADX with.", "Built a MACD (12, 26, 9) with.",
#: "...whose bars are, and which marks...", "Built a 20/50 cross and the 20 fixed.", "...retracement and which is drawn in
#: gold."). The opening sentence is never rewritten: the mend leaves the reply whole and the check repairs it.
GARBLED_BY_A_CLAUSE_CUT = [
    "Built ADX with its 25 level adjustable in the settings.",
    "Built a MACD (12, 26, 9) with each length adjustable in the settings.",
    "Built a 3-bar pattern whose bars are each adjustable, and which marks the breakout.",
    "Built a 20/50 cross with the 50 adjustable and the 20 fixed.",
    "Built a line at the 0.618 retracement, which you can change in the settings and which is drawn in gold.",
    "A 20-day average with a 3-bar delay, both adjustable in the settings.",
]


@pytest.mark.parametrize("opening", GARBLED_BY_A_CLAUSE_CUT)
def test_an_opening_sentence_that_claims_is_never_rewritten_the_check_repairs_it(opening):
    e = env(opening + " It is drawn on price.", SMA20)
    mended, n = dc.mend_adjustable_claims(e, {"empty": True})
    assert n == 0 and mended is e and mended["reply"].startswith(opening)
    with pytest.raises(dc._Refused):
        dc.check_adjustable_claims(e, {"empty": True})


@pytest.mark.parametrize("reply", [
    # (review of #3715) "adjusted for" / "un-adjusted" about a NUMBER are claims, not descriptions of the data
    "The 14 can be adjusted for shorter swings.",
    "The 2.0 multiplier is adjusted for volatility, change it any time.",
    "The 50 can be un-adjusted later in settings.",
])
def test_adjusted_about_a_number_is_still_a_claim(reply):
    with pytest.raises(dc._Refused):
        dc.check_adjustable_claims(env("I built the 20-day average. " + reply, SMA20), {"empty": True})


def test_control_a_later_false_sentence_is_still_mended_away():
    tree = {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": 20}]}
    e = env("I built the 20-day average of the close. The 3-bar delay is adjustable in the settings.", tree)
    mended, n = dc.mend_adjustable_claims(e, {"empty": True})
    assert n == 1 and mended["reply"] == "I built the 20-day average of the close."


@pytest.mark.parametrize("reply", ["The 3 is adjustable.", "You can tune the 50 in the settings.",
                                   "Inflation figures aside, the 7 is adjustable."])
def test_control_a_plain_adjustable_claim_is_still_refused(reply):
    tree = {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": 20}]}
    with pytest.raises(dc._Refused):
        dc.check_adjustable_claims(env(reply, tree), {"empty": True})


# ── T104 / T106 / T107 / T109 / T257: the names reach CHECKED library entries ──────────────────────────────────────────
# (values: tests/named_indicators_values_sweep.py, held by tests/test_named_indicators_values.py)

from api.services import named_indicators as ni  # noqa: E402
import re as _re_lib  # noqa: E402
from tests.test_p2_truth_server import conv  # noqa: E402,F401 -- fixture by name

DAILY = {"sym": "AAPL", "tf": "D"}
S = lambda n: {"type": "series", "name": n}  # noqa: E731
N = lambda v: {"type": "num", "value": v}  # noqa: E731
OP = lambda name, *a: {"type": "op", "name": name, "args": list(a)}  # noqa: E731
CALL = lambda name, *a: {"type": "call", "name": name, "args": list(a)}  # noqa: E731
OFF = lambda k, x: {"type": "offset", "value": k, "args": [x]}  # noqa: E731
ADX = CALL("adx", S("high"), S("low"), S("close"), N(14))
EMA20 = CALL("ema", S("close"), N(20))


@pytest.mark.parametrize("words, entry_id", [
    ("heikin ashi strong trend: HA candle green with no lower wick, shade background", "heikin_ashi_trend"),   # T104
    ("larry williams smash day reversal", "smash_day_reversal"),                                              # T106
    ("holy grail setup raschke's", "holy_grail_setup"),                                                       # T107
    ("darvas boxs pls", "darvas_box"),                                                                        # T109
    ("kalman filter on close, smooth it out", "kalman_filter"),                                               # T257
    # CONTROLS: other plain phrasings of the same asks
    ("mark strong heikin ashi candles with no lower shadow", "heikin_ashi_trend"),
    ("smash day buy signals", "smash_day_reversal"),
    ("show me the holy grail pullback entries", "holy_grail_setup"),
    ("darvas box breakout", "darvas_box"),
    ("add a kalman smoother", "kalman_filter"),
])
def test_the_sweeps_pattern_names_reach_their_checked_entry(conv, words, entry_id):
    r = conv.understand_turn(words, DAILY)
    assert r["refusal"] is None, r["refusal"]
    assert [e["id"] for e in r["named"]] == [entry_id], r["named"]


def test_heikin_ashi_candles_stay_a_held_name_for_a_script(conv):
    """CONTROL: drawing the CANDLES is still a script (the held name), and its reason no longer says a formula cannot
    carry the HA open (it can: Heikin Ashi Trend's accum)."""
    r = conv.understand_turn("heikin ashi candles", DAILY)
    assert not r.get("named") and r["refusal"] is not None
    held = ni.entry("heikin_ashi")
    assert "cannot carry" not in held["why"] and "Heikin Ashi Trend" in held["why"]


def _create(outputs):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "reply": "Built it.",
            "assumptions": [], "ops": [{"op": "create", "name": "X", "placement": "price", "primary": outputs[0]["key"],
                                        "outputs": outputs}]}


#: what the sweep built for each name (`run.json`, 2026-12-02): each is refused by the named-formula gate
SWEEP_BUILDS = {
    # T104: a small lower wick on the REAL bar
    "heikin_ashi_trend": OP("<=", OP("-", CALL("min", S("open"), S("close")), S("low")),
                            OP("*", N(0.05), OP("-", S("high"), S("low")))),
    # T106: the smash test on the CURRENT bar
    "smash_day_reversal": OP("&&", OP("<", S("close"), CALL("lowest", OFF(1, S("low")), N(5))),
                             OP(">", S("high"), OFF(1, S("high")))),
    # T107: ADX above 30 ANY time in the last 100 bars
    "holy_grail_setup": OP("&&", OP(">", OFF(1, CALL("highest", ADX, N(100))), N(30)),
                           OP("&&", OP("<=", S("low"), EMA20), OP(">", OFF(1, S("low")), OFF(1, EMA20)))),
    # T109: a generic 4/4 swing-pivot band
    "darvas_box": CALL("valuewhen", OP("!", CALL("na", CALL("pivothigh", S("high"), N(4), N(4)))),
                       CALL("pivothigh", S("high"), N(4), N(4)), N(500)),
    # T257 (what it offered instead): an adaptive average
    "kalman_filter": CALL("ema", S("close"), N(20)),
}


@pytest.mark.parametrize("entry_id", sorted(SWEEP_BUILDS))
def test_the_checked_formula_is_accepted_and_the_sweeps_build_is_not(conv, entry_id):
    e = ni.entry(entry_id)
    conv.check_named(_create([{"key": o["key"], "label": o["label"], "tree": o["tree"]} for o in e["outputs"]]), None, [e])
    with pytest.raises(conv._Refused) as caught:
        conv.check_named(_create([{"key": "x", "label": "X", "tree": SWEEP_BUILDS[entry_id]}]), None, [e])
    assert caught.value.gate == conv.NAMED_GATE


def test_the_kalman_entry_says_it_is_the_standard_one_dimensional_form():
    note = ni.entry("kalman_filter")["evidence"]["published"]["note"]
    assert "standard one-dimensional form" in note and "P += Q" in note and "K = P / (P + R)" in note
    assert {p["key"] for p in ni.entry("kalman_filter")["params"]} == {"q", "r"}
    # (review of #3715) what the member reads names the gain too: the settled (steady-state) gain, not a running one
    says = ni.entry("kalman_filter")["outputs"][0]["says"]
    assert "settled gain" in says and "one-dimensional Kalman filter" in says


def test_the_darvas_top_is_held_as_long_as_its_bottom_can_be():
    """(review of #3715) the top's valuewhen window and the bottom's guard window are ONE number, so an old box never
    draws a top with no bottom (or a bottom under a top already dropped)."""
    top, bottom = (o["formula"] for o in ni.entry("darvas_box")["outputs"][:2])
    top_window = int(_re_lib.search(r", high\[3\], (\d+)\)$", top).group(1))
    guard_window = int(_re_lib.search(r"^!na\(valuewhen\(.*?, high\[3\], (\d+)\)\)", bottom).group(1))
    assert top_window == guard_window == 300


def _bar(i, o, h, l, c):
    return {"t": f"2024-{1 + i // 28:02d}-{1 + i % 28:02d}", "o": o, "h": h, "l": l, "c": c, "v": 1e6}


def _trend_then_pullback():
    out, c = [], 100.0
    for _ in range(80):                       # a steady advance: ADX far above 30
        o, c = c, c * 1.012
        out.append(_bar(len(out), o, c * 1.003, o * 0.997, c))
    for _ in range(6):                        # the pullback to the 20 EMA
        o, c = c, c * 0.985
        out.append(_bar(len(out), o, o * 1.001, c * 0.995, c))
    for _ in range(6):                        # and the move back up through the touch bar's high
        o, c = c, c * 1.015
        out.append(_bar(len(out), o, c * 1.003, o * 0.999, c))
    return out


def test_the_holy_grail_fires_and_its_reference_tells_it_apart():
    """The values file's seeds hold no first pullback with ADX above 30, so there both outputs are 0 on every compared
    bar (`test_named_indicators_slice3.RARE_ON_THESE_BARS`). Here they fire, the engine equals the reference on every
    bar, and the sweep's build (T107: ADX above 30 any time in 100 bars, no touch-bar ADX) is a different series."""
    from api.services import ast_interpret, call_expansions
    from tests.named_indicators_values_sweep import holy_grail
    bars = _trend_then_pullback()
    e = ni.entry("holy_grail_setup")
    buy = [1.0 if v in (True, 1, 1.0) else 0.0
           for v in ast_interpret.interpret(call_expansions.expand_calls(e["outputs"][0]["tree"]), bars)]
    assert buy == holy_grail(True)(bars) and sum(buy) >= 1
    sell = [1.0 if v in (True, 1, 1.0) else 0.0
            for v in ast_interpret.interpret(call_expansions.expand_calls(e["outputs"][1]["tree"]), bars)]
    assert sell == holy_grail(False)(bars)
    # CONTROL: the T107 touch (no entry trigger, its own ADX rule) marks another bar than the confirmed entry
    swept = [1.0 if v in (True, 1, 1.0) else 0.0
             for v in ast_interpret.interpret(call_expansions.expand_calls(SWEEP_BUILDS["holy_grail_setup"]), bars)]
    assert swept != buy


# ── T110: an FVG request is handed the checked Fair Value Gaps recipe ──────────────────────────────────────────────────
# (the assistant's own script closed every gap on the bar that made it; the recipe tests the open gaps BEFORE this
# bar's gap is added: app/src/components/chart/supportLoop/assistantRecipes.values.test.js::fair-value-gaps)

from api.services import pine_authoring as pa  # noqa: E402


@pytest.mark.parametrize("words", [
    "bullish fair value gaps ICT style, box until filled",                                     # T110, as asked
    # CONTROLS: other phrasings of the same ask
    "mark FVGs on the chart",
    "draw every fair value gap and extend it until price fills it",
    "bearish fvg boxes",
    "show the price imbalance gaps from three-bar moves",
])
def test_an_fvg_request_is_handed_the_fair_value_gap_recipe(words):
    found = pa.recipes_for(words)
    assert found and found[0]["id"] == "fair-value-gaps", [r["id"] for r in found]


@pytest.mark.parametrize("words, first", [
    ("unfilled gaps", "gap-zones"),                     # CONTROL: a plain opening gap is still the gap-zones recipe
    ("gap fill", "gap-zones"),
    ("mark supply and demand zones", "supply-demand-zones"),
])
def test_the_other_gap_and_zone_recipes_still_come_first_for_their_words(words, first):
    assert pa.recipes_for(words)[0]["id"] == first


def test_the_recipe_never_tests_a_gap_on_the_bar_that_made_it():
    """The fill loop comes BEFORE the new gap is pushed, and the recipe says why to the script turn."""
    r = next(x for x in pa.recipes() if x["id"] == "fair-value-gaps")
    src = r["source"]
    assert src.index("for i = array.size(bulls) - 1 to 0") < src.index("array.push(bulls, box.new(")
    assert "low <= box.get_bottom(b)" in src                         # the full fill: a later low reaches high[2]
    assert "NEVER ITS OWN FILL" in r["shows"]


def test_the_kept_boxes_never_reach_the_box_ceiling():
    """(review of #3715) three arrays of at most `keep` boxes each: at the input's largest `keep` they stay under
    max_boxes_count, so the oldest-box collector never deletes an OPEN gap (which then could never fill)."""
    import re
    src = next(x for x in pa.recipes() if x["id"] == "fair-value-gaps")["source"]
    ceiling = int(re.search(r"max_boxes_count=(\d+)", src).group(1))
    keep_max = int(re.search(r'keep = input\.int\(\d+, "Gaps kept", minval=1, maxval=(\d+)\)', src).group(1))
    assert src.count("var box[] ") == 3 and 3 * keep_max < ceiling


# ── T165: the ADR after earnings is averaged over ONLY the sessions since the report ───────────────────────────────────
# (`api/services/formula_data_recipes.py::post_earnings_adr`, handed to the turn as `uct_language_notes.data_recipes`)

import datetime as _dt  # noqa: E402
import json as _json  # noqa: E402
import math as _math  # noqa: E402
import pathlib as _pathlib  # noqa: E402
import random as _random  # noqa: E402
import re as _re  # noqa: E402

from api.services import formula_data_recipes as fdr  # noqa: E402

PEA = "ADR after earnings versus the ADR before them"
PEA_FIXTURE = _json.loads((_pathlib.Path(__file__).parent / "fixtures" / "authoring" / "post_earnings_adr_recipe.json")
                          .read_text(encoding="utf-8"))


@pytest.mark.parametrize("words", [
    "average daily range in the 10 days after earnings vs normal ADR",                         # T165, as asked
    # CONTROLS: other phrasings of the same ask
    "adr after earnings",
    "how does ADR change post-earnings",
    "daily range expansion after earnings compared with usual",
    "average daily range since earnings for 10 sessions",
])
def test_the_post_earnings_adr_ask_is_handed_its_recipe(words):
    from api.services import definition_conversation as dc
    got = dc._served_data_turn_notes({"tf": "D"}, words).get("data_recipes") or []
    assert PEA in {r["name"] for r in got}


@pytest.mark.parametrize("words", [
    "adr 20", "average daily range", "volume in the days after earnings", "days since earnings", "range expansion",
    "earnings date", "plot ROE",
    # (review of #3715) "range" alone beside "post earnings" is not the ADR
    "post earnings drift scan with an orange range box", "my address book after earnings", "quadrant chart after earnings",
])
def test_CONTROL_other_asks_are_not_handed_it(words):
    from api.services import definition_conversation as dc
    got = dc._served_data_turn_notes({"tf": "D"}, words).get("data_recipes") or []
    assert PEA not in {r["name"] for r in got}


def test_a_single_phrase_asked_entry_still_matches_as_before():
    """`asked` took tuples (every phrase present); a plain phrase is unchanged."""
    reads = {t: {"charts": ["D"]} for r in fdr.RECIPES for t in fdr.tickers_of(r)}
    assert [r["name"] for r in fdr.recipes_for("plot ROE", reads, "D")] == ["return on equity"]
    assert fdr.recipes_for("adr", reads, "D") == [] and fdr.recipes_for("after earnings", reads, "D") == []


def _restored(formula):
    for st in PEA_FIXTURE["standins"]:
        formula = _re.sub(r"\b" + st["as"] + r"\b", st["read"].replace("\\", "\\\\"), formula)
    return formula


def test_the_fixture_is_the_recipe_with_its_reads_stood_in():
    r = next(x for x in fdr.RECIPES if x["id"] == "post_earnings_adr")
    assert fdr.tickers_of(r) == ["EV-FRD-D0", "EV-FLS-D0"]
    stood = r["formula"]
    for st in PEA_FIXTURE["standins"]:
        assert _re.search(r"\b" + st["as"] + r"\b", r["formula"]) is None     # a field the recipe never reads itself
        stood = stood.replace(st["read"], st["as"])
    assert PEA_FIXTURE["standin_formula"] == stood and _restored(stood) == r["formula"]
    assert "sma(high / low, 10)" not in r["formula"] and "accum(" in r["formula"] and "valuewhen(" in r["formula"]


#: EV-FLS-D0's codes: 1 before the open, 2 after the close, 3 during the session, None where the calendar gives none
BMO, AMC, DURING, NO_SESSION = 1, 2, 3, None
_EPOCH = _dt.date(1970, 1, 1)
#: weekdays with no session in the synthetic calendar (a holiday report date is tested on one of them)
_HOLIDAYS = {_dt.date(2024, 7, 4), _dt.date(2024, 9, 2), _dt.date(2024, 11, 28)}


def _sessions(start=_dt.date(2023, 7, 3), n=440):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5 and d not in _HOLIDAYS:
            out.append(d)
        d += _dt.timedelta(days=1)
    return out


def _pea_bars(reports, seed=5, timed=True):
    """Daily bars standing in the two reads. `reports` is ``[(report date, calendar date or None, session)]``: EV-FRD-D0
    (`v`) is the calendar days from the latest report date, known from the first session AFTER it; EV-FLS-D0 (`o`) is
    the calendar's session, placed the same way from the CALENDAR's date (which may differ, or be missing: then the
    previous session is carried), a None session blank until the next step. `t` is unix seconds (or, untimed, the
    store's YYYYMMDD int, where `time` is blank)."""
    days = _sessions()
    rnd, bars, c = _random.Random(seed), [], 100.0
    frd_pts = sorted([(_dt.date(2023, 6, 1), None)] + [(r, None) for r, _c, _s in reports])
    fls_pts = sorted([(_dt.date(2023, 6, 1), NO_SESSION)] + [(cal, s) for _r, cal, s in reports if cal is not None],
                     key=lambda p: p[0])
    for d in days:
        o = c * (1 + rnd.uniform(-.01, .01))
        c = o * (1 + rnd.uniform(-.03, .03))
        h, l = max(o, c) * (1 + rnd.uniform(0, .02)), min(o, c) * (1 - rnd.uniform(0, .02))
        rep = max(r for r, _ in frd_pts if r < d)
        fls = max(fls_pts, key=lambda p: p[0] if p[0] < d else _dt.date.min)[1]
        t = (int(_dt.datetime(d.year, d.month, d.day, 14, 30, tzinfo=_dt.timezone.utc).timestamp()) if timed
             else int(d.strftime("%Y%m%d")))
        bars.append({"t": t, "day": d, "o": fls, "h": h, "l": l, "c": c, "v": float((d - rep).days)})
    return bars


def _pea_reference(bars, reports):
    """On each bar from the report-known bar K (the first session after the report date R): mean(high / low - 1) over the
    sessions from the first reaction day through this one while there are at most 10, over the classic ADR % 20 of the
    20 sessions ending before the first reaction day; blank elsewhere. The session read is the calendar's as it stands
    on K: its latest row dated before K's day (for a calendar that lacks or misdates the report, the PREVIOUS report's:
    the accepted stale-carry risk). The first reaction day is R's own session (K - 1) only when K - 1 IS R and that
    session is before the open or during it; the ADR ends on K - 1 when K - 1 is before R or the session is after the
    close; else on K - 2. A chart whose bars carry no time knows neither. Reads no bar after the one it is on."""
    timed = bars[0]["t"] > 10 ** 9
    calendar = sorted([(_dt.date(2023, 6, 1), NO_SESSION)] + [(cal, s) for _r, cal, s in reports if cal is not None],
                      key=lambda p: p[0])

    def session_on(day):
        return [s for d, s in calendar if d < day][-1]
    rr = [b["h"] / b["l"] - 1 for b in bars]
    out, known, rep = [], None, None
    for i, b in enumerate(bars):
        if i > 0 and b["v"] < bars[i - 1]["v"]:
            known, rep = i, b["day"] - _dt.timedelta(days=int(b["v"]))
        if known is None or known < 22:
            out.append(float("nan"))
            continue
        prior = bars[known - 1]["day"]
        session = session_on(bars[known]["day"]) if timed and prior == rep else None
        first = known - 1 if session in (BMO, DURING) else known
        if timed and (prior < rep or session == AMC):
            end = known - 1
        else:
            end = known - 2
        if i - first + 1 > 10:
            out.append(float("nan"))
            continue
        normal = 100 * (sum(bars[j]["h"] / bars[j]["l"] for j in range(end - 19, end + 1)) / 20 - 1)
        out.append(100 * sum(rr[first:i + 1]) / (i - first + 1) / normal)
    return out


def _blank(v):
    return v is None or (isinstance(v, float) and _math.isnan(v))


def _pea_engine(bars):
    from api.services import ast_interpret, call_expansions
    rows = [{k: b[k] for k in ("t", "o", "h", "l", "c", "v")} for b in bars]
    return ast_interpret.interpret(call_expansions.expand_calls(PEA_FIXTURE["tree"]), rows)


_D = _dt.date
#: each case: two reports in the compared bars (from bar 300), (report date, the calendar's date for it, its session)
PEA_CASES = {
    "before the open, a weekday": [(_D(2024, 11, 6), _D(2024, 11, 6), BMO), (_D(2025, 2, 4), _D(2025, 2, 4), DURING)],
    "after the close, a weekday": [(_D(2024, 11, 6), _D(2024, 11, 6), AMC), (_D(2025, 2, 4), _D(2025, 2, 4), BMO)],
    # (re-review of #3715) a Saturday report (Berkshire's) or a holiday one: the previous bar is BEFORE the report, so it
    # is neither a reaction day nor out of the ADR before it, whatever the session says
    "before the open, a Saturday": [(_D(2024, 11, 2), _D(2024, 11, 2), BMO), (_D(2025, 2, 4), _D(2025, 2, 4), AMC)],
    "before the open, a holiday": [(_D(2024, 11, 28), _D(2024, 11, 28), BMO), (_D(2025, 2, 4), _D(2025, 2, 4), BMO)],
    # (final re-review of #3715) a company that always reports before the open: the session never changes, and is read
    "the calendar repeats the session": [(_D(2024, 8, 6), _D(2024, 8, 6), BMO), (_D(2024, 11, 6), _D(2024, 11, 6), BMO),
                                         (_D(2025, 2, 4), _D(2025, 2, 4), BMO)],
    "the calendar dates it a day later": [(_D(2024, 11, 6), _D(2024, 11, 7), BMO), (_D(2025, 2, 4), _D(2025, 2, 4), BMO)],
    # the calendar lacks the report: the PREVIOUS report's session (after the close) is still carried and read (accepted)
    "the calendar lacks the report": [(_D(2024, 8, 6), _D(2024, 8, 6), AMC), (_D(2024, 11, 6), None, BMO),
                                      (_D(2025, 2, 4), _D(2025, 2, 4), BMO)],
    "the calendar gives no session": [(_D(2024, 11, 6), _D(2024, 11, 6), NO_SESSION), (_D(2025, 2, 4), _D(2025, 2, 4), BMO)],
}


@pytest.mark.parametrize("timed", [True, False])
@pytest.mark.parametrize("case", sorted(PEA_CASES))
def test_the_post_earnings_adr_equals_its_independent_calculation(case, timed):
    reports = PEA_CASES[case]
    bars = _pea_bars(reports, timed=timed)
    got, want = _pea_engine(bars), _pea_reference(bars, reports)
    n = 0
    for i in range(300, len(bars)):
        assert _blank(got[i]) == _blank(want[i]), (case, i, bars[i]["day"], got[i], want[i])
        if not _blank(want[i]):
            n += 1
            assert _math.isclose(got[i], want[i], rel_tol=1e-9), (case, i, bars[i]["day"], got[i], want[i])
    assert n >= 18                     # two reports in the compared bars, 9 or 10 sessions shown each


def _first_known(bars, from_day):
    return next(i for i in range(1, len(bars)) if bars[i]["day"] > from_day and bars[i]["v"] < bars[i - 1]["v"])


@pytest.mark.parametrize("case, reaction_day_is_report_day, adr_ends_on_prior_bar", [
    ("before the open, a weekday", True, False),
    ("after the close, a weekday", False, True),
    ("before the open, a Saturday", False, True),      # Friday came before the report: pre-report, in the ADR
    ("before the open, a holiday", False, True),
    ("the calendar repeats the session", True, False),   # a consistent before-the-open reporter keeps its report day
    ("the calendar dates it a day later", False, False),
    ("the calendar lacks the report", False, True),      # the stale carry (after the close) is read: the accepted risk
])
def test_the_report_session_decides_the_window_and_nothing_is_read_ahead(case, reaction_day_is_report_day,
                                                                         adr_ends_on_prior_bar):
    bars = _pea_bars(PEA_CASES[case])
    got = _pea_engine(bars)
    known = _first_known(bars, _D(2024, 10, 1))
    assert _blank(got[known - 1])                       # the bar before the report is known: nothing is drawn
    r = [b["h"] / b["l"] - 1 for b in bars]
    first = known - 1 if reaction_day_is_report_day else known
    end = known - 1 if adr_ends_on_prior_bar else known - 2
    normal = 100 * (sum(bars[j]["h"] / bars[j]["l"] for j in range(end - 19, end + 1)) / 20 - 1)
    assert _math.isclose(got[known + 2], 100 * sum(r[first:known + 3]) / (known + 3 - first) / normal, rel_tol=1e-9)
    # NO LOOK-AHEAD: every value is the same on the bars up to it alone
    for i in range(known - 1, known + 10):
        alone = _pea_engine(bars[:i + 1])[i]
        assert _blank(alone) == _blank(got[i]) and (_blank(alone) or _math.isclose(alone, got[i], rel_tol=1e-12)), i
    # CONTROL: the sweep's rolling 10-bar ADR is NOT this on the 3rd session (it averages pre-report sessions)
    rolling = 100 * (sum(b["h"] / b["l"] for b in bars[known - 7:known + 3]) / 10 - 1)
    assert not _math.isclose(got[known + 2], rolling / normal, rel_tol=1e-3)
