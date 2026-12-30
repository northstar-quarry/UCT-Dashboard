"""(2026-12-22, a read of the saved builds behind the pictures set) A REPAIRED ANSWER'S PICTURE READS ARE CARRIED PART
BY PART.

A repaired answer gave `picture_reads` again without its candle count. The reads were taken whole, the count was gone,
and no marker count could be compared, so a build that marks four times where the picture shows once went unsaid.
`picture_reads.merged` keeps each part the later answer says and fills in every part it left out from the turn's first.
`picture_facts` is still taken as the repaired answer gives it. Every shape below is this file's own.
"""
from __future__ import annotations

from api.services import door_picture_facts as facts
from api.services import picture_reads as pr
from tests.test_door_picture_facts import answer, diffs, kinds, verdict

FIRST = {"symbol": "AAPL", "last_close": 338.65, "bars": 160, "markers": [{"output": "spike", "count": 1}]}
#: a build that marks four times where the picture shows one (and once more on an older bar)
FOUR = [35, 96, 117, 118, 150]


def test_THE_FIX_a_repaired_answer_that_drops_the_candle_count_keeps_the_first_ones():
    again = {"disposition": "script", pr.KEY: {"symbol": "AAPL", "last_close": 338.65,
                                               "markers": [{"output": "spike", "count": 1}]}}
    assert diffs(again, verdict(recent=FOUR)) == []                     # what happened: no count of candles, no compare
    got = pr.carried(again, FIRST)
    assert got["bars"] == 160 and again[pr.KEY] is got
    assert kinds(diffs(again, verdict(recent=FOUR))) == [("count", "spike")]


def test_CONTROL_what_the_later_answer_says_wins_part_by_part():
    later = {pr.KEY: {"bars": 180, "markers": [{"output": "spike", "count": 2}], "last_close": None}}
    got = pr.carried(later, FIRST)
    assert got == {"symbol": "AAPL", "last_close": 338.65, "bars": 180, "markers": [{"output": "spike", "count": 2}]}
    assert FIRST["bars"] == 160 and FIRST["markers"][0]["count"] == 1   # the first answer's reads are not written on
    own = {pr.KEY: {"symbol": "MSFT", "bars": 90}}
    assert pr.carried(own, None) == {"symbol": "MSFT", "bars": 90}      # no earlier: its own
    bare = {"disposition": "script"}
    assert pr.carried(bare, FIRST) == FIRST and bare[pr.KEY] == FIRST   # the field left out whole: as before
    assert pr.carried({"disposition": "script"}, None) is None and pr.carried("no answer", FIRST) == FIRST


def test_CONTROL_the_facts_a_repaired_answer_gives_stand_as_they_are_and_its_reads_keep_the_count():
    """A fact left out of a repaired answer may be one the writer no longer holds beyond doubt: only the reads, which
    the picture PRINTS, are filled in from the first answer."""
    held = facts.carried(answer({"boxes": 4, "candles_coloured": False}, markers={"spike": 1}, bars=160), None)
    again = {"disposition": "script", facts.KEY: {"candles_coloured": True}, pr.KEY: {"symbol": "AAPL"}}
    now = facts.carried(again, held)
    assert again[facts.KEY] == {"candles_coloured": True} and now[facts.KEY] == again[facts.KEY]
    assert again[pr.KEY]["bars"] == 160 and facts.facts_of(again)["bars"] == 160
