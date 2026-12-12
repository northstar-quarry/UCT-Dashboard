"""TRADE MARKS ARE PLOTTED AND STATS ARE A TABLE (2026-12-12, canary A0 strategy-003, lane L).

Asked for "the trades and a small table with number of trades, win rate and average % per trade", the script lane drew
the trades as empty labels with the stats in their tooltips, or put the stats in one floating label. Held: both script
lanes are told to plot the marks and put the stats in a table, the formula lane is not (it draws no labels), and a label
whose text changes from mark to mark stays allowed (`LABEL_RULE`, `NUMBER_ON_BARS_RULE`).
"""
from __future__ import annotations

from api.services import door_build_rules as rules
from api.services import pine_authoring
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs


def test_THE_RULE_reaches_both_script_lanes_and_not_the_formula():
    assert rules.text("script").count(rules.MARKS_AND_STATS_RULE) == 1
    assert rules.text("js").count(rules.MARKS_AND_STATS_RULE) == 1
    assert rules.MARKS_AND_STATS_RULE not in rules.text("formula")
    assert rules.MARKS_AND_STATS_RULE in str(sc.system_blocks()) and rules.MARKS_AND_STATS_RULE in str(sjs.system_blocks())


def test_THE_RULE_says_the_mark_the_table_and_the_label_that_stays():
    said = rules.MARKS_AND_STATS_RULE
    for part in ("plotshape", "marker output", "go in a table", "text that differs from mark to mark",
                 "the member asks for a label"):
        assert part in said, part
    assert "never label.new" not in said and "label.new" in pine_authoring.NUMBER_ON_BARS_RULE


def test_the_scope_is_not_restated_here():
    """Which marks a rule covers on an edit has one owner, the edit scope; a second copy here would drift from it."""
    assert not any(w in rules.MARKS_AND_STATS_RULE.lower() for w in ("new build", "pasted", "on an edit"))
