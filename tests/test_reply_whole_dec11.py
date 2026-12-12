"""(2026-12-11, gallery best-of-5, anchored-vwap-earnings: a correct build graded down on its reply) Whole sentences, and
notes only for behaviour the build has.

1. "Since that is when the figure becomes known." stood alone: an orphaned clause joins the reply's sentence before it
   (`reply_voice_shape.whole_sentences`), or goes when there is none. The corpus check: 1 orphan in every recorded
   reply (this one), 0 left after the door's last step.
2. "anything this draws for the next scheduled report stands on the chart's newest bar" was said over a program that
   only tested the next-report read for being there: the note needs the read's VALUE used
   (`script_js_conversation.next_schedule_value_used`).
3. A disclosure quoting the member's words never splits into fragments: the quote is one sentence.
"""
from __future__ import annotations

from api.services import code_paste
from api.services import reply_voice_disclose as rd
from api.services import reply_voice_shape as sh
from api.services import script_js_conversation as sjs

ORPHAN = ("A small callout above the anchor bar names which anchor was used. Since that is when the figure becomes known. "
          "Want bands?")


def test_THE_FINDING_an_orphaned_clause_joins_the_sentence_before_it():
    assert sh.whole_sentences(ORPHAN) == ("A small callout above the anchor bar names which anchor was used, since that "
                                          "is when the figure becomes known. Want bands?")


def test_CONTROL_whole_sentences_and_uct_s_lines_stand():
    for said in ("Since the 20 EMA is rising, the line is green.", "Because volume confirms, a dot marks it.",
                 "Checked on 260 AAPL daily bars: 1 line plots.", "Green arrows mark entries. Red arrows mark exits.", "Which one do you mean?"):
        assert sh.whole_sentences(said) == said


def test_CONTROL_an_orphan_with_nothing_of_the_reply_s_own_before_it_goes():
    assert sh.whole_sentences("Since that is when the figure becomes known.") == ""


def _program(use_value: bool) -> str:
    body = ("if (nx !== null) bar.label('nx', bar.index, bar.high, 'next ' + nx)" if use_value
            else "if (nx !== null) s.hasE = true\n    bar.label('a', bar.index, bar.high, 'anchor')")
    return ("indicator({ name: 'A', pane: 'price', inputs: {}, data: ['EV-FND-D0'], symbols: [], timeframes: [],\n"
            "  outputs: { a: { type: 'line', label: 'A' } },\n  compute(bar) {\n    const s = bar.state\n"
            "    const nx = bar.data('EV-FND-D0')\n    " + body + "\n    return { a: bar.close }\n  },\n})")


def test_THE_FINDING_a_read_only_tested_for_being_there_gets_no_next_report_note():
    assert sjs.future_schedule_reads(_program(False)) == ["EV-FND-D0"]
    assert sjs.with_placement_note("Built it.", _program(False)) == "Built it."


def test_CONTROL_a_read_whose_value_is_drawn_keeps_the_note():
    assert sjs.FUTURE_DATE_NOTE in sjs.with_placement_note("Built it.", _program(True))


def test_THE_FINDING_a_quoted_request_is_one_sentence():
    ask = "this repaints i think. make it show LAST week's high:\n//@version=5\nindicator(\"x\")\nplot(close)\n"
    item = rd.pasted_unchanged(code_paste.PINE_PASTE_REPLY, ask)
    assert item and ". " not in item.split("): ")[0]
