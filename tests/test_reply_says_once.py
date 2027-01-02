"""(2026-12-19, dev asks M012, M018, L033, K003, K030 and M030) a reply says a thing once: the saved replies the graders
marked for repeating themselves (trimmed), each with what the member reads now, and the controls that keep the rest."""
from __future__ import annotations

import pytest

from api.services import reply_says_once as once
from api.services import script_conversation as sc

PRIOR = {"source": "indicator({ name: 'x', compute(bar) { return {} } })", "name": "x"}


def _noop(reply):
    return sc.unchanged_answer(reply, contract="c", revision=0, extra={}, cap=1200, prior=PRIOR)["reply"]


@pytest.fixture(autouse=True)
def _switch_on(monkeypatch):
    monkeypatch.delenv(once.ENV, raising=False)


# ── K003 / K030: "the no-change follow-up reply says nothing changed twice in a row" ─────────────────────────────────

K003 = ("Both are already settings in this backtest, so nothing needed changing: 'Stop ATR multiple' (default 2) sets "
        "how many ATRs below entry the stop sits. Want a trailing stop option added?")
K030 = ("The lookback was already a setting: it's called \"Lookback\" in the indicator's settings, default 20 bars. "
        "Nothing else changed. Want the bars coloured differently when the reading is above +2?")


def test_k003_the_assistants_own_nothing_needed_changing_is_not_followed_by_ucts_line():
    assert _noop(K003) == K003


def test_k030_a_bare_nothing_else_changed_is_ucts_line_said_once():
    assert _noop(K030) == K030.replace("Nothing else changed.", sc.UNCHANGED_LINE)
    assert _noop(K030).count("hanged") == 1


def test_control_a_no_change_answer_that_does_not_say_so_still_gets_ucts_line():
    said = "The indicator already has this: the Fill colour setting controls the shading. Want the fill to darken?"
    assert _noop(said) == ("The indicator already has this: the Fill colour setting controls the shading. "
                           f"{sc.UNCHANGED_LINE} Want the fill to darken?")


# ── (2026-12-21, rig M028) "Nothing in the script needed to change. Nothing in the script changed." ─────────────────

M028_NEEDED = ("The levels are already settings: open the indicator's settings and change Overbought level (70) and "
               "Oversold level (30). Nothing in the script needed to change. Want markers when RSI crosses back above 30?")
M028_NEEDS = ("Open the indicator's settings and set Overbought level (now 70) and Oversold level (now 30). The two dashed "
              "guide lines move to whatever you type, so nothing in the script needs to change. Want the RSI line red?")


@pytest.mark.parametrize("said", [M028_NEEDED, M028_NEEDS,
                                  M028_NEEDED.replace("in the script", "in the indicator"),
                                  M028_NEEDED.replace("needed to change", "needed changing")])
def test_m028_nothing_in_the_script_needed_to_change_is_not_followed_by_ucts_line(said):
    assert _noop(said) == said
    assert sc.UNCHANGED_LINE not in _noop(said)


def test_control_m028_a_reply_that_names_the_script_but_not_that_nothing_changed_still_gets_ucts_line():
    said = ("The levels are already settings in the script: open the indicator's settings and change them. "
            "Want markers when RSI crosses back above 30?")
    assert _noop(said) == ("The levels are already settings in the script: open the indicator's settings and change "
                           f"them. {sc.UNCHANGED_LINE} Want markers when RSI crosses back above 30?")


def test_switch_off_the_no_change_answer_is_as_it_was(monkeypatch):
    monkeypatch.setenv(once.ENV, "off")
    assert _noop(K030) == K030.replace("Nothing else changed.", f"Nothing else changed. {sc.UNCHANGED_LINE}")
    assert sc.UNCHANGED_LINE in _noop(K003)


# ── M030: "the same follow-up offer is repeated word for word on every turn after the member has moved on" ───────────

