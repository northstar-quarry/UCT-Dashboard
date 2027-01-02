"""(2026-12-22, a full measurement of the Create an Indicator tab) THE BUILD WAS RIGHT AND THE REPLY SAID SOMETHING FALSE.

Seven narrow rules in `api/services/door_reply_facts.py`, each with the case it was written for (in this file's own
words and programs) and the control beside it: the sentence stays, or the line is still said, where it is true."""
from __future__ import annotations

import re

import pytest

from api.services import data_catalogue
from api.services import definition_conversation as dconv
from api.services import door_finding_words as words
from api.services import door_reply_facts as facts
from api.services import door_selfcheck_data
from api.services import output_budget
from api.services import pine_financial
from api.services import reply_claims
from api.services import script_js_conversation as sjs
from api.services import ticker_search_index
from api import index_bars
from tests.test_p2_truth_server import conv, empty_view  # noqa: F401 -- fixture by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_picture_script_lanes import js_writes, model  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _by_name(monkeypatch):
    """(2027-01-02) the guess by name is switched off in the product (`output_budget.BY_NAME_ENV`); these rules are its own"""
    monkeypatch.setenv("DOOR_UNBUILT_BY_NAME", "on")


ACCEPTS_JS = ["note.by", "offer", "script", "js"]

FIVE_MIN = {"sym": "SPY", "tf": "5"}
DAILY = {"sym": "AAPL", "tf": "D"}


# ═══ 1. a comparison against a setting is a comparison at its default ═════════════════════════════════════════════
def _mover(test="chg >= I.minMove"):
    return ("indicator({ name: 'Big movers', pane: 'price', "
            "inputs: { minMove: { type: 'float', default: 2, label: 'Smallest move %' } }, "
            "outputs: { hit: { type: 'marker', label: 'Big move' }, wide: { type: 'marker', label: 'Wide range' } }, "
            "compute(bar) { const I = bar.input, pc = bar.past('close', 1); "
            "const chg = pc ? 100 * (bar.close / pc - 1) : 0, ratio = (bar.high - bar.low) / bar.ta.atr(14); "
            f"return {{ hit: {test}, wide: ratio > 2 }} }} }})")


AT_LEAST = "A bar is marked when it closes at least 2% above the close before. Wide bars get a second mark."


def test_THE_CASE_at_least_n_over_a_setting_whose_default_is_n_is_not_a_false_sentence(monkeypatch):
    assert sjs.reply_fidelity_problems(AT_LEAST, _mover()) == []
    assert sjs.with_reply_fidelity(AT_LEAST, _mover()) == (AT_LEAST, False)
    monkeypatch.setenv(facts.BOUNDARY_ENV, "off")                # as it was: cut for the OTHER quantity's `> 2`
    found = sjs.reply_fidelity_problems(AT_LEAST, _mover())
    assert len(found) == 1 and "tests above 2" in found[0]["why"]


@pytest.mark.parametrize("program", [
    _mover("chg > 2"),                    # the rule itself is written strict, at the number
    _mover("chg > I.minMove"),            # the setting is compared strictly too: 2 itself never counts
    _mover("chg >= I.minMove * 1.5"),     # a product of the setting is not a test at its default
])
def test_CONTROL_a_sentence_the_program_really_contradicts_is_still_found(program):
    found = sjs.reply_fidelity_problems(AT_LEAST, program)
    assert len(found) == 1 and "tests above 2" in found[0]["why"]


def test_the_setting_reads_alone():
    assert facts.setting_defaults(_mover()) == {"minMove": 2.0}
    assert facts.setting_boundaries(_mover()) == {2.0: {"GE"}}
    assert facts.setting_boundaries(_mover("I.minMove <= chg")) == {2.0: {"GE"}}       # the same test, written from the left
    assert facts.setting_boundaries(_mover("chg >= I.minMove * 1.5")) == {}
    pine = "//@version=5\nindicator('x')\nfloor = input.float(2.0, 'Smallest move %')\nhit = chg >= floor\nwide = ratio > 2\n"
    assert facts.setting_boundaries(pine) == {2.0: {"GE"}}
    assert reply_claims.unbacked_claims(AT_LEAST, pine) == []


