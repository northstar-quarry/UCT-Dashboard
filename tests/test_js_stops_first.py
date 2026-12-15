"""(2026-12-15, failure map class 2: 64 failing shortfalls in 14 ideas, e.g. "the reply describes a full envelope, markers
and oscillator, but the member's chart draws nothing") A build that stops on the chart's own bars is said so FIRST; the
description after it is what the build is meant to draw, never a picture the member is told is there."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import script_js_conversation as sjs
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl
from api.services.catalyst import cost_guard
from api.services import definition_concierge as dc

SRC = ("indicator({ name: 'Floor', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [],\n"
       "  outputs: { f: { type: 'line', label: 'Floor', color: '#ff9800' } }, compute(bar) { return { f: bar.close } } })")
REPLY = "An orange line on the candles marks the floor."


def _msg(answer):
    block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=1, output_tokens=1,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


@pytest.fixture
def turn(monkeypatch):
    def run(stops: bool):
        answers = [{"disposition": "script", "source": SRC, "reply": REPLY}] * 3
        monkeypatch.setattr(sjs, "_call_model", lambda m: (_msg(answers.pop(0)), 1, 1))
        monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
        monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.0)
        monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
        monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
        monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)

        def verify(source, message, chart, bars=None):
            v = dsv.Verdict()
            v.ran = True
            if stops:
                v.findings = [dsv.Finding("runtime-error", "", "it stops with an error on these bars (a mistake)")]
            return v
        monkeypatch.setattr(dsv, "verify_js", verify)
        return sjs.js_turn("an orange floor line", user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0,
                           calls=[], revision=0, contract_id="uct.authoring.patch/1")
    return run


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_THE_TURN_a_build_that_stops_says_so_first(turn):
    r = turn(True)
    assert r["reply"].startswith(sjs.STOPS_LEAD), r["reply"]
    assert sjs.STOPS_INTENT in r["reply"] and "orange line" in r["reply"]


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_CONTROL_a_build_that_draws_keeps_its_reply(turn):
    r = turn(False)
    assert not r["reply"].startswith(sjs.STOPS_LEAD) and r["reply"].startswith("An orange line")


def test_the_lead_replaces_the_checks_tail_line():
    out = sjs.stops_first("An orange line. UCT's check: it stops.", "UCT's check: it stops.")
    assert out == f"{sjs.STOPS_LEAD} {sjs.STOPS_INTENT} An orange line."
    assert sjs.stops_first("", None) == sjs.STOPS_LEAD