OFFER = "Want the fill to darken as the bands widen?"
M030_TURNS = [
    {"role": "member", "text": "Bollinger Bands with a fill between the bands"},
    {"role": "assistant", "text": f"Draws Bollinger Bands on the price chart. {OFFER}"},
    {"role": "member", "text": "make the fill more transparent"},
    {"role": "assistant", "text": f"The shading between the bands is now lighter. {OFFER}"},
    {"role": "member", "text": "turn the candles orange when price closes outside either band"},
    {"role": "assistant", "text": "Candles now turn orange. Want an alert when a candle closes outside the bands?"},
]
M030_T1 = f"The shading between the bands is now lighter: its opacity drops from about 15% to about 10%. {OFFER}"
M030_T3 = ("The indicator already has this: the Fill colour setting controls the shading between the bands. "
           f"Nothing in the script changed. {OFFER}")


def test_m030_the_offer_made_on_the_turn_before_is_not_made_again():
    assert once.once(M030_T1, "make the fill more transparent", M030_TURNS[:2]) == (
        "The shading between the bands is now lighter: its opacity drops from about 15% to about 10%.")


def test_m030_nor_one_made_two_turns_back():
    assert once.once(M030_T3, "add a setting for the fill colour", M030_TURNS) == (
        "The indicator already has this: the Fill colour setting controls the shading between the bands. "
        "Nothing in the script changed.")


def test_the_offer_is_found_when_a_line_of_ucts_follows_it():
    said = f"The line is now purple. {OFFER} The put/call ratio here is by open interest, not volume."
    assert once.once(said, "make it purple", M030_TURNS[:2]) == (
        "The line is now purple. The put/call ratio here is by open interest, not volume.")


@pytest.mark.parametrize("answer", ["yes", "Sure, do it", "ok", "no thanks", "yes please add that"])
def test_control_an_offer_the_member_just_answered_is_kept(answer):
    assert once.once(M030_T1, answer, M030_TURNS[:2]) == M030_T1


def test_control_a_new_offer_and_a_first_offer_are_kept():
    new = "Candles now turn orange. Want an alert when a candle closes outside the bands?"
    assert once.once(new, "turn the candles orange", M030_TURNS[:4]) == new
    assert once.once(M030_T1, "make the fill more transparent", M030_TURNS[:1]) == M030_T1
    assert once.once(M030_T1, "make the fill more transparent", None) == M030_T1


def test_control_a_question_that_is_no_offer_and_a_reply_that_is_only_the_offer_are_kept():
    asked = "Which band do you mean, the upper or the lower?"
    turns = [{"role": "assistant", "text": asked}, {"role": "assistant", "text": OFFER}]
    assert once.once(asked, "the fill", turns) == asked
    assert once.once(OFFER, "make it blue", turns) == OFFER


def test_switch_off_the_offer_is_repeated_as_written(monkeypatch):
    monkeypatch.setenv(once.ENV, "0")
    assert once.once(M030_T1, "make the fill more transparent", M030_TURNS[:2]) == M030_T1


# ── within one reply: a sentence said twice, word for word ──────────────────────────────────────────────────────────

def test_a_sentence_said_twice_word_for_word_is_said_once():
    said = ("Nothing in the script changed. The lookback was already a setting.  nothing in the script   CHANGED. "
            "Want a second band?")
    assert once.without_twin_sentences(said) == (
        "Nothing in the script changed. The lookback was already a setting. Want a second band?")


def test_control_two_sentences_that_share_words_are_both_kept():
    # L033, M018 and M012 as saved: the limit in the assistant's words and again in UCT's line share no exact text
    for said in (
        "Open interest is only available as the total over all expirations, so this is not the nearest expiration's "
        "ratio. Not included: the ratio for the nearest expiration only; UCT holds open interest only as the total "
        "across all expirations, not split by expiration. Want a dashed guide line at 1.0 added?",
        "This draws one consensus target line, not a separate line for each bank. Not included: a separate target "
        "line for each bank with the bank's name: only the analysts' consensus target is in the data.",
        "A neural-network forecast of tomorrow's close can't be built here. Not included: a neural-network "
        "prediction of tomorrow's close.",
        "Nothing else changed. Nothing in the script changed.",
        "Above 1 is heavy. Above 2 is very heavy. e.g. 20. e.g. 20.",
    ):
        assert once.without_twin_sentences(said) == said