def test_CONTROL_a_number_or_a_side_the_check_never_judged_stays_unjudged():
    """It can only spare a sentence: nothing is added where the written numbers gave the check nothing to judge."""
    assert facts.boundaries_with_settings({}, _mover()) == {}
    assert facts.boundaries_with_settings({2.0: {"LT"}}, _mover()) == {2.0: {"LT"}}     # the other side of 2
    assert facts.boundaries_with_settings({5.0: {"GT"}}, _mover()) == {5.0: {"GT"}}     # another number
    assert facts.boundaries_with_settings({2.0: {"GT"}}, _mover()) == {2.0: {"GT", "GE"}}


# ═══ 2. what a program draws, as things ═══════════════════════════════════════════════════════════════════════════
TABLE_ONLY = ("indicator({ name: 'Board', pane: 'price', inputs: {}, outputs: { n: { type: 'value', label: 'Rows' } }, "
              "compute(bar) { if (bar.isLast) bar.table('board', null, [['Row', 'Reading']]); return { n: 1 } } })")
LINE_AND_DRAWINGS = ("indicator({ name: 'Levels', pane: 'price', inputs: {}, "
                     "outputs: { avg: { type: 'line', label: 'Average' } }, compute(bar) { "
                     "bar.line('l', bar.index - 5, bar.low, bar.index, bar.low); bar.label('t', bar.index, bar.high, 'x'); "
                     "return { avg: bar.ta.sma('close', 20) } } })")


def test_THE_CASE_a_table_is_a_table_never_drawn_a_table(monkeypatch):
    assert sjs.drawn_line(TABLE_ONLY) == "What it draws over the candles: a table."
    assert words.machine_words(sjs.drawn_line(TABLE_ONLY)) == []
    monkeypatch.setenv(facts.DRAWN_ENV, "off")
    assert sjs.drawn_line(TABLE_ONLY) == "What it draws over the candles: drawn a table."


def test_CONTROL_drawn_lines_beside_a_plotted_line_are_still_told_apart():
    assert sjs.drawn_line(LINE_AND_DRAWINGS) == "What it draws over the candles: Average (a line), drawn lines and labels."
    assert facts.drawing_words(["lines", "a table"], False) == "lines and a table"
    assert facts.drawing_words(["lines", "labels", "a table"], True) == "drawn lines, labels and a table"


# ═══ 3. a part the writer described is not called missing ═════════════════════════════════════════════════════════
BIG_ASK = ("A scorecard with rows for trend, momentum, volume surge, gap age, earnings drift, stretch and tilt of the 21 and 55 averages, "
           "tightness, turnover, each row with a switch and its own tint")
SCORECARD = ("indicator({ name: 'Scorecard', pane: 'price', inputs: {}, outputs: { n: { type: 'value', label: 'Rows' } }, "
             "compute(bar) { const a = bar.ta.sma('close', 21), b = bar.ta.sma('close', 55); "
             "const rows = [['trend', a > b], ['momentum', bar.ta.rsi('close', 14)], ['volume surge', bar.volume], "
             "['gap age', 0], ['21', (bar.close / a - 1) * 100 + ' / tilt ' + (a - bar.past('close', 5))], "
             "['tightness', bar.ta.atr(5)], ['turnover', bar.close * bar.volume]]; "
             "if (bar.isLast) bar.table('card', null, rows); return { n: rows.length } } })")
SHIPPED = "Green rows are good and red rows are weak. Every row has a switch and a tint."
WRITTEN = "One row each for trend, momentum, volume surge, gap age, earnings drift, stretch and tilt of both averages, tightness and turnover. " + SHIPPED


def _next(answer):
    return output_budget.next_parts({"reply": SHIPPED}, answer, lambda reply, line: f"{reply} {line}", BIG_ASK)


def test_THE_CASE_a_part_the_writers_own_reply_described_is_not_said_missing(monkeypatch):
    assert output_budget.big_ask(BIG_ASK)
    assert _next({"source": SCORECARD, "reply": WRITTEN}) == {"reply": SHIPPED}
    monkeypatch.setenv(facts.PARTS_ENV, "off")                   # as it was: read off the shipped reply alone
    assert _next({"source": SCORECARD, "reply": WRITTEN})["reply"] == SHIPPED + " Not added yet: earnings drift."


