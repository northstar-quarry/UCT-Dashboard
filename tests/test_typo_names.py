"""⭐⭐ LANE L1 (2026-12-02 final sweep, T019 "demarkr 14"): A MISSPELT LIBRARY NAME IS READ AS THE NAME, AND SAID.

`named_indicators.typo_reading`: a run of one to four words, five or more letters, with a word the product does not
know, is read as the library spelling it is one edit from (two from eight letters), only when that entry is the ONLY one
that near (the next other entry at least two edits further), and never where the corrected words with a neighbour make
another term ("average true rang" is the ATR). The door says what it read (`misspelt_notes`). No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_concierge as dc
from api.services import definition_conversation as conv
from api.services import named_indicators as ni

DAILY = {"sym": "AAPL", "tf": "D"}
VOCAB = dc._lexicon_vocabulary(conv.CHART_LEXICON)


def read(text):
    return ni.typo_reading(text, VOCAB, conv._lexicon_term_of)


def test_the_distance_counts_a_swap_as_one_edit_and_stops_at_its_cap():
    assert ni.edit_distance("ulcer", "ulcer") == 0 and ni.edit_distance("indx", "index") == 1
    assert ni.edit_distance("oscilaltor", "oscillator") == 1 and ni.edit_distance("oscilatr", "oscillator") == 2
    assert ni.edit_distance("ab", "ba") == 1
    assert ni.edit_distance("klinger", "macd", cap=3) == 3


@pytest.mark.parametrize("wrote, entry", [
    ("add the mcginly dynamic 14", "mcginley_dynamic"),
    ("choppines index 14, red above 60", "choppiness_index"),
    ("force indx 13", "force_index"),
    ("add the stochastic oscilator", "stochastic_oscillator"),
    ("add the stochastic oscilatr", "stochastic_oscillator"),          # two edits: a long name may be two away
    ("kaufman adaptve moving average", "kaufman_adaptive_moving_average"),
])
def test_a_misspelt_name_is_read_as_the_name_and_the_rest_is_kept(wrote, entry):
    text, found = read(wrote)
    assert [f["id"] for f in found] == [entry]
    assert any(ch.isdigit() for ch in wrote) is any(ch.isdigit() for ch in text)        # numbers kept as written
    assert text.split()[-1] == wrote.split()[-1] or found[0]["wrote"].endswith(wrote.split()[-1])


@pytest.mark.parametrize("wrote", [
    "add the close and volume",      # every word known
    "plot rsi 14", "add vortex",     # a known spelling, or too short to read past
    "average true rang",             # every word known by its stem: nothing to correct
    "average true rnage",            # with "average" it is the ATR: not read as the True Range
    "show me the trend",
])
def test_CONTROL_anything_less_certain_is_left_exactly_as_written(wrote):
    assert read(wrote) == (wrote, [])


def test_CONTROL_two_entries_equally_near_is_no_reading(monkeypatch):
    monkeypatch.setattr(ni, "phrases", lambda: (("alpha index", "a"), ("alpho index", "b"), ("omega index", "c")))
    assert ni.typo_reading("alphx index", frozenset()) == ("alphx index", [])         # a coin toss is never taken
    assert ni.typo_reading("omega indez", frozenset())[1][0]["id"] == "c"                # one clearly nearest


def test_the_door_reads_the_name_and_says_what_it_read():
    r = conv.understand_turn("add the McGinly Dynamic 21", DAILY)
    assert r["refusal"] is None and [e["id"] for e in r["named"]] == ["mcginley_dynamic"]
    assert r["notes"]["misspelt_names"] == [{"wrote": "McGinly Dynamic", "read_as": "McGinley Dynamic"}]
    change = {"disposition": "change", "ops": [{"op": "create"}]}
    (said,) = conv.misspelt_notes(change, r["misspelt"])
    assert said["text"] == "“McGinly Dynamic” is read as McGinley Dynamic. Say if you meant something else."
    assert conv.misspelt_notes({"disposition": "answer"}, r["misspelt"]) == []


def test_an_inflected_english_word_is_never_a_name_two_edits_away():
    """(2026-12-11, 1,200-idea eval style_heavy-015) "darker" is a word, not the DeMarker indicator (two edits)."""
    text, found = read("Plot ADX as a column chart whose colour gets darker the higher ADX is")
    assert found == [] and "darker" in text
    assert read("add the stochastic oscilatr")[1][0]["id"] == "stochastic_oscillator"     # CONTROL: two slips, no inflection
