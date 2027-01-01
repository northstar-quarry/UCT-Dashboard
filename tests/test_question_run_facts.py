"""⭐⭐ (2026-12-19, dev asks M034, M036) A QUESTION ABOUT THE WORKING BUILD IS ANSWERED FROM ITS RUN: the working program is
run once on held bars and the run's facts ride beside the request (`script_js_conversation.run_facts_block`)."""
from __future__ import annotations

import types

import pytest

from api.services import door_self_verify as dsv
from api.services import script_js_conversation as sjc

PRIOR = {"name": "ADR", "source": "indicator({ name: 'ADR' })"}
CHART = {"symbol": "AAPL", "timeframe": "D"}
FACTS = {"sym": "AAPL", "tf": "D", "bars": 2500, "from": "2016-12-01", "to": "2026-12-03", "lines": 2,
         "events": [{"key": "ftd", "label": "Follow-through day", "count": 14, "on": 14, "last": "24 Apr 2025", "back": 412},
                    {"key": "x", "label": "Cancel", "count": 0, "on": 0, "last": None}],
         "last_values": [{"label": "ADR %", "value": 3.2149}, {"label": "ADR $", "value": 6.88, "on": "2026-12-01"}],
         "last_on": "2026-12-03"}
QUESTION = "what is it right now?"


@pytest.mark.parametrize("words", [
    QUESTION, "why didn't it fire last week?", "What counts as rising here", "does it repaint", "is it above 3",
    "tell me when it last fired", "can you explain why it is flat", "explain the red line", "and the last signal?",
])
def test_a_question_about_the_build_is_one(words):
    assert sjc.question_about_build(words, PRIOR) is True


@pytest.mark.parametrize("words", [
    "make it red", "change the length to 20?", "can you make it red?", "could you please add a 50 sma", "Please add a 50 sma",
    "do it in blue", "set length 10", "thicker line", "how about making it red?", "what if you use the 21 ema", "", None,
])
def test_an_edit_is_not_a_question(words):
    assert sjc.question_about_build(words, PRIOR) is False


@pytest.mark.parametrize("prior", [None, {}, {"name": "x"}, {"source": "  "}, {"source": 3}, "indicator({})"])
def test_no_working_program_no_question_about_it(prior):
    assert sjc.question_about_build(QUESTION, prior) is False


def test_the_facts_read_as_plain_lines():
    assert dsv.run_facts_text(FACTS) == (
        "Checked on AAPL daily, 2,500 bars from 1 Dec 2016 to 3 Dec 2026.\n"
        "Last values: ADR % 3.21; ADR $ 6.88 (on 1 Dec 2026).\n"
        "Signals: Follow-through day 14 times, newest 24 Apr 2025 (412 bars back); Cancel has not fired.")


def test_a_line_with_nothing_to_say_is_left_out_and_no_run_says_nothing():
    assert dsv.run_facts_text({"sym": "AAPL", "tf": "D", "bars": 260, "to": "2026-12-03", "events": []}) == (
        "Checked on AAPL daily, 260 bars to 3 Dec 2026.")
    assert dsv.run_facts_text({**FACTS, "events": [], "last_values": [], "results": [["Trades", "44"], ["Win rate", "52%"]]}
                              ).endswith("\nTable: Trades 44; Win rate 52%.")
    for none in ({}, None, {"events": FACTS["events"]}, "x"):
        assert dsv.run_facts_text(none) == ""


def test_the_newest_value_of_each_plotted_output():
    bars = [{"t": 20261201 + i} for i in range(3)]
    meta = {"outputs": {"a": {"type": "line", "label": "A"}, "sig": {"type": "marker", "label": "Signal"},
                        "c": {"label": "C"}, "h": {"type": "line", "hidden": True}, "e": {"type": "line"}}}
    cols = {"a": [1, 2, 3.123456789], "sig": [1, 1, 1], "c": [5, None, float("nan")], "h": [1, 1, 1], "e": [None] * 3}
    assert dsv.last_values(meta, cols, bars) == {
        "last_values": [{"label": "A", "value": 3.12346}, {"label": "C", "value": 5.0, "on": "2026-12-01"}],
        "last_on": "2026-12-03"}
    assert dsv.last_values(meta, {}, bars) == {} and dsv.last_values(None, None, []) == {}
    many = {"outputs": {f"o{i}": {"type": "line"} for i in range(20)}}
    assert len(dsv.last_values(many, {f"o{i}": [1.0, 2.0, 3.0] for i in range(20)}, bars)["last_values"]) == dsv.LAST_VALUES_MAX


def _verdict(ran=True, facts=FACTS):
    return types.SimpleNamespace(ran=ran, facts=facts)