def test_CONTROL_a_part_nobody_described_is_still_said_missing():
    out = _next({"source": SCORECARD, "reply": SHIPPED})
    assert out["reply"] == SHIPPED + " Not added yet: earnings drift." and out["next_step"]["label"] == output_budget.NEXT_PARTS_LABEL
    assert _next({"source": SCORECARD})["reply"].endswith("Not added yet: earnings drift.")           # no reply of the writer's
    # ... and one the writer only OFFERS in a question is still listed
    assert _next({"source": SCORECARD, "reply": SHIPPED + " Want the earnings drift added next?"})["reply"].endswith("earnings drift.")


# a study pasted from another platform (this file's own, in no real platform's exact grammar)
PASTED = """Can you rebuild this one from my old platform here?
# Dip buyer (mine)
input fastLen = 8;
input slowLen = 34;
input surge = 1.4;
def base = Average(close, slowLen);
def dipped = low == Lowest(low, fastLen) and close < close[1];
def busy = volume > Average(volume, 30) * surge;
def go = close > base and dipped[1] and busy and close > high[1];
plot Buy = go;
plot Base = base;
Alert(go, "Dip bought", Alert.BAR);
"""
REBUILT = ("indicator({ name: 'Dip buyer', pane: 'price', inputs: { fastLen: { type: 'int', default: 8, label: 'Fast length' }, "
           "slowLen: { type: 'int', default: 34, label: 'Slow length' }, surge: { type: 'float', default: 1.4, label: 'Surge' } }, "
           "outputs: { buy: { type: 'marker', label: 'Buy' }, base: { type: 'line', label: 'Base' } }, compute(bar) { "
           "const I = bar.input, base = bar.ta.sma('close', I.slowLen); "
           "const was = bar.set('dip', bar.low === bar.ta.lowest('low', I.fastLen) && bar.close < bar.past('close', 1) ? 1 : 0); "
           "const busy = bar.volume > bar.ta.sma('volume', 30) * I.surge; "
           "return { buy: bar.close > base && bar.past('dip', 1) === 1 && busy && bar.close > bar.past('high', 1), base } } })")


def test_THE_CASE_a_pasted_study_has_no_parts_cut_at_its_semicolons(monkeypatch):
    """The paste reads as a big ask (its `;` and `and` are separators) and the program spells `dipped[1]` its own way.
    (Read with `code_paste.FOREIGN_ENV` off: the paste is then words, as it was when this case was written.)"""
    from api.services import code_paste
    monkeypatch.setenv(code_paste.FOREIGN_ENV, "off")
    assert output_budget.big_ask(PASTED) and facts.holds_code(PASTED)
    shipped = {"reply": "A marker shows each bought dip and a line shows the base."}
    step = lambda reply, line: f"{reply} {line}"   # noqa: E731
    assert output_budget.next_parts(shipped, {"source": REBUILT}, step, PASTED) == shipped
    monkeypatch.setenv(facts.PROVABLE_ENV, "off")                # as it was: a line of the paste, said to be left out
    said = output_budget.next_parts(shipped, {"source": REBUILT}, step, PASTED)["reply"]
    assert "Not added yet: " in said and "[1]" in said


def test_THE_CASE_a_pasted_study_read_as_another_platforms_script_is_never_cut_into_parts(monkeypatch):
    """With `code_paste.FOREIGN_ENV` on (the default) the same paste is a thinkorswim script: pasted CODE, ported whole,
    never a big ask, so no piece of it is cut at a semicolon at all, even with the named-parts filter off."""
    from api.services import code_paste
    monkeypatch.delenv(code_paste.FOREIGN_ENV, raising=False)
    assert code_paste.kind_of(PASTED) == code_paste.FOREIGN and code_paste.foreign_language(PASTED) == "thinkscript"
    assert output_budget.pasted_code(PASTED) and not output_budget.big_ask(PASTED) and facts.holds_code(PASTED)
    shipped = {"reply": "A marker shows each bought dip and a line shows the base."}
    step = lambda reply, line: f"{reply} {line}"   # noqa: E731
    monkeypatch.setenv(facts.PROVABLE_ENV, "off")                # the filter that spared it before is not what spares it now
    assert output_budget.unbuilt_parts(PASTED, REBUILT) == []
    assert output_budget.next_parts(shipped, {"source": REBUILT}, step, PASTED) == shipped


