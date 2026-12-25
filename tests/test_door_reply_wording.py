"""A REPLY WHOSE ONLY FAULT IS ITS WORDING IS FIXED BY THE REPLY CHECK, NOT BY REWRITING THE PROGRAM (2026-12-25).

`door_reply_wording`: a clean draft (its self-check ran and found nothing) whose reply contradicts its program keeps its
program; the flagged sentences go to the reply check. A draft with a code finding still gets the writer's one repair.
And "a background shades every bar" is no claim about the candles when the program declares a background.
DOOR_REPLY_WORDING_TO_CHECK=off is today's path. The programs and replies below are written for this file.
"""
from __future__ import annotations

import datetime as dt
from types import SimpleNamespace

import pytest

from api.services import door_reply_wording as wording
from api.services import door_self_verify as dsv
from api.services import script_js_conversation as sjs
from api.services import script_reply as sr
from api.services import script_server_lane as ssl

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
CHART = {"sym": "NVDA", "tf": "D"}

SHADED = """indicator({ name: 'Warm days', pane: 'price', inputs: {},
  outputs: { warm: { type: 'background', label: 'Warm', color: '#26a69a22' },
             dot: { type: 'marker', label: 'Turn', position: 'below' } },
  compute(bar) { return { warm: bar.index % 4 === 1 ? '#26a69a22' : null, dot: bar.index % 15 === 3 } } })"""
DOTS = """indicator({ name: 'Dots', pane: 'price', inputs: {},
  outputs: { dot: { type: 'marker', label: 'Turn', position: 'below' } },
  compute(bar) { return { dot: bar.index % 15 === 3 } } })"""
NEVER = DOTS.replace("bar.index % 15 === 3", "bar.close > 1e9")

TRUE_SHADE = "A teal background shades every bar where the day runs warm, and a dot marks each turn."
FALSE_PANE = "A histogram in its own pane shows the turns, and a dot marks each turn."
CHECKED = "A dot under the candle marks each turn, drawn on the price chart."


def _days(n=120):
    d0 = dt.date(2025, 4, 1)
    out = []
    for i in range(n):
        c = 120 + (i % 6) - 3
        d = d0 + dt.timedelta(days=i)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 3e7})
    return out


