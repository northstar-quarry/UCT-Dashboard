"""(2026-12-26) What the JavaScript writer reads about levels that move, stop buffers, share counts and table layout.

  * Contract rule 28: a level that MOVES during one trade (a trailing stop) is drawn as its path, never one line at its
    latest value back to the entry bar; a single current level is still one line.
  * `STOP_RESTART_RULE` (gated on stop / trail words): a stop "under" a low sits a buffer beyond it, said in `reply`.
  * `NUMBER_FORMAT_RULE` (every lane): a share count to buy or hold is exact, a value that could not be read is n/a, a
    table's header names the columns of every row under it. Its K / M / B clause keeps the exact text open PR #6512's
    money rule is cut from, so the two merge with no change.
  * Contract rules 1 and 28: a preload that leaves part out is said; a level setting that flips with the side names both.
"""
from __future__ import annotations

import pytest

from api.services import door_build_rules as rules
from api.services import script_js_conversation as js


@pytest.fixture(autouse=True)
def _gate_on(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")


def _said(ask):
    return " ".join(b["text"] for b in js.system_blocks(ask))


MOVING = "drawn as its path: a new `bar.line` from the bar it moved until its next move"
BUFFER = "A stop UNDER a low (OVER a high, short) sits a buffer beyond it"


def test_the_writer_reads_that_a_moving_level_is_its_path_and_a_current_level_stays_one_line():
    text = js.contract()
    assert MOVING in text and "never one line at its latest value back to the entry bar" in text
    assert "A CURRENT LEVEL IS ONE LINE AT ITS CURRENT VALUE" in text           # control: the single level rule stands
    at = text.index("28. A CURRENT LEVEL")
    assert at < text.index(MOVING) < text.index("29. ONLY WHAT WAS ASKED")      # inside rule 28


def test_a_trailing_stop_ask_reads_the_buffer_and_an_ask_with_no_stop_does_not():
    assert BUFFER in _said("buy the breakout and trail the stop under each new swing low")
    assert "`reply` says the buffer" in rules.STOP_RESTART_RULE and "0.1% of price" in rules.STOP_RESTART_RULE
    assert BUFFER not in _said("plot a 20 ema")                                  # control: gated as before
    assert "RE-SEEDED ON IT" in rules.STOP_RESTART_RULE                          # the rule's pinned words stand


@pytest.mark.parametrize("lane", ["js", "script"])
def test_every_lane_reads_shares_exact_n_a_and_one_value_per_cell(lane):
    text = rules.text(lane)
    assert rules.NUMBER_FORMAT_RULE in text
    for words in ("A number of shares to buy or hold is exact with commas", "is n/a, never No or 0",
                  "A table's header names the columns of every row under it", "one value per cell"):
        assert words in rules.NUMBER_FORMAT_RULE, words


def test_the_k_m_b_clause_open_pr_6512_cuts_its_money_rule_from_is_unchanged():
    assert "volume, shares and dollars with K / M / B (1.2M, 3.4B), " in rules.NUMBER_FORMAT_RULE


def test_a_preload_and_a_side_choice_are_said_in_the_contract():
    text = js.contract()
    assert "A list you preload is the whole set the member named" in text
    assert "A level setting whose choice flips with a long or short side is labelled with both" in text