def test_the_named_parts_alone(monkeypatch):
    assert not facts.holds_code(BIG_ASK) and not facts.holds_code("Plot RSI 14, MACD and OBV; then add a table of gaps.")
    assert facts.holds_code("x = 1;\ny = Average(close, 20);\nplot(y)")
    # a piece that is program text, and one bare word joined by "and" to the piece after it, are never listed
    assert facts.named_parts_only(["dipped[1]", "If width > 0", "turnover"], BIG_ASK) == ["turnover"]
    assert facts.named_parts_only(["stretch", "turnover", "volume surge"], BIG_ASK) == ["turnover", "volume surge"]
    assert facts.named_parts_only(["turnover"], PASTED) == []
    monkeypatch.setenv(facts.BY_NAME_ENV, "off")                 # the owner's switch: nothing is said by name at all
    assert facts.named_parts_only(["turnover"], BIG_ASK) == []


def test_CONTROL_the_writers_own_list_of_later_parts_is_always_said():
    """`later` is the writer's account of what it left for the next turn, never a match of names: said for any ask."""
    step = lambda reply, line: f"{reply} {line}"   # noqa: E731
    out = output_budget.next_parts({"reply": "Built."}, {"source": REBUILT, "later": ["the alert"]}, step, PASTED)
    assert out["reply"] == "Built. Not added yet: the alert." and out["next_step"]["label"] == output_budget.NEXT_PARTS_LABEL


# ═══ 4. the once-a-day sentence: only for a read the program reads ════════════════════════════════════════════════
def _reads(body, data="['EV-FRD-D0', 'EV-FLS-D0']"):
    return ("indicator({ name: 'Report days', pane: 'price', inputs: {}, data: " + data + ", symbols: [], timeframes: [], "
            "outputs: { n: { type: 'value', label: 'Session' } }, compute(bar) { " + body + " } })")


READS_ONE = _reads("return { n: bar.data('EV-FLS-D0') }")
READS_BOTH = _reads("return { n: bar.data('EV-FLS-D0') + bar.data('EV-FRD-D0') }")
READS_BY_NAME = _reads("const ids = ['EV-FLS-D0']; return { n: bar.data(ids[0]) }")


def _note(data_id, plain=False):
    name = dconv.daily_only_names([data_id], FIVE_MIN)[0]
    return dconv.DAILY_ONLY_READ_NOTE.format(name=facts.plain_read_name(name) if plain else name)


def _noted(source, chart=FIVE_MIN):
    return facts.daily_notes_true(dconv.with_daily_only_note("Built.", sjs.declared_data(source), chart), source, chart)


def test_THE_CASE_a_read_declared_and_never_read_is_not_spoken_of(monkeypatch):
    assert _note("EV-FRD-D0").startswith("calendar days since the report, for the")       # what the member was shown
    said = _noted(READS_ONE)
    assert said == "Built. " + _note("EV-FLS-D0", plain=True)
    assert "calendar days" not in said and said.split("Built. ")[1][0].isupper()
    monkeypatch.setenv(facts.DAILY_ENV, "off")
    assert _noted(READS_ONE) == "Built. " + _note("EV-FRD-D0") + " " + _note("EV-FLS-D0")


def test_CONTROL_a_read_the_program_reads_keeps_its_sentence():
    said = _noted(READS_BOTH)
    assert said == "Built. " + _note("EV-FRD-D0", plain=True) + " " + _note("EV-FLS-D0", plain=True)
    assert _note("EV-FRD-D0", plain=True).startswith("Calendar days since the report for the latest earnings report is a once-a-day")
    # an id read through a name cannot be told off the text: every declared read keeps its sentence
    assert _noted(READS_BY_NAME).count(" is a once-a-day figure") == 2
    assert _noted(READS_ONE, DAILY) == "Built."                                            # a daily chart: no note at all


def test_the_read_is_told_off_the_text():
    assert facts.read_in_code(READS_ONE, "EV-FRD-D0") is False and facts.read_in_code(READS_ONE, "EV-FLS-D0") is True
    assert facts.read_in_code(READS_BY_NAME, "EV-FRD-D0") is None
    assert facts.read_in_code(READS_ONE.replace("compute", "// bar.data('EV-FRD-D0')\ncompute"), "EV-FRD-D0") is False