def test_a_question_turn_carries_the_run_once_and_an_edit_never_does(monkeypatch):
    runs = []
    monkeypatch.setattr(dsv, "verify_js", lambda source, message, chart: runs.append((source, chart)) or _verdict())
    monkeypatch.delenv(sjc.RUN_FACTS_ENV, raising=False)
    block = sjc.run_facts_block(QUESTION, PRIOR, CHART)
    assert runs == [(PRIOR["source"], CHART)]
    assert block == "\n\n<run_facts>\n" + dsv.run_facts_text(FACTS) + "\n</run_facts> " + sjc.RUN_FACTS_NOTE
    said = sjc._messages(QUESTION, CHART, None, prior=PRIOR, run_facts=block)[0]["content"]
    assert block in said and said.index("<current_script>") < said.index("<run_facts>")
    assert sjc._messages(QUESTION, CHART, None, prior=PRIOR)[0]["content"] == said.replace(block, "")
    # an edit, a first build and the switch: no run, no block
    del runs[:]
    assert sjc.run_facts_block("make it red", PRIOR, CHART) == ""
    assert sjc.run_facts_block(QUESTION, None, CHART) == ""
    for off in ("0", "false", "off", "no", "OFF"):
        monkeypatch.setenv(sjc.RUN_FACTS_ENV, off)
        assert sjc.run_facts_block(QUESTION, PRIOR, CHART) == ""
    assert runs == []


def test_a_run_that_did_not_happen_says_nothing(monkeypatch):
    monkeypatch.delenv(sjc.RUN_FACTS_ENV, raising=False)
    monkeypatch.setattr(dsv, "verify_js", lambda *a: _verdict(ran=False, facts={}))
    assert sjc.run_facts_block(QUESTION, PRIOR, CHART) == ""
    monkeypatch.setattr(dsv, "verify_js", lambda *a: _verdict(facts={}))
    assert sjc.run_facts_block(QUESTION, PRIOR, CHART) == ""
    monkeypatch.setattr(dsv, "verify_js", lambda *a: 1 / 0)
    assert sjc.run_facts_block(QUESTION, PRIOR, CHART) == ""


_REAL_MESSAGES = sjc._messages


def _turn(monkeypatch, words, prior, **kw):
    """`js_turn` up to its first prompt: what `_messages` was handed, and the turn's trace."""
    seen = {}

    def messages(*a, **k):
        seen["run_facts"] = k.get("run_facts", "")
        seen["said"] = _REAL_MESSAGES(*a, **k)[0]["content"]
        raise RuntimeError("stop before the model call")
    monkeypatch.setattr(sjc, "_messages", messages)
    monkeypatch.setattr(sjc.dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(sjc, "_call_model", lambda *_a, **_k: pytest.fail("no model call in this test"))
    trace = {}
    try:
        sjc.js_turn(words, user_id=1, chart=CHART, cap_usd=1.0, calls=[], revision=1, contract_id="c", trace=trace,
                    prior=prior, **kw)
    except RuntimeError:
        pass
    return seen, trace


def test_the_turn_hands_the_prompt_the_run_on_a_question_only(monkeypatch):
    runs = []
    monkeypatch.setattr(dsv, "verify_js", lambda *a: runs.append(a) or _verdict())
    monkeypatch.delenv(sjc.RUN_FACTS_ENV, raising=False)
    seen, trace = _turn(monkeypatch, QUESTION, PRIOR)
    assert "<run_facts>\nChecked on AAPL daily, 2,500 bars" in seen["said"] and trace["js"].get("run_facts") is True
    assert len(runs) == 1
    for words, prior, kw in (("make it red", PRIOR, {}), (QUESTION, None, {}),
                             (QUESTION, PRIOR, {"refused": {"round": 1, "source": "x", "errors": ["e"]}})):
        seen, trace = _turn(monkeypatch, words, prior, **kw)
        assert "<run_facts>" not in seen["said"] and "run_facts" not in trace["js"]
    monkeypatch.setenv(sjc.RUN_FACTS_ENV, "off")
    seen, trace = _turn(monkeypatch, QUESTION, PRIOR)
    assert "<run_facts>" not in seen["said"] and "run_facts" not in trace["js"]
    assert len(runs) == 1


def test_a_total_is_always_told_with_the_bars_it_covers():
    """(2027-01-01) "it closed 7 trades, all losers" stood beside the member's own table of 58."""
    from api.services import script_js_conversation as sjs
    assert "exactly the bars named on the first line" in sjs.RUN_FACTS_NOTE
    assert "its totals can differ" in sjs.RUN_FACTS_NOTE
