"""(2026-12-26, challenge-X044) A part the reply already says is left out is not said again by "Not included:"
(`not_built_said`), and an ask over more symbols than a script reads is built on the chart's own symbol with the
named-symbols table as its one closing offer (contract rule 2).

Every reply and item here is this file's own."""
from __future__ import annotations

import pytest

from api.services import not_built_said as nbs
from api.services import script_conversation as sc
from api.services import script_js_conversation as js

SCAN = "screening every US stock and listing the ones that pass"
OFFER = "Want the same rule over a list of up to 12 names you pick?"


@pytest.fixture(autouse=True)
def _on(monkeypatch):
    monkeypatch.delenv(nbs.ENV, raising=False)


@pytest.mark.parametrize("reply", [
    "Arrows mark each breakout on this symbol. It does not screen US stocks or list them.",
    "Arrows mark each breakout on this symbol; screening every stock and listing those that pass is not something it does.",
    "Arrows mark each breakout. An indicator can't screen the US market or list stocks, so it reads this symbol only.",
])
def test_an_item_the_reply_already_denies_is_left_off_the_line(reply):
    out = sc.with_not_built(f"{reply} {OFFER}", {"not_built": [SCAN]}, "screen every US stock for breakouts")
    assert "Not included" not in out and out.endswith(OFFER)


def test_only_the_said_item_goes_and_the_other_stays():
    reply = f"Arrows mark each breakout. It does not screen US stocks or list them. {OFFER}"
    out = sc.with_not_built(reply, {"not_built": [SCAN, "a sound when a breakout prints"]},
                            "screen every US stock for breakouts and play a sound")
    assert "Not included: a sound when a breakout prints." in out and "listing the ones" not in out


@pytest.mark.parametrize("reply", [
    "Arrows mark each breakout on this symbol.",                                       # never said
    "Arrows mark each breakout and the stocks that pass are listed in a table.",      # said, but not denied
    "It does not screen anything yet.",                                                # denied, too few of its words
    "Screening and listing: the table shows this symbol only.",                       # its words, in no denying clause
])
def test_CONTROL_an_item_the_reply_does_not_deny_is_still_said(reply):
    out = sc.with_not_built(reply, {"not_built": [SCAN]}, "screen every US stock for breakouts")
    assert f"Not included: {SCAN}." in out


def test_CONTROL_a_door_line_or_the_closing_question_never_counts_as_said():
    reply = f"Arrows mark each breakout. Want me to say it does not screen US stocks or list them?"
    out = sc.with_not_built(reply, {"not_built": [SCAN]}, "screen every US stock for breakouts")
    assert f"Not included: {SCAN}." in out


def test_the_why_after_a_colon_is_not_what_was_left_out():
    assert nbs.already_said("a list of stocks that pass: an indicator reads at most 12 symbols",
                            "It does not list the stocks that pass.")
    assert not nbs.already_said("pass", "It does not pass.")                         # one word: never judged


def test_the_share_is_the_threshold():
    item = "volume bars and their average line"                                       # volume, bar, average, line
    assert nbs.already_said(item, "The volume bars and their average line are not drawn.")
    assert not nbs.already_said(item, "The volume bars are not drawn.")              # 2 of 4 words: under 0.7


def test_the_kill_switch(monkeypatch):
    monkeypatch.setenv(nbs.ENV, "off")
    reply = "Arrows mark each breakout. It does not screen US stocks or list them."
    assert f"Not included: {SCAN}." in sc.with_not_built(reply, {"not_built": [SCAN]}, "screen every US stock")


@pytest.mark.parametrize("item, said", [(None, "x"), ("a b c", None), (7, 7)])
def test_CONTROL_nothing_to_read_is_never_said(item, said):
    assert nbs.already_said(item, said) is False


def test_the_writer_reads_the_market_scan_rule_inside_rule_2():
    text = js.contract()
    rule = text[text.index("2. Never invent data."):text.index("3. No look-ahead")]
    assert "is built on the chart's own symbol, and the reply's one closing offer is the same rule over up to" in rule
    assert "symbols the member names, in a table" in rule and "{{" not in rule
    assert "A symbol the member names is a `symbol` setting, never a ticker in `compute`." in rule