# ═══ 5. a symbol that has none of what the build reads ════════════════════════════════════════════════════════════
UNCHECKED = door_selfcheck_data.UNCHECKED_LINE
INDEX = {"sym": "NDXT", "tf": "5"}
INDEX_LINE = ("I couldn't test this one on your chart's bars. NDXT is an index, and an index has no earnings reports, so "
              "what this builds from them stays empty on this chart: open it on a company's stock to see it draw.")
FUND_REFUSED = ("SPY is a fund, and UCT holds no company figures (earnings reports, filings) for a fund, so this would "
                "draw nothing on SPY. Open a company's stock and ask again.")


@pytest.fixture
def kinds(monkeypatch):
    """The symbol index as a server holds it: SPY a fund, NDXT an index, everything else not known to be either."""
    monkeypatch.setattr(ticker_search_index, "is_fund", lambda sym: str(sym).upper() == "SPY")
    monkeypatch.setattr(index_bars, "is_index", lambda sym: str(sym).upper() == "NDXT")
    monkeypatch.setattr(pine_financial, "held_in_process", lambda: [])


def test_THE_CASE_an_index_has_no_earnings_reports_and_is_told_so(kinds, monkeypatch):
    assert facts.symbol_none_line(UNCHECKED, READS_ONE, INDEX) == INDEX_LINE
    assert reply_claims.DOOR_LINE.search(INDEX_LINE) and words.machine_words(INDEX_LINE) == []
    assert "not ready" not in INDEX_LINE
    monkeypatch.setenv(facts.NONE_ENV, "off")
    assert facts.symbol_none_line(UNCHECKED, READS_ONE, INDEX) == UNCHECKED


def test_CONTROL_not_ready_stays_where_the_door_does_not_know_the_symbol_has_none(kinds):
    assert facts.symbol_none_line(UNCHECKED, READS_ONE, {"sym": "AAPL", "tf": "5"}) == UNCHECKED      # a company
    mixed = _reads("return { n: bar.data('EV-FLS-D0') + bar.data('ADD') }", "['EV-FLS-D0', 'ADD']")
    assert facts.symbol_none_line(UNCHECKED, mixed, INDEX) == UNCHECKED         # it also reads what an index's chart has
    rating = _reads("return { n: bar.data('EV-FRR-D0') }", "['EV-FRR-D0']")
    assert facts.symbol_none_line(UNCHECKED, rating, INDEX) == UNCHECKED        # a read that is no company's report
    other = "On the last 400 5-minute bars, ending 11 Dec, `Session` fired 3 times."
    assert facts.symbol_none_line(other, READS_ONE, INDEX) == other             # a check that ran says its own line
    assert facts.symbol_none_line(None, READS_ONE, INDEX) is None


def test_THE_CASE_a_build_sent_back_for_a_funds_chart_is_refused_in_plain_words(monkeypatch):
    sent_back = sjs.FUND_FINANCIAL_WHY.format(sym="SPY", ids="EV-FLS-D0") + ". Read an economic series instead."
    assert facts.fund_refusal(sent_back, FIVE_MIN) == FUND_REFUSED and words.machine_words(FUND_REFUSED) == []
    # CONTROL: any other last problem, another symbol's, or none keeps the lane's own reason
    assert facts.fund_refusal("compute returns a key the outputs do not declare", FIVE_MIN) is None
    assert facts.fund_refusal(sent_back, {"sym": "AAPL", "tf": "5"}) is None and facts.fund_refusal(None, FIVE_MIN) is None
    monkeypatch.setenv(facts.FUND_ENV, "off")
    assert facts.fund_refusal(sent_back, FIVE_MIN) is None


def _doc(symbol, family, state, points=()):
    field = {"state": state, "points": list(points)}
    return {"symbol": symbol, "state": "ready", "familyState": family,
            "fields": {"UCT_EARNINGS_DAYS_SINCE:D": field, "UCT_LAST_EARNINGS_SESSION:D": field}}


