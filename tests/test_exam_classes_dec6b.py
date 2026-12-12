"""2026-12-06 exam failure classes, second half, reproduced with our OWN asks (the sealed set is never read).

F. a date the member SETS ("a start date I can pick") is built as settings, never asked for in words.
K. an edit of a script keeps the other-symbol read the script already held (it passed one turn earlier).
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from tests import test_ai_edit_script_indicators as ew
from tests.test_ai_edit_script_indicators import lane  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


def _clarify(*texts):
    return {"disposition": "clarify", "ops": [], "questions": [{"id": f"q{i}", "text": t} for i, t in enumerate(texts)]}


# ── F ────────────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("ask", ["Anchored VWAP from a start date I can pick",
                                 "Plot the percent change since a date I choose in the settings",
                                 "anchored vwap with a date setting for the anchor",
                                 "highest high since a date I can change"])
def test_F_a_date_the_member_sets_is_never_asked_for(ask):
    with pytest.raises(dc._Refused) as e:
        dc.check_date_setting_asked(_clarify("Which date should it start from? Give the day, month and year."), ask)
    assert e.value.gate == "envelope:date-setting-asked"
    assert "Start year" in e.value.detail


@pytest.mark.parametrize("ask,env", [
    ("Anchored VWAP from a date", _clarify("Which date should it start from?")),            # no setting asked
    ("Anchored VWAP from a start date I can pick", _clarify("Which price: close or hlc3?")),  # another question
    ("Anchored VWAP from a start date I can pick", {"disposition": "change", "ops": []})])   # a build
def test_F_CONTROL_other_questions_and_builds_stand(ask, env):
    dc.check_date_setting_asked(env, ask)


# ── K ────────────────────────────────────────────────────────────────────────────────────────────────────────────
SPY_RSI = ('//@version=5\nindicator("SPY Daily RSI", overlay=false)\nsym = input.string("SPY", "Symbol")\n'
           'len = input.int(14, "RSI length")\ndailyRsi = request.security(sym, "D", ta.rsi(close, len))\n'
           'plot(dailyRsi, "SPY daily RSI", color=color.purple)')
SPY_RSI_LINES = SPY_RSI + '\nhline(70, "Upper")\nhline(30, "Lower")'
QQQ_RSI_LINES = SPY_RSI_LINES.replace('dailyRsi = request', 'q = request.security("QQQ", "D", close)\ndailyRsi = request')


def test_K_an_edit_keeps_the_read_its_script_already_held(conv, clean_env, model, lane):
    client = model([ew.writes(SPY_RSI_LINES, reply="Added 70 and 30 lines.", name="SPY Daily RSI")])
    r = ew.ask(conv, "add a 70 and 30 line", script={"lane": "pine", "source": SPY_RSI, "name": "SPY Daily RSI"})
    assert len(client.calls) == 1, [c["messages"][-1]["content"] for c in client.calls[1:]]
    assert r["ok"] is True and "request.security(sym" in r["script"]["pine"]


def test_K_CONTROL_a_read_the_edit_introduced_is_still_sent_back(conv, clean_env, model, lane):
    client = model([ew.writes(QQQ_RSI_LINES, reply="Added lines.", name="SPY Daily RSI"),
                    ew.writes(SPY_RSI_LINES, reply="Added 70 and 30 lines.", name="SPY Daily RSI")])
    r = ew.ask(conv, "add a 70 and 30 line", script={"lane": "pine", "source": SPY_RSI, "name": "SPY Daily RSI"})
    assert len(client.calls) == 2 and "QQQ" in str(client.calls[1]["messages"][-1]["content"])
    assert r["ok"] is True


# ── J ────────────────────────────────────────────────────────────────────────────────────────────────────────────
def _range_js(outputs):
    return ("indicator({ name: 'Range %', pane: 'own', inputs: { length: { type: 'int', default: 20 } },\n"
            f"  outputs: {{ {outputs} }},\n  compute(bar) {{ return {{ r: bar.high - bar.low, up: bar.close > bar.open }} }} }})")


def test_J_a_style_the_chart_does_not_draw_is_said_in_the_edit_reply(conv, clean_env, model, lane):
    wavy = ew.RANGE_JS.replace("outputs: { r: {} }", "outputs: { r: { color: '#7e57c2', style: 'wavy' } }")
    model([ew.writes_js(wavy, reply="The range line is now purple and wavy.")])
    r = ew.ask(conv, "make the line wavy and purple", script=ew.CARRIED_JS, accepts=ew.ACCEPTS_JS)
    assert r["ok"] is True and r["turn"] == "js" and r["script"]["source"] == wavy
    assert "The r line is drawn solid, not wavy" in r["reply"]


def test_J_a_marker_shape_the_chart_does_not_draw_is_said():
    from api.services import script_js_conversation as sjs
    said = sjs.undrawn_styles(_range_js("up: { type: 'marker', shape: 'star', position: 'below' }"))
    assert said and "drawn as arrows, not star" in said[0]


@pytest.mark.parametrize("outputs", ["r: { type: 'line', label: 'Range', style: 'solid' }",
                                     "r: { type: 'line', label: 'Range' }, up: { type: 'marker', shape: 'circle' }"])
def test_J_CONTROL_a_drawn_style_says_nothing(outputs):
    from api.services import script_js_conversation as sjs
    assert sjs.undrawn_styles(_range_js(outputs)) == []


# ── I ────────────────────────────────────────────────────────────────────────────────────────────────────────────
WHAT_IT_DOES = "It joins each 5% swing high to the next swing low. Nothing in the script changed."
REPAINTS = "It joins each 5% swing. It repaints: the last leg moves until the next 5% turn confirms it."


def test_I_an_explain_turn_that_skipped_the_repaint_question_is_sent_back(conv, clean_env, model, lane):
    client = model([ew.writes(None, disposition="answer", reply=WHAT_IT_DOES),
                    ew.writes(None, disposition="answer", reply=REPAINTS)])
    r = ew.ask(conv, "explain what this does and whether it repaints", script=ew.CARRIED)
    assert len(client.calls) == 2
    assert "[script:explain]" in str(client.calls[1]["messages"][-1]["content"])
    assert "repaints" in r["reply"] and "script" not in r


def test_I_CONTROL_an_explain_turn_with_no_repaint_question_is_one_call(conv, clean_env, model, lane):
    client = model([ew.writes(None, disposition="answer", reply=WHAT_IT_DOES)])
    ew.ask(conv, "explain what this does", script=ew.CARRIED)
    assert len(client.calls) == 1


# ── E ────────────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("ask", ["Plot the 6M high as a line", "Mark the 12M high and low", "Plot the 1M high"])
def test_E_a_capital_M_is_months_never_a_minute_chart(ask):
    from api.services import conversation_preflight as cp
    assert cp.check(ask, {"sym": "AAPL", "tf": "D"}) is None


@pytest.mark.parametrize("ask", ["plot RSI on 5m bars", "use the 5m high", "use 15 min bars", "plot the 5 minute high"])
def test_E_minutes_reach_the_model_too(ask):
    # ⭐⭐ (2026-12-11, lane L) was a CONTROL pinning the word-matched lower-timeframe refusal (the bug)
    from api.services import conversation_preflight as cp
    assert cp.check(ask, {"sym": "AAPL", "tf": "D"}) is None


# 2026-12-07 diag 262168a: a bare lowercase m is ambiguous (months or minutes); only words that say minutes refuse
@pytest.mark.parametrize("ask", ["Plot the 6m high as a line", "mark the 3m low and the 12m high", "plot the 6m rsi"])
def test_E_a_bare_lowercase_m_goes_to_the_model(ask):
    from api.services import conversation_preflight as cp
    assert cp.check(ask, {"sym": "AAPL", "tf": "D"}) is None


# ── A ────────────────────────────────────────────────────────────────────────────────────────────────────────────
EMA_WITH_QQQ = ('//@version=5\nindicator("EMA 20", overlay=true)\nq = request.security("QQQ", "D", close)\n'
                'plot(ta.ema(close, 20), "EMA 20")\nplot(q, "QQQ", display=display.none)')
EMA_ONLY = '//@version=5\nindicator("EMA 20", overlay=true)\nplot(ta.ema(close, 20), "EMA 20")'


def test_A_a_hint_repair_that_would_run_the_turn_long_is_not_started(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setattr(dc, "soft_repair_fits", lambda last_call_s: False)
    client = model([ew.writes(EMA_WITH_QQQ, reply="The 20 EMA.", name="EMA 20"),
                    ew.writes(EMA_ONLY, reply="The 20 EMA.", name="EMA 20")])
    r = ew.ask(conv, "write a pine script that plots the 20 EMA")
    assert len(client.calls) == 1 and r["ok"] is True and "QQQ" in r["script"]["pine"]


def test_A_CONTROL_with_room_the_unasked_read_is_still_repaired(conv, clean_env, model, lane):
    client = model([ew.writes(EMA_WITH_QQQ, reply="The 20 EMA.", name="EMA 20"),
                    ew.writes(EMA_ONLY, reply="The 20 EMA.", name="EMA 20")])
    r = ew.ask(conv, "write a pine script that plots the 20 EMA")
    assert len(client.calls) == 2 and r["script"]["pine"] == EMA_ONLY


def test_A_the_budget_is_the_turn_so_far_plus_one_more_call_like_the_last(monkeypatch):
    import time
    started = time.monotonic() - 5.0                   # 5 s into a bounded turn
    token = dc._TURN_DEADLINE.set(started + dc.TURN_CEILING_S)
    try:
        assert dc.soft_repair_fits(30.0) is True        # ~35 s: inside 45
        assert dc.soft_repair_fits(42.0) is False       # ~47 s: past it
    finally:
        dc._TURN_DEADLINE.reset(token)