@pytest.fixture
def model(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    seen = {"messages": [], "answers": [], "checks": []}

    def fake(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_w")
        return SimpleNamespace(content=[block], usage=SimpleNamespace(
            input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)), 10, 20

    def check(message, code, draft, lane, **kw):
        seen["checks"].append({"draft": draft, "notes": kw.get("notes", "")})
        return {"reply": CHECKED if sr.reply_check_on() else "", "usd": 0.0, "input": 0, "output": 0}
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(sr, "checked_reply", check)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: _days())
    monkeypatch.setenv(sr.REPLY_CHECK_ENV, "on")
    monkeypatch.delenv(wording.ENV, raising=False)
    return seen


def turn(trace=None, message="mark the turns on the chart"):
    trace = trace if trace is not None else {}
    r = sjs.js_turn(message, user_id="u3", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1", trace=trace)
    return r, trace


def built(source, reply):
    return {"disposition": "script", "name": "Turns", "source": source, "reply": reply}


# ------------------------------------------------------------------------------------------------- the background shade

def test_a_background_shading_every_bar_is_no_candle_claim_when_the_program_declares_one(monkeypatch):
    monkeypatch.delenv(wording.ENV, raising=False)
    assert sjs.reply_fidelity_problems(TRUE_SHADE, SHADED) == []
    # CONTROLS: no background declared; the candles named; a second, real candle claim after the shade; the switch off
    candles = lambda reply, source: any("colours no candle" in p["why"]                 # noqa: E731
                                        for p in sjs.reply_fidelity_problems(reply, source))
    assert candles(TRUE_SHADE, DOTS)
    assert candles("A teal background shades every candle where the day runs warm.", SHADED)
    assert candles("A background shades every bar and the candles are tinted green.", SHADED)
    assert candles("It shades every bar where the day runs warm.", SHADED)   # no background named
    monkeypatch.setenv(wording.ENV, "off")
    assert candles(TRUE_SHADE, SHADED)


@quickjs
def test_THE_TURN_a_true_background_sentence_costs_no_repair(model):
    model["answers"] += [built(SHADED, TRUE_SHADE)]
    r, trace = turn()
    assert r["ok"] and len(model["messages"]) == 1 and r["script"]["source"] == SHADED
    assert "reply_fidelity" not in trace["js"] and wording.ROUTE not in trace["js"]


# ------------------------------------------------------------------------------------------------- the wording fault

@quickjs
def test_THE_TURN_a_clean_draft_with_a_wrong_sentence_keeps_its_program_and_the_check_is_told(model):
    model["answers"] += [built(DOTS, FALSE_PANE)]
    r, trace = turn()
    assert r["ok"] and len(model["messages"]) == 1                       # no writer repair
    assert r["script"]["source"] == DOTS
    assert trace["js"][wording.ROUTE] is True and "reply_fidelity" not in trace["js"]
    assert len(model["checks"]) == 1 and model["checks"][0]["draft"].startswith("A histogram")
    notes = model["checks"][0]["notes"]
    assert "A histogram in its own pane shows the turns" in notes and "in no pane of its own" in notes
    assert "histogram" not in r["reply"].lower()


@quickjs
def test_CONTROL_a_draft_with_a_code_finding_still_gets_the_writers_repair(model):
    model["answers"] += [built(NEVER, FALSE_PANE), built(DOTS, CHECKED)]
    r, trace = turn()
    assert len(model["messages"]) == 2 and trace["js"]["reply_fidelity"] is True
    sent = model["messages"][1][-1]["content"][0]["content"]
    assert sent.startswith("[js:reply-fidelity]") and "ALSO" in sent
    assert wording.ROUTE not in trace["js"]


@pytest.mark.parametrize("env", [(wording.ENV, "off"), (sr.REPLY_CHECK_ENV, "off")])
@quickjs
def test_CONTROL_with_either_switch_off_the_writer_repairs_the_wording_as_before(model, monkeypatch, env):
    monkeypatch.setenv(*env)
    model["answers"] += [built(DOTS, FALSE_PANE), built(DOTS, CHECKED)]
    r, trace = turn()
    assert len(model["messages"]) == 2 and trace["js"]["reply_fidelity"] is True
    assert model["messages"][1][-1]["content"][0]["content"].startswith("[js:reply-fidelity]")
    assert all(not c["notes"] for c in model["checks"])


@quickjs
def test_CONTROL_a_draft_whose_check_did_not_run_gets_the_writers_repair(model, monkeypatch):
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: dsv.Verdict(skipped="ceiling"))
    model["answers"] += [built(DOTS, FALSE_PANE), built(DOTS, CHECKED)]
    _r, trace = turn()
    assert len(model["messages"]) == 2 and trace["js"]["reply_fidelity"] is True


def test_the_routes_name_the_new_step():
    from api.services import definition_conversation as dc
    assert wording.ROUTE in dc.JS_STEP_FLAGS
    assert dc.routes_of({"js": {wording.ROUTE: True}}) == f"js:{wording.ROUTE}"


# ------------------------------------------------------------------------------------------------- the reply check's request

def test_the_check_is_told_the_flagged_sentences_after_the_draft_and_nothing_without_them():
    notes = wording.notes_block([{"sentence": "A histogram counts the turns.", "why": "declares no histogram output"}])
    assert notes.startswith("A rule check flagged") and '"A histogram counts the turns.": the program declares no histogram output.' in notes
    body = sr._check_request("ask", "code()", "draft words", None, "js", notes)[0]["content"]
    assert body.index("<draft>") < body.index("A rule check flagged")
    plain = sr._check_request("ask", "code()", "draft words", None, "js")[0]["content"]
    assert "rule check" not in plain and plain == sr._check_request("ask", "code()", "draft words", None, "js", "")[0]["content"]
    assert wording.notes_block([]) == "" and wording.notes_block([{"sentence": "", "why": "x"}]) == ""
    assert len(wording.notes_block([{"sentence": f"S{i}.", "why": "w"} for i in range(9)]).splitlines()) == 1 + wording.NOTES_MAX