def test_the_figures_in_hand_say_this_symbol_has_none(kinds, monkeypatch):     # the index does not know XYZF
    held = [_doc("XYZF", "none", "none"), _doc("AAPL", "ok", "ok", [{"periodEnd": "2026-10-29", "v": 1}])]
    monkeypatch.setattr(pine_financial, "held_in_process", lambda: held)
    chart = {"sym": "XYZF", "tf": "5"}
    said = facts.symbol_none_line(UNCHECKED, READS_ONE, chart)
    assert said == ("I couldn't test this one on your chart's bars. UCT holds no earnings reports for XYZF (a fund or an "
                    "index has none), so what this builds from them stays empty on this chart: open it on a company's "
                    "stock to see it draw.")
    # CONTROL: no other symbol's earnings are in hand, so the none may be this server's, not this symbol's
    monkeypatch.setattr(pine_financial, "held_in_process", lambda: held[:1])
    assert facts.symbol_none_line(UNCHECKED, READS_ONE, chart) == UNCHECKED
    # CONTROL: a company whose earnings are simply not in yet
    monkeypatch.setattr(pine_financial, "held_in_process", lambda: [_doc("XYZF", "ok", "none"), held[1]])
    assert facts.symbol_none_line(UNCHECKED, READS_ONE, chart) == UNCHECKED
    monkeypatch.setattr(pine_financial, "held_in_process", lambda: [held[1]])   # nothing in hand for it at all
    assert facts.symbol_none_line(UNCHECKED, READS_ONE, chart) == UNCHECKED


# ═══ 6. a daily read on a chart below a day is the last FINISHED day ══════════════════════════════════════════════
def _down_days(extra="", returns="return { v: bar.close }"):
    return ("indicator({ name: 'Down days', pane: 'price', inputs: { n: { type: 'int', default: 10, label: 'Sessions' } }, "
            "data: [], symbols: [], timeframes: ['D'], outputs: { v: { type: 'value', label: 'Close' } }, compute(bar) { "
            "if (!bar.isLast) " + returns + "; const rows = [['Date', 'Sessions ago']]; " + extra +
            "for (let k = 0; k < bar.input.n; k++) { const c = bar.tf('D', 'close', k), p = bar.tf('D', 'close', k + 1); "
            "if (c !== null && p !== null && c < p) rows.push([String(bar.tf('D', 'day', k)), String(k + 1)]) } "
            "bar.table('down', null, rows); " + returns + " } })")


CLAIMED = ("The table lists each down day of the last 10 sessions with how many sessions back it was (1 is today's "
           "session). Today's session is included, so the top row can change until the close. Want an alert on a new one?")
TRUE_NOW = ("The table lists each down day of the last 10 sessions with how many sessions back it was. Want an alert on "
            "a new one? " + facts.CLOSED_DAY_NOTE)


def test_THE_CASE_today_is_not_among_values_read_from_finished_days(monkeypatch):
    assert facts.reads_finished_days_only(_down_days())
    assert facts.with_closed_day_truth(CLAIMED, _down_days(), FIVE_MIN) == TRUE_NOW
    assert reply_claims.DOOR_LINE.search(facts.CLOSED_DAY_NOTE) and words.machine_words(facts.CLOSED_DAY_NOTE) == []
    assert facts.with_closed_day_truth(TRUE_NOW, _down_days(), FIVE_MIN) == TRUE_NOW          # said once
    # the claim in the middle of a sentence stays as written, beside the note
    mid = "It lists the down days and also includes today in the count."
    assert facts.with_closed_day_truth(mid, _down_days(), FIVE_MIN) == f"{mid} {facts.CLOSED_DAY_NOTE}"
    monkeypatch.setenv(facts.CLOSED_ENV, "off")
    assert facts.with_closed_day_truth(CLAIMED, _down_days(), FIVE_MIN) == CLAIMED


@pytest.mark.parametrize("source, chart, reply", [
    (_down_days(), DAILY, CLAIMED),                                             # a daily chart: its last bar IS today
    (_down_days("if (bar.close < bar.tf('D', 'close')) rows.push(['today', '0']); "), FIVE_MIN, CLAIMED),   # it adds today itself
    (_down_days("const day = bar.session.day; "), FIVE_MIN, CLAIMED),           # it reads the chart's own clock
    (_down_days(returns="return { v: bar.close - bar.open }"), FIVE_MIN, CLAIMED),   # it works with today's own bar
    (_down_days(), FIVE_MIN, "It lists each down day of the last 10 sessions. Today's session is included once it closes."),
    (_down_days(), FIVE_MIN, "It lists each down day of the last 10 sessions. Should today's session be included too?"),
    (_down_days(), FIVE_MIN, "It lists each down day of the last 10 sessions. Today's session is not included."),
])
def test_CONTROL_the_sentence_stays_where_it_may_be_true_or_claims_nothing(source, chart, reply):
    assert facts.with_closed_day_truth(reply, source, chart) == reply


