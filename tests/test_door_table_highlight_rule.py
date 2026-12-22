"""⭐⭐ (2026-12-21, set N capability-N116) HIGHLIGHTING WHAT A TABLE SHOWS MARKS THE TABLE.

A fundamentals table, then "highlight it when growth has accelerated three quarters in a row": the follow-up shaded the
chart's background and left the table unmarked (34 graded samples). The rule that says which one changes is gated: it
reaches a conversation that names both a table and a highlight (in its words or in the program it edits), and no other.
"""
import pytest

from api.services import door_build_rules as rules
from api.services import script_js_conversation as js

TABLE_BUILD = ("indicator({ name: 'Quarterly growth', pane: 'price', outputs: { v: { type: 'value' } }, compute(bar) { "
               "if (bar.isLast) bar.table('q', null, [['EPS', '2.10'], ['Sales', '94.9B']]); return { v: bar.close } } })")


def _text(named):
    return "".join(b["text"] for b in js.system_blocks(named))


@pytest.mark.parametrize("named", [
    "Table of the last 8 quarters of EPS and sales with growth, and highlight the quarters where growth sped up",
    # the follow-up alone names no table: the conversation's earlier turn does
    js.named_text("highlight it when growth has accelerated three quarters in a row",
                  turns=[{"role": "member", "text": "Table of the last 8 quarters of EPS and sales"}]),
    # ... or the program being edited does
    js.named_text("highlight it when growth has accelerated three quarters in a row",
                  prior={"name": "Quarterly growth", "source": TABLE_BUILD}),
    "a small dashboard of trend and momentum, highlighted when both agree",
])
def test_THE_CASE_a_highlight_asked_of_a_table_reads_the_rule(monkeypatch, named):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    assert rules.TABLE_HIGHLIGHT_RULE in _text(named)


@pytest.mark.parametrize("named", [
    "plot a 20 ema",
    "highlight bars where volume is twice its average",                       # a highlight, no table
    "Table of the last 8 quarters of EPS and sales with year over year growth",   # a table, no highlight
    js.named_text("make the average thicker", prior={"name": "Quarterly growth", "source": TABLE_BUILD}),
    "a portable stop that trails under the lows",                             # "table" inside another word
])
def test_CONTROL_one_without_the_other_does_not(monkeypatch, named):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    assert rules.TABLE_HIGHLIGHT_RULE not in _text(named)


def test_the_rule_is_gated_never_in_the_text_every_ask_reads():
    assert rules.TABLE_HIGHLIGHT_RULE not in rules.js_core_text()
    assert rules.TABLE_HIGHLIGHT_RULE in rules.js_gated_text(None)             # nothing named opens every gate
    assert rules.TABLE_HIGHLIGHT_RULE in rules.text("js")                      # DOOR_RULE_GATE=off reads it too
    assert rules.TABLE_HIGHLIGHT_RULE not in rules.text("script")              # the JavaScript lane's own cell props


def test_the_rule_says_which_one_changes_and_how():
    r = rules.TABLE_HIGHLIGHT_RULE
    assert "`bg`" in r and "Never shade the chart's background" in r and "offer in the reply" in r
