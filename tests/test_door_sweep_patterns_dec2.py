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