# ═══ 7. a part left out by choice is not left out for want of data UCT holds ══════════════════════════════════════
OFFER = "UCT holds the latest daily UCT RS Rating, so that check can be added: ask for it."
ITEM = "the check for an RS rating of 80 or more"
WHY = ", because it is not offered on this chart"
LEFT_OUT = f"Six price checks are scored on each bar. Not included: {ITEM}{WHY}. Want an alert? {OFFER}"
LEFT_OUT_TRUE = f"Six price checks are scored on each bar. Not included: {ITEM}. Want an alert? {OFFER}"


def test_THE_CASE_a_reason_that_denies_data_the_door_says_it_holds_is_taken_off_the_item(monkeypatch):
    assert OFFER == data_catalogue.choice_line([{"ticker": "EV-FRR-D0", "part": "check"}])
    assert facts.reason_true(LEFT_OUT, DAILY) == LEFT_OUT_TRUE
    two = LEFT_OUT.replace("Not included: ", "Not included: an alert on the first pass; ")
    assert facts.reason_true(two, DAILY) == LEFT_OUT_TRUE.replace("Not included: ", "Not included: an alert on the first pass; ")
    r = {"ok": True, "reply": LEFT_OUT, "envelope": {"reply": LEFT_OUT, "ops": []}}
    out = facts.with_reason_true(r, DAILY)
    assert out["reply"] == out["envelope"]["reply"] == LEFT_OUT_TRUE and r["reply"] == LEFT_OUT
    monkeypatch.setenv(facts.REASON_ENV, "off")
    assert facts.reason_true(LEFT_OUT, DAILY) == LEFT_OUT


@pytest.mark.parametrize("reply, chart", [
    (LEFT_OUT.replace(f" {OFFER}", ""), DAILY),                                  # the door did not say it holds it
    (LEFT_OUT, FIVE_MIN),                                                        # a chart the rating is not served on
    (LEFT_OUT, None),                                                            # the chart is not known
    (LEFT_OUT.replace("on this chart", "on intraday charts"), DAILY),            # a reason about a timeframe
    (LEFT_OUT.replace(WHY, ", because volume figures are not offered"), DAILY),  # a reason about something else
    (LEFT_OUT.replace(ITEM, "the breadth filter"), DAILY),                       # another part's reason
    (LEFT_OUT.replace(WHY, ", because you asked for price checks only"), DAILY),  # a reason that denies no data
])
def test_CONTROL_a_reason_the_door_cannot_call_false_stays_as_written(reply, chart):
    assert facts.reason_true(reply, chart) == reply
    assert facts.with_reason_true({"ok": True, "reply": reply}, chart)["reply"] == reply


def test_CONTROL_a_decline_is_never_touched():
    declined = {"ok": False, "reason": LEFT_OUT}
    assert facts.with_reason_true(declined, DAILY) is declined


# ═══ the turn: each rule is on the path a member's reply takes ════════════════════════════════════════════════════
def _turn(conv, model, words, source, reply, chart, not_built=()):  # noqa: F811
    answer = js_writes(source, reply)
    answer.content[0].input["not_built"] = list(not_built)
    model([answer] * 3)
    return conv.converse(words, user_id="u1", view=empty_view(0), chart=chart, admin=True, accepts=ACCEPTS_JS)


def test_THE_TURN_today_is_not_said_to_be_among_finished_days(conv, clean_env, model, lane):  # noqa: F811
    r = _turn(conv, model, "list each down day of the last 10 sessions in a table with how many sessions ago it was",
              _down_days(), CLAIMED, FIVE_MIN)
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    assert facts.CLOSED_DAY_NOTE in r["reply"] and "Today's session is included" not in r["reply"]
    assert "1 is today" not in r["reply"] and r["reply"].rstrip().endswith("?")       # the offer is still last


def test_THE_TURN_CONTROL_the_same_reply_on_a_daily_chart_is_as_written(conv, clean_env, model, lane):  # noqa: F811
    r = _turn(conv, model, "list each down day of the last 10 sessions in a table with how many sessions ago it was",
              _down_days(), CLAIMED, DAILY)
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    assert facts.CLOSED_DAY_NOTE not in r["reply"] and "Today's session is included" in r["reply"]


