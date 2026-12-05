"""A NAME THE DATA CATALOGUE HOLDS IS DATA, NEVER AN UNKNOWN INDICATOR (2026-12-04, capability matrix Set A, local
subscription rig, item A0820).

"colour the background blue when Aluminum COT · Small Speculators is above its 10-bar average" was built correctly by
the model and then refused by the backstop: the chart door's unknown-name rule (`definition_concierge._named_phrases`,
strict names) read "Small Speculators" (Title Case) as an indicator nobody here knows, though it is the catalogue's own
name for a series UCT serves (`COT:AL:SMALL`).

Held here:
  * `data_catalogue.holds_name` is true for a phrase that is whole words of a read's own name, from the catalogue
    itself (no typed list), and false for a real unknown indicator name;
  * the chart door's planner never marks a catalogue-held name as not understood;
  * CONTROLS: a Title-Case name nobody knows ("Moon Phase Index") is still refused by name; withheld well-known names
    ("Schaff Trend Cycle", "Klinger Volume Oscillator") are not catalogue holds; a part of a word is never a hold.

No model calls.
"""
from __future__ import annotations

import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as conv_mod

HELD = ["Small Speculators", "Aluminum COT", "McClellan Oscillator", "Gold COT", "Commercials"]
#: (review of the first cut) a run of words from inside a read's sentence, and a publisher's number whose words sit in
#: UCT's own name ("the UCT Composite Rating"), are no holds: test_relation_words_are_not_a_name and
#: test_door_a_publishers_number_uct_has_no_name_for keep refusing them
NOT_HELD = ["Schaff Trend Cycle", "Klinger Volume Oscillator", "Spec", "Moon Phase Index", "Day Average",
            "Composite Rating"]


@pytest.mark.parametrize("phrase", HELD)
def test_THE_CATALOGUE_holds_its_own_names(phrase):
    assert cat.holds_name(phrase), phrase


@pytest.mark.parametrize("phrase", NOT_HELD)
def test_CONTROL_a_name_nobody_holds_is_not_held(phrase):
    assert not cat.holds_name(phrase), phrase


def test_THE_SOURCE_every_held_name_is_read_from_the_catalogue():
    names = cat._read_names()
    assert len(names) == len(cat.reads()) and any("small speculators" in n for n in names)


def _not_understood(request):
    u = conv_mod.dc.plan(request, conv_mod.dc.INDICATOR_KIND, lexicon=conv_mod.CHART_LEXICON, strict_names=True,
                         name_refusal=conv_mod.UNKNOWN_NAME_REASON)
    return [n.get("phrase") for n in u["not_understood"]]


def test_THE_CASE_the_planner_never_refuses_a_catalogue_name():
    got = _not_understood("colour the background blue when Aluminum COT · Small Speculators is above its "
                          "10-bar average")
    assert not any("Speculators" in (p or "") or "Aluminum" in (p or "") for p in got), got


#: the pilot's other refusals (matrix A1270 A1555 A2022 A2142 A2390 A2405 A2480 A2628): a Title-Case run of the
#: member's words that is PART of a catalogue name they wrote whole
PILOT = ["colour the background purple when Soybean Meal COT · Small Speculators is above its 10-bar average",
         "colour the background teal when Empire State manufacturing survey is above its 10-bar average",
         "colour the background blue when NYSE · Advance/Decline Percent is above its 30-bar average",
         "colour the background orange when NAAIM Exposure Index is above its 50-bar average",
         "colour the background teal when % of Stocks Above 10-Day MA is above its 30-bar average",
         "put UCT Breadth Health Score",
         "put US · Advance/Decline Ratio"]


@pytest.mark.parametrize("request_text", PILOT)
def test_THE_PILOT_a_part_of_a_catalogue_name_the_member_wrote_whole_is_data(request_text):
    assert _not_understood(request_text) == [], request_text


@pytest.mark.parametrize("request_text, phrase", [
    ("Plot When Price Crosses Below The 50 Day Average", "Day Average"),     # a sentence's words, never written whole
    ("show IBD's Composite Rating", "Composite Rating"),                    # IBD's number (UCT's is "UCT Composite Rating")
])
def test_CONTROL_part_of_a_name_the_member_did_not_write_whole_is_still_refused(request_text, phrase):
    assert phrase in _not_understood(request_text)


def test_CONTROL_the_planner_still_refuses_a_name_nobody_holds():
    # (a WITHHELD well-known name such as "Schaff Trend Cycle" is built with the name withheld, ruling 2026-11-18,
    # so the planner never refuses it either way; a name nobody knows at all is the control)
    got = _not_understood("add the Moon Phase Index with a 10-bar average")
    assert any("Moon Phase Index" in (p or "") for p in got), got


def test_THE_CASE_A2484_a_name_with_its_bracketed_label_written_whole_is_data():
    """(2026-12-04, capability matrix dev slice 1, A2484) "plot High-Volume Closes (52W Vol Hi)" was refused before any
    model call as an unknown indicator "Vol Hi": the label of UCT's own UCTHVC, which the catalogue cut at its bracket."""
    assert cat.holds_name("Vol Hi", "plot High-Volume Closes (52W Vol Hi)")
    assert _not_understood("plot High-Volume Closes (52W Vol Hi)") == []


def test_CONTROL_a_bracketed_label_not_written_whole_is_not_held():
    assert not cat.holds_name("Vol Hi", "plot the Vol Hi indicator")
    assert "Vol Hi" in " ".join(p or "" for p in _not_understood("plot the 52W Vol Hi Oscillator"))
    # a sentence in brackets is never a label ("(UCT's own breadth calculation, ...)")
    assert all("'" not in label.rsplit(" (", 1)[-1] and "," not in label.rsplit(" (", 1)[-1] for label in cat._bracket_labels())


def test_THE_CASE_A1351_a_name_the_catalogue_also_calls_a_read_is_data():
    """(2026-12-04, capability matrix dev slice 2, A1351) "colour the background teal when Primary Credit Rate is above
    its 30-bar average" was refused before any model call as an unknown indicator: ECON:USDISCRATE is "Primary Credit
    (Discount) Rate", "also called discount rate, primary credit rate, discount window"."""
    assert "primary credit rate" in cat._alternate_names()
    assert _not_understood("colour the background teal when Primary Credit Rate is above its 30-bar average") == []


def test_CONTROL_an_alternate_name_holds_only_whole():
    assert not cat.holds_name("Credit Rate", "show the Credit Rate Spread Oscillator")


def test_THE_CASE_A1449_a_name_past_its_first_comma_written_whole_is_data():
    """(A1449) "All Private" in "Average Weekly Hours, All Private" was an unknown name, and the condition became a clarify."""
    ask = "colour the background green when Average Weekly Hours, All Private is above its 50-bar average"
    assert cat.holds_name("All Private", ask)
    assert _not_understood(ask) == []


def test_CONTROL_a_name_past_a_comma_holds_only_with_the_whole_prefix():
    assert not cat.holds_name("All Private", "plot the All Private Index")
    assert not cat.holds_name("All Private", "colour it when Weekly Hours, All Private rises")
