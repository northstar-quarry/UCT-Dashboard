"""THE HELD-DATA CORRECTOR NEVER DELETES A TRUE SENTENCE (targeted re-sweep on prod, 2026-12-01, SHA e837932befbb).

`data_catalogue.corrected` (#3567) took out sentences saying "UCT has no <series it holds>". The re-sweep found it
deleting TRUE sentences and garbling others:
  * S280 ("what Jim Simons is buying"): "UCT does not hold Renaissance Technologies' 13F holdings or any single
    manager's positions" and "UCT has no per-manager 13F holdings" were removed (a named holder and one manager were not
    known kinds of true absence), so an aggregate institutional pane shipped with no line saying per-fund data is absent;
  * S189: "..., so short interest as a percent of float is not available" matched short interest (the absent thing is
    FLOAT), and cutting that subordinate clause left "..., so.";
  * S279: UCT's "UCT does hold ..." line was added beside an answer that already reads that series.

Held here (sentences written in the shapes found; no prod reply stored): the absence binds to the noun it names; a
named holder, one manager, per-holder and per-account are true absences; a "This does not:" line keeps every true item;
a sentence that cutting would garble is kept as written; and the twelve 2026-12-01 targets are still corrected.
"""
from __future__ import annotations

import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as dconv
from tests.test_door_data_catalogue_dec1 import FALSE, _uctpc_live  # noqa: F401 -- (lane D1) UCTPC held while updated

S280_TRUE = [
    "UCT does not hold Renaissance Technologies' 13F holdings or any single manager's positions.",
    "UCT has no per-manager 13F holdings.",
    "This does not: what Jim Simons is buying: UCT has no per-manager 13F holdings.",
    "This does not: what any single manager is buying; UCT has no 13F holdings per holder.",
    "UCT has no 13F holdings for any individual fund or manager.",
    "There are no named managers' 13F positions here, only the aggregate.",
    "UCT holds no per-account institutional holdings.",
    "UCT does not have Berkshire's 13F filings as a separate series.",
    "UCT holds no single-manager 13F data.",
    "UCT has no fund-by-fund breakdown, only the aggregate 13F holdings.",
    # (2026-12-03) the "only" turn ALONE releases this one ("fund-by-fund" above is also a true-before phrase, so HD9
    # survived on it): the mutant has to meet a sentence nothing else exempts
    "UCT has no separate series, only the aggregate 13F holdings.",
]
S189_TRUE = [
    "UCT does not hold float (the shares actually available to trade), so short interest as a percent of float is "
    "not available.",
    "Short interest as a percent of float is not available here.",
    "Open interest by strike is not served here.",
]


@pytest.mark.parametrize("sentence", S280_TRUE + S189_TRUE)
def test_THE_FINDING_a_true_absence_beside_a_held_name_is_no_claim_and_is_never_touched(sentence):
    assert cat.false_claims(sentence) == [], sentence
    assert cat.corrected(sentence) == (sentence, []), sentence


def test_THE_FINDING_S280_the_reply_keeps_its_per_fund_lines_and_gets_no_held_line():
    reply = ("The pane plots institutional shares held as a percent of shares outstanding. UCT does not hold "
             "Renaissance Technologies' 13F holdings or any single manager's positions. This does not: what Jim Simons "
             "is buying: UCT has no per-manager 13F holdings.")
    assert cat.corrected(reply) == (reply, [])


def test_THE_FINDING_S189_the_reply_is_not_garbled():
    reply = ("I built a line of FINRA short interest as a percent of shares OUTSTANDING - UCT does not hold float (the "
             "shares actually available to trade), so short interest as a percent of float is not available. It is "
             "blank where either is unknown.")
    fixed, claims = cat.corrected(reply)
    assert claims == [] and fixed == reply and ", so." not in fixed


def test_a_false_clause_hanging_off_a_so_is_kept_as_written_and_the_line_added_never_cut():
    s = "I plotted the close, so there is no open interest UCT can read here."
    fixed, claims = cat.corrected(s)
    assert [c["ticker"] for c in claims] == ["EV-FOC-D0"] and claims[0]["cut"] is False
    assert fixed.startswith(s) and "UCT does hold" in fixed and "(EV-FOC-D0)" in fixed


def test_a_this_does_not_line_keeps_every_true_item_and_loses_only_the_false_one():
    s = "This does not: per-fund positions or names; no 13F data is held here; real-time positioning."
    fixed, claims = cat.corrected(s)
    assert [c["ticker"] for c in claims] == ["EV-FHS-D0"]
    assert fixed.startswith("This does not: per-fund positions or names; real-time positioning.")
    assert "no 13F data" not in fixed and "(EV-FHS-D0)" in fixed


def test_THE_FINDING_S279_no_held_line_beside_an_answer_that_already_reads_the_series():
    reply = "This plots filed holdings. There is no 13F data for today in real time. UCT has no 13F data here."
    script = {"data": ["EV-FHS-D0", "EV-FHO-D0"], "source": "indicator({ data: ['EV-FHS-D0'] })"}
    got = dconv.with_held_data_said({"ok": True, "turn": "js", "reply": reply, "script": script,
                                     "envelope": {"reply": reply, "ops": []}})
    assert "UCT does hold" not in got["reply"]
    # CONTROL: the same reply from an answer that does not read it gets UCT's line
    bare = dconv.with_held_data_said({"ok": True, "turn": "js", "reply": reply, "envelope": {"reply": reply, "ops": []}})
    assert "UCT does hold" in bare["reply"] and "(EV-FHS-D0)" in bare["reply"]
    # and a text that already says it gets no second line
    once, _ = cat.corrected(bare["reply"])
    assert once.count("UCT does hold") == 1


@pytest.mark.parametrize("sentence, ticker", FALSE)
def test_CONTROL_every_2026_12_01_target_is_still_corrected(sentence, ticker):
    fixed, claims = cat.corrected(sentence)
    assert [c["ticker"] for c in claims] == [ticker], sentence
    assert f"({ticker})" in fixed and "UCT does hold" in fixed
    assert sentence not in fixed, sentence                                # the false sentence did not survive whole