def test_switch_off_a_twin_sentence_stays(monkeypatch):
    monkeypatch.setenv(once.ENV, "false")
    said = "The line is blue by default. The line is blue by default."
    assert once.without_twin_sentences(said) == said


def test_never_raises_on_what_is_not_a_reply():
    for bad in (None, 3, "", "   ", ["a"]):
        assert once.once(bad, bad, bad) == bad
    assert once.unchanged_once(None, sc.UNCHANGED_LINE) is None
    assert once.sentence_end(None) == -1


# ── M012: "contains a stray fragment ('They stand.')" ───────────────────────────────────────────────────────────────

M012_ITEM = ("The next-session high and low lines are an expected range from the last 20 days' volatility around the "
             "latest close. They stand in for the neural-network forecast, which UCT does not hold")


def test_m012_an_item_cut_two_words_into_its_second_sentence_ends_at_its_first():
    assert sc.whole_item(M012_ITEM) == ("The next-session high and low lines are an expected range from the last 20 "
                                        "days' volatility around the latest close")
    said = sc.with_estimates("A cyan range is drawn one bar ahead. Want a wider band?", {"estimates": [M012_ITEM]})
    assert "They stand" not in said and said.endswith("around the latest close. Want a wider band?")


def test_control_a_long_item_of_one_sentence_is_cut_at_its_clause_as_before():
    item = ("each bar's whole volume is placed at its average of high, low and close, standing in for the tick by "
            "tick volume at each price that UCT does not hold for this symbol on this chart today")
    assert sc.whole_item(item) == sc.whole_item(item + "")
    assert "." not in sc.whole_item(item) and len(sc.whole_item(item)) <= sc.ITEM_MAX
    assert sc.whole_item("0.5 of the range. Short") == "0.5 of the range. Short"     # within the limit: untouched


def test_switch_off_the_item_is_cut_as_it_was(monkeypatch):
    monkeypatch.setenv(once.ENV, "no")
    assert sc.whole_item(M012_ITEM).endswith("They stand")


# -- (2027-01-02) a note about two marks, and a mark that has still never fired ------------------------------------------
FAR = ("The strip is taller. On the last 1499 daily bars, ending 3 Dec, Up days fired 27 times, most recently 27 Nov; the newest `Rough`, on "
       "13 Mar, and the newest `Turns rough`, on 13 Mar, are further back than the chart first shows: scroll back on the chart to see them")


def _told(text):
    return [{"role": "assistant", "text": text}]


def test_a_note_about_two_marks_is_said_once_in_whatever_order():
    again = FAR.replace("`Rough`", "`x`").replace("`Turns rough`", "`Rough`").replace("`x`", "`Turns rough`")
    for earlier in (FAR, again):
        assert "further back" not in once.without_known_notes(FAR + ".", _told(earlier + "."))
    seen = "Done. The newest Rough, on 13 Mar, and the newest Turns rough, on 13 Mar, are further back than the chart first shows: scroll back on the chart to see them."
    assert "further back" not in once.without_known_notes(FAR + ".", _told(seen))
    for news in (FAR.replace("Turns rough", "Turns calm"), FAR.replace("13 Mar, are", "2 Apr, are")):
        assert once.without_known_notes(news + ".", _told(FAR + ".")) == news + "."


def test_a_mark_that_still_never_fired_is_not_announced_again():
    now = "Taller now. On the last 1499 daily bars, ending 3 Dec, Up days fired 27 times; `Hot` has not fired; `Turns hot` has not fired; `Cold` has not fired."
    got = once.without_known_notes(now, _told("Added. UCT's check on the AAPL daily chart: Hot never fired."))
    assert got == "Taller now. On the last 1499 daily bars, ending 3 Dec, Up days fired 27 times; `Cold` has not fired."
    assert once.without_known_notes(now, _told("Added a strip.")) == now
