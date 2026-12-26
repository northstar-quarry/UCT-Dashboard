"""(2026-12-24) `reply_claims.blanket_settings_cut`: a reply that says EVERY length, threshold or number is a setting,
over a program that compares a value with a bare number or calls a helper with a bare length, loses that claim and
says which numbers are fixed. A list the reply names, a claim the program bears out, and a number that only counts,
indexes, tells the time or formats a colour are left alone.

Every program and reply here is this file's own."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import reply_claims as rc
from tests.test_door_events_parts import model  # noqa: F401 -- fixture by name


def _program(body, inputs="hi: { type: 'float', default: 60, label: 'Strong RSI' }"):
    return ("indicator({ name: 'Grades', pane: 'price', inputs: { " + inputs + " }, "
            "outputs: { v: { type: 'value', label: 'Grade' } }, compute(bar) { " + body + " } })")


#: an RSI grade on two bare cut-offs, and a volume ratio cut at 1
FIXED = _program("const r = bar.ta.rsi('close', bar.input.len); const vr = bar.volume / bar.ta.sma('volume', bar.input.len); "
                 "const g = r >= 60 ? 1 : r <= 40 ? -1 : 0; const d = vr < 1 ? 1 : 0; return { v: g + d }",
                 "len: { type: 'int', default: 14, label: 'RSI length' }")
#: the same grade on settings only: the claim is true
ALL_SETTINGS = _program("const r = bar.ta.rsi('close', bar.input.len); const i = bar.input; "
                        "return { v: r >= i.hi ? 1 : r <= i.lo ? -1 : 0 }",
                        "len: { type: 'int', default: 14, label: 'RSI length' }, hi: { type: 'float', default: 60, "
                        "label: 'Strong RSI' }, lo: { type: 'float', default: 40, label: 'Weak RSI' }")
#: a bare helper length (50), no bare cut-off
FIXED_LENGTH = _program("const m = bar.ta.sma('close', 50); return { v: bar.close > m ? 1 : 0 }")
#: bare numbers that are no cut-off: a loop's bounds, a list's length, a bar index, days between bars, a state step,
#: a colour's hex digit, a sum
STRUCTURE = _program(
    "const s = bar.state; if (!s.l) s.l = []; let t = 0; for (let k = 0; k < 20; k++) t += k; "
    "while (s.l.length > 3) s.l.shift(); if (bar.index < 50) return { v: null }; "
    "const g = (bar.time - (s.t || bar.time)) / 864e5; s.t = bar.time; const w = g >= 5 ? 1 : 0; "
    "if (s.stage >= 2) s.stage = 0; const a = Math.round(0.4 * 255); const hx = (a < 16 ? '0' : '') + a.toString(16); "
    "const pos = bar.close >= 100 - bar.input.hi ? 1 : 0; let upCount = bar.close > bar.open ? 1 : 0; "
    "const z = upCount >= 7 ? 1 : 0; return { v: w + pos + t + z }")

CLAIM = "Every row has its own switch, and every length, threshold and colour is a setting."
OFFER = "Want an alert when the grade turns up?"


@pytest.fixture(autouse=True)
def _on(monkeypatch):
    monkeypatch.delenv(rc.BLANKET_SETTINGS_ENV, raising=False)


def test_the_numbers_the_program_compares_with_are_read():
    assert rc.fixed_cutoffs(FIXED) == ["60", "40", "1"]
    assert rc.fixed_lengths(FIXED_LENGTH) == ["50"]


def test_a_blanket_claim_over_fixed_cut_offs_goes_and_the_numbers_are_said():
    reply = f"It grades RSI and volume. {CLAIM} {OFFER}"
    trace = {}
    out = rc.blanket_settings_cut(reply, FIXED, trace)
    assert "every length, threshold" not in out
    assert "Every row has its own switch." in out                     # the rest of the sentence stays
    assert out.endswith("Not every number is a setting: the cut-offs at 60, 40 and 1 are fixed in the script. "
                        "Ask if you want any of them as a setting.")
    assert trace == {"blanket_settings_cut": True}
    assert "js:blanket_settings_cut" in dconv.routes_of({"js": trace})


@pytest.mark.parametrize("claim", [
    "Every length, threshold and colour can be changed in the settings.",
    "All lengths, thresholds and the three colours are in the settings.",
    "Every number is in the settings.",
])
def test_a_claim_that_is_its_own_sentence_goes_whole(claim):
    out = rc.blanket_settings_cut(f"It grades RSI. {claim}", FIXED)
    assert claim not in out and out.startswith("It grades RSI. Not every number is a setting: the cut-offs at 60")


def test_a_blanket_length_claim_over_a_bare_length():
    out = rc.blanket_settings_cut("It marks closes above the average. All lengths and colours can be changed in the "
                                  "settings.", FIXED_LENGTH)
    assert out == ("It marks closes above the average. Not every number is a setting: the length 50 is fixed in the "
                   "script. Ask if you want any of them as a setting.")


def test_a_claim_inside_a_list_takes_the_whole_sentence():
    reply = "It grades RSI. The RSI length (14), every threshold and the colours can be changed in the settings."
    out = rc.blanket_settings_cut(reply, FIXED)
    assert out.startswith("It grades RSI. Not every number is a setting:") and "can be changed" not in out


def test_a_number_the_reply_already_says_is_fixed_is_not_said_twice():
    reply = "It marks closes above the average. The 50 length is fixed in the script, not a setting. " \
            "All lengths are adjustable."
    out = rc.blanket_settings_cut(reply, FIXED_LENGTH)
    assert out == "It marks closes above the average. The 50 length is fixed in the script, not a setting."


# ----------------------------------------------------------------------------------------------------- controls
def test_CONTROL_a_true_blanket_claim_is_left_as_written():
    reply = f"It grades RSI. {CLAIM} {OFFER}"
    assert rc.fixed_cutoffs(ALL_SETTINGS) == [] and rc.fixed_lengths(ALL_SETTINGS) == []
    trace = {}
    assert rc.blanket_settings_cut(reply, ALL_SETTINGS, trace) == reply and trace == {}


def test_CONTROL_numbers_that_count_index_tell_the_time_or_format_are_no_cut_off():
    assert rc.fixed_cutoffs(STRUCTURE) == []
    assert rc.blanket_settings_cut(CLAIM, STRUCTURE) == CLAIM


@pytest.mark.parametrize("reply", [
    "The 60, 40 and 1 are all settings.",                              # a list the reply names
    "All of these can be changed in the settings.",
    "Every number you named is a setting.",                            # the member's own numbers
    "Not every threshold is a setting yet.",                           # a denial
    "Want every threshold as a setting?",                              # an offer
    "Every colour can be changed in the settings.",                    # no number claimed
    "Every row has its own switch, and each lookback is set by the chart's timeframe.",   # no settings claim
])
def test_CONTROL_what_is_no_blanket_number_claim_is_left_alone(reply):
    assert rc.blanket_settings_cut(reply, FIXED) == reply


def test_CONTROL_switched_off_the_reply_is_as_written(monkeypatch):
    monkeypatch.setenv(rc.BLANKET_SETTINGS_ENV, "off")
    reply = f"It grades RSI. {CLAIM}"
    assert rc.blanket_settings_cut(reply, FIXED) == reply


@pytest.mark.parametrize("reply, source", [(None, FIXED), (CLAIM, None), (7, FIXED)])
def test_CONTROL_nothing_to_read_is_returned_as_given(reply, source):
    assert rc.blanket_settings_cut(reply, source) == reply


# ------------------------------------------------------------------------------------------------------ the turn
def test_THE_TURN_the_shipped_reply_is_cut_and_the_offer_stays_last(model, monkeypatch):  # noqa: F811
    from api.services import script_js_conversation as sjs
    monkeypatch.setenv("DOOR_REPLY_CHECK", "off")
    model["answers"] += [{"disposition": "script", "name": "Grades", "source": FIXED,
                          "reply": f"It grades RSI and volume on each bar. {CLAIM} {OFFER}"}]
    trace = {}
    out = sjs.js_turn("A table grading RSI and volume", user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0,
                      calls=[], revision=0, contract_id="uct.authoring.patch/1", trace=trace)
    # the program ships as written, but for the legend reading the door gives a value nothing else shows (`door_legend_reading`)
    assert out["ok"] and out["script"]["source"].replace("legend: true, ", "") == FIXED
    assert "every length, threshold" not in out["reply"]
    assert "the cut-offs at 60, 40 and 1 are fixed in the script" in out["reply"]
    assert out["reply"].endswith(OFFER)
    assert trace["js"]["blanket_settings_cut"] is True