SESSION_REPLY = "The legend shows the session of the latest earnings report: 1 before the open, 2 after the close."


def test_THE_TURN_the_unread_read_has_no_sentence_and_an_index_is_told_it_has_no_earnings(
        conv, clean_env, model, lane, kinds, monkeypatch):  # noqa: F811
    from api.services import door_self_verify as dsv
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setenv("DOOR_UNFED_RUN", "off")    # the sentence of a check that could not supply the read
    r = _turn(conv, model, "show the session of the latest earnings report in the legend", READS_ONE, SESSION_REPLY, INDEX)
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    assert _note("EV-FLS-D0", plain=True) in r["reply"] and "calendar days" not in r["reply"]
    assert INDEX_LINE in r["reply"] and "not ready" not in r["reply"]


def test_THE_TURN_CONTROL_a_companys_chart_keeps_the_not_ready_line(conv, clean_env, model, lane, kinds, monkeypatch):  # noqa: F811
    from api.services import door_self_verify as dsv
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setenv("DOOR_UNFED_RUN", "off")    # the sentence of a check that could not supply the read
    r = _turn(conv, model, "show the session of the latest earnings report in the legend", READS_ONE, SESSION_REPLY,
              {"sym": "AAPL", "tf": "5"})
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    assert "the data it reads was not ready for the test" in r["reply"] and "is an index" not in r["reply"]


def test_THE_TURN_a_funds_chart_is_refused_with_the_plain_reason(conv, clean_env, model, lane, kinds, monkeypatch):  # noqa: F811
    r = _turn(conv, model, "show the session of the latest earnings report in the legend", READS_ONE, SESSION_REPLY, FIVE_MIN)
    assert r["ok"] is False and r["gate"] == sjs.SHAPE_GATE and r["reason"] == FUND_REFUSED
    monkeypatch.setenv(facts.FUND_ENV, "off")                    # as it was
    r = _turn(conv, model, "show the session of the latest earnings report in the legend", READS_ONE, SESSION_REPLY, FIVE_MIN)
    assert r["ok"] is False and r["reason"] == "the assistant did not return a program the sandbox can run"


def test_THE_TURN_CONTROL_another_shape_failure_keeps_the_lanes_own_reason(conv, clean_env, model, lane, kinds):  # noqa: F811
    r = _turn(conv, model, "show the session of the latest earnings report in the legend", "indicator({ name: 'x' })",
              SESSION_REPLY, FIVE_MIN)
    assert r["ok"] is False and r["reason"] == "the assistant did not return a program the sandbox can run"


TEMPLATE = ("indicator({ name: 'Template', pane: 'own', inputs: {}, outputs: { n: { type: 'histogram', label: 'Rules passed' } }, "
            "compute(bar) { const a = bar.ta.sma('close', 50), b = bar.ta.sma('close', 200); "
            "return { n: (bar.close > a ? 1 : 0) + (a > b ? 1 : 0) } } })")


WORDS = "a table in the corner listing how often each trend check passed in the last 5 years, and the RS rating check"
WRITTEN_REPLY = "A histogram counts how many price checks pass on each bar. The RS rating check is left out."


def test_THE_TURN_the_false_reason_is_gone_beside_the_doors_own_line(conv, clean_env, model, lane):  # noqa: F811
    """The writer leaves the rating check out by choice and gives a false reason in `not_built`: the door adds its own
    "UCT holds ..." line, and the reason that contradicts it is not in the reply a member reads."""
    r = _turn(conv, model, WORDS, TEMPLATE, WRITTEN_REPLY, DAILY, not_built=[ITEM + WHY])
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    assert OFFER in r["reply"] and f"Not included: {ITEM}." in r["reply"] and "not offered" not in r["reply"]
    assert r["envelope"]["reply"] == r["reply"]


def test_THE_TURN_CONTROL_the_switch_off_leaves_the_reason(conv, clean_env, model, lane, monkeypatch):  # noqa: F811
    monkeypatch.setenv(facts.REASON_ENV, "off")
    r = _turn(conv, model, WORDS, TEMPLATE, WRITTEN_REPLY, DAILY, not_built=[ITEM + WHY])
    assert OFFER in r["reply"] and f"Not included: {ITEM}{WHY}." in r["reply"]
