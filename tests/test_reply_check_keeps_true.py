"""(2026-12-22) THE REPLY CHECK KEEPS WHAT IS TRUE: the checked reply is never less true than the writer's draft.

Measured on the rig: the check's own text said the legend shows only the indicator's name (false for a `value` output
declared `legend: true`), and told the checker to remove what it could not tell (so "the rest are assumed defaults" and a
weekly-chart caveat went); `reply_voice_disclose.picture_numbers` dropped every sentence holding a cap word before it
read the reply, so a reply that said its numbers were assumed was told they were "read from your picture, or assumed".

The checker is a model call: its TEXT is pinned here, with the one loss the door can prove without a model (a true legend
sentence taken out) and the deterministic picture line. Fixtures are written for this file.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import reply_voice_disclose as rd
from api.services import script_reply as sr
from tests.test_door_empty_reply import _Client, caps_open  # noqa: F401 -- helper and autouse fixture by name

# -- a program whose win rate is read in the legend, and one whose rate is only computed ---------------------------------
READ = ("indicator({ name: 'Gap follow-through', pane: 'price', outputs: { gap: { type: 'marker', position: 'below', "
        "text: 'size' }, size: { type: 'value' }, rate: { type: 'value', legend: true, label: 'Win rate', "
        "format: 'percent' } }, compute(bar) { return { gap: false, size: null, rate: null } } })")
UNREAD = READ.replace("rate: { type: 'value', legend: true, label: 'Win rate', format: 'percent' }",
                      "rate: { type: 'value', label: 'Win rate', format: 'percent' }")
LEGEND_SAID = "A triangle sits under each gap day that held its open. The legend shows the win rate of those days."
LEGEND_CUT = "A triangle sits under each gap day that held its open. The win rate is worked out but not drawn yet."
LEGEND_KEPT = "A triangle sits under each gap day that held its open. The legend reads the win rate as a percent."


@pytest.fixture
def client(monkeypatch):
    c = _Client("<reply>" + LEGEND_CUT + "</reply>")
    monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: c, raising=True)
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    monkeypatch.delenv(sr.REPLY_CHECK_ENV, raising=False)
    monkeypatch.delenv(rd.KEEPS_TRUE_ENV, raising=False)
    return c


def _check(draft, code, trace=None):
    return sr.checked_reply("mark gap days that hold", code, draft, "js", last_call_s=10.0, user_id="u1",
                            market_date="2026-12-22", cap_usd=100.0, calls=[], trace=trace)["reply"]


# -- (a) the legend ------------------------------------------------------------------------------------------------------
def test_THE_FINDING_a_true_legend_sentence_the_check_took_out_leaves_the_draft_as_written(client):
    trace = {}
    assert _check(LEGEND_SAID, READ, trace) == "" and trace == {"reply_check": "legend_kept"}   # "" = the draft is said
    assert sr.dropped_legend_reading(LEGEND_SAID, LEGEND_CUT, READ)


def test_CONTROL_a_false_legend_claim_is_still_corrected(client):
    """The rate is not declared `legend: true`: the legend does not read it, and the check's correction stands."""
    trace = {}
    assert _check(LEGEND_SAID, UNREAD, trace) == LEGEND_CUT and trace == {"reply_check": "said"}
    assert not sr.dropped_legend_reading(LEGEND_SAID, LEGEND_CUT, UNREAD)


def test_CONTROL_a_checked_reply_that_still_names_the_legend_stands(client):
    client.text = "<reply>" + LEGEND_KEPT + "</reply>"
    assert _check(LEGEND_SAID, READ) == LEGEND_KEPT


@pytest.mark.parametrize("draft", [
    "A triangle sits under each gap day that held its open. Nothing is shown in the legend.",
    "A triangle sits under each gap day that held its open. The win rate is not in the legend.",
    "A triangle sits under each gap day that held its open. Want the win rate in the legend too?",
    "A triangle sits under each gap day that held its open, with the gap size printed on it.",
])
def test_CONTROL_a_denial_a_question_or_no_legend_word_is_no_claim_to_keep(client, draft):
    assert _check(draft, READ) == LEGEND_CUT


def test_the_legend_reading_is_found_in_either_field_order_and_never_across_outputs():
    swapped = READ.replace("type: 'value', legend: true, label: 'Win rate'", "legend: true, type: 'value', label: 'Win rate'")
    assert sr.dropped_legend_reading(LEGEND_SAID, LEGEND_CUT, swapped)
    line = UNREAD.replace("size: { type: 'value' }", "size: { type: 'value' }, avg: { type: 'line', legend: true }")
    assert not sr.dropped_legend_reading(LEGEND_SAID, LEGEND_CUT, line)       # `legend: true` on a line, not a value
    assert not sr.dropped_legend_reading(None, None, None)


def test_the_kill_switch_restores_the_check_s_own_answer(client, monkeypatch):
    monkeypatch.setenv(rd.KEEPS_TRUE_ENV, "off")
    assert _check(LEGEND_SAID, READ) == LEGEND_CUT


