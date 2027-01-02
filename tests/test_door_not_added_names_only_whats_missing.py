"""⭐⭐ (2026-12-21, set N: N148, N524, N435, N044, N458) "NOT ADDED YET" NAMES ONLY WHAT IS MISSING.

A big ask whose writer listed nothing left out has its parts read off the program's words (`output_budget.unbuilt_parts`).
Fifteen replies described a part and then said it was not added: the program spelled it its own way (`bar.ta.vwma` for
"weighted by volume", a `%` row for "both as percents") or drew it under no name at all (a box for "reward zones"), while
the reply's own sentences said it was there. A part the reply STATES, or the program spells its own way, is never listed;
a part the reply only OFFERS in a question, or says nothing of, still is.
"""
import pytest

from api.services import output_budget


@pytest.fixture(autouse=True)
def _by_name(monkeypatch):
    """(2027-01-02) the guess by name is switched off in the product (`output_budget.BY_NAME_ENV`); these rules are its own"""
    monkeypatch.setenv("DOOR_UNBUILT_BY_NAME", "on")


TAIL = ", keltner channel, ichimoku cloud, supertrend and pivot points"       # never built below: the controls
VW_ASK = ("Pane of where each day closes inside its range, weighted by volume, smoothed with 10 and 20 bar averages, "
          "strong and weak lines at 60 and 40, a percentile rank, divergence marks and a small dashboard" + TAIL)
VW_SRC = ("indicator({ name: 'VW close location', pane: 'own', outputs: { f: {}, s: {}, pr: {}, bull: {}, bear: {} }, "
          "compute(bar) { bar.set('clv', 50); const f = bar.ta.vwma('clv', 10), s = bar.ta.vwma('clv', 20); "
          "const pr = bar.ta.percentrank('f', 100); const d = bar.ta.divergence('f'); "
          "bar.table('dash', null, [['Fast', f], ['Slow', s]]); return { f, s, pr, bull: d.bull, bear: d.bear } } })")


def _line(ask, src, reply):
    r = output_budget.next_parts({"reply": reply}, {"source": src, "not_built": []}, lambda a, b: f"{a} {b}", ask)
    return r["reply"][len(reply):].strip(), r.get("next_step")


def test_THE_CASE_a_volume_weighted_average_is_not_called_missing():
    parts = output_budget.unbuilt_parts(VW_ASK, VW_SRC)
    assert not any("volume" in p for p in parts)
    assert "keltner channel" in parts and "supertrend" in parts                 # CONTROL: what is missing is still listed


def test_CONTROL_weighted_by_volume_over_a_plain_average_is_still_listed():
    src = VW_SRC.replace("vwma", "sma")
    assert "weighted by volume" in output_budget.unbuilt_parts(VW_ASK, src)


def test_a_percent_row_is_how_a_program_spells_as_percents():
    ask = ("Table with ATR, ADR, both as percents, the gain from the 21 day EMA, the gain from the 50 day SMA, the ATR "
           "multiple from each, tiered markers at 2, 3 and 4" + TAIL)
    src = ("indicator({ name: 'ATR extension', outputs: { m: {} }, compute(bar) { const a = bar.ta.atr(14), d = bar.ta.adr(20); "
           "bar.table('ext', null, [['ATR % (14)', a.toFixed(2) + '%'], ['ADR % (20)', d.toFixed(2) + '%'], ['EMA gain', 1], "
           "['SMA gain', 2], ['multiple', 3]]); return { m: null } } })")
    parts = output_budget.unbuilt_parts(ask, src)
    assert not any("percents" in p for p in parts) and "keltner channel" in parts


ZONE_ASK = ("Up to 8 trades typed in, entry line, stop line, 1R, 2R and 3R targets, risk zones, reward zones, "
            "a table of size and open P/L" + TAIL)
ZONE_SRC = ("indicator({ name: 'Trade planner', outputs: { v: {} }, compute(bar) { bar.box('r', 0, 1, 2, 3); bar.box('w', 0, 1, 2, 3); "
            "bar.line('entry', 0, 1, 2, 1); bar.line('stop', 0, 1, 2, 1); bar.line('target', 0, 1, 2, 1); "
            "bar.table('trades', null, [['size', 1], ['risk', 2]]); return { v: 0 } } })")


def test_THE_CASE_a_part_the_reply_describes_is_not_then_called_missing():
    assert "reward zones" in output_budget.unbuilt_parts(ZONE_ASK, ZONE_SRC)        # the program's words alone cannot tell
    reply = "A pale red box shades the risk zone from entry to stop; a pale green box shades the reward zone from entry to 3R."
    line, step = _line(ZONE_ASK, ZONE_SRC, reply)
    assert "reward" not in line and "keltner channel" in line                     # CONTROL beside it: the missing ones stay
    assert "reward" not in step["message"]


def test_CONTROL_a_part_the_reply_only_offers_is_still_listed():
    reply = "Entry, stop and target lines are drawn for each trade. Want the reward zones shaded too?"
    line, step = _line(ZONE_ASK, ZONE_SRC, reply)
    assert "reward zones" in line and "reward zones" in step["message"]


def test_CONTROL_one_word_of_a_part_in_the_reply_does_not_clear_it():
    reply = "Entry, stop and target lines are drawn for each trade, with the risk in dollars and the reward in R."
    assert "reward zones" in _line(ZONE_ASK, ZONE_SRC, reply)[0]                   # "zones" is said nowhere


def test_a_part_the_reply_already_says_is_left_out_is_not_said_twice():
    ask = ZONE_ASK.replace("reward zones", "liquidity checks")
    reply = "Lines mark the entry, stop and targets. Liquidity checks are not included."
    assert "liquidity" not in _line(ask, ZONE_SRC, reply)[0]


def test_CONTROL_with_no_reply_the_reading_is_the_program_alone():
    assert output_budget.unbuilt_parts(ZONE_ASK, ZONE_SRC) == output_budget.unbuilt_parts(ZONE_ASK, ZONE_SRC, "")
    assert output_budget.unbuilt_parts(ZONE_ASK, ZONE_SRC, None)[0] == "reward zones"


def test_CONTROL_a_word_inside_another_word_of_the_reply_does_not_clear_a_part():
    ask = ZONE_ASK.replace("reward zones", "deeper bases")
    reply = "Lines are based on each trade's entry, and the deeper stop wins. Entry, stop and targets are drawn."
    assert "deeper bases" in _line(ask, ZONE_SRC, reply)[0]                      # "based" is not "bases"
