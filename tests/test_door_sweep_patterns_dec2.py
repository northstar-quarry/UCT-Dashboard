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
    "This draws the 20-day split-adjusted close average, not adjusted for dividends.",
])
def test_adjusted_describing_the_data_is_no_settings_claim_and_the_opening_survives(opening):
    e = env(opening + " " + T298_REST)
    mended, n = dc.mend_adjustable_claims(e, {"empty": True})
    assert n == 0 and mended["reply"] == opening + " " + T298_REST
    dc.check_adjustable_claims(e, {"empty": True})          # and no repair is asked for


def test_an_opening_sentence_that_does_claim_is_never_cut_the_check_repairs_it():
    tree = {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": 20}]}
    e = env("A 20-day average with a 3-bar delay, both adjustable in the settings. It is drawn on price.", tree)
    mended, n = dc.mend_adjustable_claims(e, {"empty": True})
    assert n == 0 and mended is e
    with pytest.raises(dc._Refused):
        dc.check_adjustable_claims(e, {"empty": True})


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


# ── T165: the ADR after earnings is averaged over ONLY the sessions since the report ───────────────────────────────────
# (`api/services/formula_data_recipes.py::post_earnings_adr`, handed to the turn as `uct_language_notes.data_recipes`)

import json as _json  # noqa: E402
import math as _math  # noqa: E402
import pathlib as _pathlib  # noqa: E402
import random as _random  # noqa: E402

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


def test_the_fixture_is_the_recipe_with_its_read_stood_in():
    r = next(x for x in fdr.RECIPES if x["id"] == "post_earnings_adr")
    assert fdr.tickers_of(r) == ["EV-FRD-D0"]
    assert PEA_FIXTURE["standin_formula"] == r["formula"].replace(PEA_FIXTURE["read"], PEA_FIXTURE["standin"])
    assert "sma(high / low, 10)" not in r["formula"] and "accum(" in r["formula"] and "valuewhen(" in r["formula"]


def _pea_bars(seed=5, n=400):
    """Daily bars whose `v` is a days-since-report series: a report every 63 sessions, known on the session after it."""
    rnd, bars, c, frd = _random.Random(seed), [], 100.0, 40.0
    for i in range(n):
        o = c * (1 + rnd.uniform(-.01, .01))
        c = o * (1 + rnd.uniform(-.03, .03))
        h, l = max(o, c) * (1 + rnd.uniform(0, .02)), min(o, c) * (1 - rnd.uniform(0, .02))
        frd = 1.0 if i % 63 == 10 else frd + (1 if i % 5 else 3)
        bars.append({"t": f"d{i}", "o": o, "h": h, "l": l, "c": c, "v": frd})
    return bars


def _pea_reference(bars):
    """mean(high / low - 1) over the sessions from the report-known bar through this one (at most 10), over the classic
    ADR % 20 of the 20 sessions ending two before the report-known bar; blank elsewhere."""
    r = [b["h"] / b["l"] - 1 for b in bars]
    out, known = [], None
    for i, b in enumerate(bars):
        if i > 0 and b["v"] < bars[i - 1]["v"]:
            known = i
        if known is None or i - known + 1 > 10 or known < 21:
            out.append(float("nan"))
            continue
        post = 100 * sum(r[known:i + 1]) / (i - known + 1)
        normal = 100 * (sum(bars[k]["h"] / bars[k]["l"] for k in range(known - 21, known - 1)) / 20 - 1)
        out.append(post / normal)
    return out


def _blank(v):
    return v is None or (isinstance(v, float) and _math.isnan(v))


def test_the_post_earnings_adr_equals_its_independent_calculation():
    from api.services import ast_interpret, call_expansions
    bars = _pea_bars()
    got = ast_interpret.interpret(call_expansions.expand_calls(PEA_FIXTURE["tree"]), bars)
    want = _pea_reference(bars)
    valued = 0
    for i in range(300, len(bars)):
        assert _blank(got[i]) == _blank(want[i]), (i, got[i], want[i])
        if not _blank(want[i]):
            valued += 1
            assert _math.isclose(got[i], want[i], rel_tol=1e-9), (i, got[i], want[i])
    assert valued == 20                                     # two reports in the compared bars, ten sessions each
    # CONTROL: the sweep's rolling 10-bar ADR is NOT this on the 3rd session (it averages seven pre-report sessions)
    known = next(i for i in range(300, len(bars)) if bars[i]["v"] < bars[i - 1]["v"])
    rolling = 100 * (sum(b["h"] / b["l"] for b in bars[known - 7:known + 3]) / 10 - 1)
    since = 100 * sum(b["h"] / b["l"] - 1 for b in bars[known:known + 3]) / 3
    normal = 100 * (sum(b["h"] / b["l"] for b in bars[known - 21:known - 1]) / 20 - 1)
    assert _math.isclose(got[known + 2], since / normal, rel_tol=1e-9)
    assert not _math.isclose(got[known + 2], rolling / normal, rel_tol=1e-3)