# -- (a), (b) the checker's own text -------------------------------------------------------------------------------------
def test_THE_TEXT_says_what_the_legend_and_a_marker_s_text_really_show():
    text = sr.CHECK_SYSTEM
    assert "each `value` output declared with `legend: true`, under its label" in text
    assert "a marker's `text: '<key>'` prints that output's number on the marker" in text
    assert "The chart's legend shows the indicator's name. Do not say" not in text          # the false sentence
    # CONTROL: the rule it guarded stands for every other value
    assert "Do not say any other value or count is shown in the legend or on the chart unless" in text


def test_THE_TEXT_changes_a_sentence_only_when_the_code_contradicts_it():
    text = sr.CHECK_SYSTEM
    assert "if you cannot tell, remove it" not in text
    assert ("A statement the code can neither confirm nor contradict (what a picture shows, what was assumed, how a "
            "timeframe is read) stays as written.") in text
    # CONTROL: a contradicted statement is still corrected, and what is said drawn must be in the code
    assert "Correct a statement the code contradicts to what the code does." in text
    assert "must be in the code exactly as described" in text and "take out or correct what is not true" in text


# -- (c) the picture line ------------------------------------------------------------------------------------------------
PROGRAM = ("indicator({ name: 'Pullback entries', pane: 'price', inputs: { fast: { type: 'int', default: 8, label: 'Fast "
           "average' }, slow: { type: 'int', default: 150, label: 'Slow average' }, keep: { type: 'int', default: 40, "
           "label: 'Labels kept' } }, outputs: { buy: { type: 'marker' } }, compute(bar) { return { buy: false } } })")
ASK = "Recreate this"
LINE_8_150 = ("the numbers 8, 150 are read from your picture, or assumed where it does not show them: check against it "
              "(each can be changed in the settings)")


def _item(reply):
    return rd.picture_numbers(reply, ASK, "js", PROGRAM)


@pytest.mark.parametrize("reply", [
    "A buy label marks each pullback to the 8-bar average. The picture gives no lengths, so the fast 8 and slow 150 "
    "are assumed, with the newest 40 labels kept.",
    "A buy label marks each pullback to the 8-bar average. The fast average and the labels kept are assumed and "
    "adjustable.",
    "A buy label marks each pullback to the 8-bar average. These are assumed: fast 8, slow 150 (older labels are "
    "dropped past 40).",
])
def test_THE_FINDING_a_reply_that_says_its_numbers_were_assumed_gets_no_line_though_it_names_a_cap(reply, monkeypatch):
    monkeypatch.delenv(rd.KEEPS_TRUE_ENV, raising=False)
    assert _item(reply) is None
    assert rd.with_disclosures(reply, rd.items_for({"reply": reply}, ASK, lane="js", built=PROGRAM,
                                                   picture=True)) == reply           # the true sentence stays, alone
    monkeypatch.setenv(rd.KEEPS_TRUE_ENV, "off")                                     # as it was: told again
    assert "read from your picture, or assumed" in (_item(reply) or "")


def test_THE_FINDING_a_cap_in_a_list_of_settings_takes_only_itself_out_of_the_count(monkeypatch):
    monkeypatch.delenv(rd.KEEPS_TRUE_ENV, raising=False)
    reply = "A buy label marks each pullback. Settings: Fast average 8, Slow average 150, Labels kept 40, plus colours."
    assert _item(reply) == LINE_8_150
    monkeypatch.setenv(rd.KEEPS_TRUE_ENV, "off")                                     # as it was: the whole list unread
    assert _item(reply) is None


@pytest.mark.parametrize("reply", [
    "A buy label marks each pullback. It keeps the 40 most recent labels on the chart.",
    "A buy label marks each pullback. Only 40 labels are kept; the oldest drops off.",
    "A buy label marks each pullback. Labels kept: 40.",
    "A buy label marks each pullback, with the newest 40 labels, 150 lines and 8 boxes on the chart at once.",
])
def test_CONTROL_a_drawing_cap_is_never_said_to_be_read_from_the_picture(reply, monkeypatch):
    monkeypatch.delenv(rd.KEEPS_TRUE_ENV, raising=False)
    assert _item(reply) is None


def test_CONTROL_numbers_stated_as_plain_facts_still_get_the_line(monkeypatch):
    monkeypatch.delenv(rd.KEEPS_TRUE_ENV, raising=False)
    assert _item("A buy label marks each pullback to the 8-bar average above the 150-bar one. It keeps the newest 40 "
                 "labels.") == LINE_8_150


def test_CONTROL_a_reply_with_no_number_of_the_build_gets_no_line(monkeypatch):
    monkeypatch.delenv(rd.KEEPS_TRUE_ENV, raising=False)
    assert _item("A buy label marks each pullback to the fast average while it is above the slow one.") is None
    assert _item("A buy label marks each pullback. It held on 3 of the last 7 tries.") is None    # not the build's numbers


def test_a_sentence_without_a_cap_word_is_read_whole():
    plain = "Settings: Fast average 8, Slow average 150 and colours."
    assert rd._without_caps(plain) == plain
    assert "40" not in rd._without_caps("Fast average 8, Labels kept 40, plus colours.")
    assert "8" in rd._without_caps("Fast average 8, Labels kept 40, plus colours.")
