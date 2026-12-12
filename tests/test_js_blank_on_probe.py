"""A LINE THAT IS BLANK ON OUR MADE-UP BARS IS NOT A BROKEN PROGRAM (2026-12-12, the 300 round, state_machine-023: a sound
"drift after an earnings gap" program was refused and the member read "I ran out of time"). The chart's own bars decide."""
from __future__ import annotations

import pytest

from api.services import door_self_verify
from api.services import script_js_conversation as sjs
from tests.test_door_append_only import CHART, door, js_writes  # noqa: F401 -- fixture by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name

HEAD = "indicator({ name: 'Drift', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [], "
EVENT_LINE = HEAD + "outputs: { level: { type: 'step' } }, compute(bar) { return { level: bar.close > 1e9 ? bar.low : null } } })"
EVENT_LABEL = HEAD + "outputs: {}, compute(bar) { if (bar.close > 1e9) bar.label('d', bar.index, bar.low, 'Drift'); return {} } })"
NOTHING = HEAD + "outputs: {}, compute(bar) { return {} } })"
BLANK = "the output `level` has no number on any of UCT's 160 check bars (NaN or nothing everywhere): return a finite number"
NO_DRAWING = "the program declares no output and makes no drawing, so it draws nothing when UCT runs it: return each part"


@pytest.fixture
def turn(door, monkeypatch):  # noqa: F811
    from api.services import definition_concierge
    from api.services.catalyst import cost_guard
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(definition_concierge, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(definition_concierge, "_record_spend", lambda *a, **k: None)

    def go(source, said, findings=(), *more):
        client = door(js_writes(source), *more)
        monkeypatch.setattr(sjs, "program_check", lambda s: (said if s == source else None, None))
        monkeypatch.setattr(door_self_verify, "verify_js", lambda s, *_a, **_k: door_self_verify.Verdict(
            ran=True, findings=list(findings) if s == source else []))
        trace = {}
        return client, sjs.js_turn("mark Drift after an earnings gap up", user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                                   contract_id="uct.authoring.patch/1", trace=trace), trace["js"]
    return go


@pytest.mark.parametrize("source, said", [(EVENT_LINE, BLANK), (EVENT_LABEL, NO_DRAWING)])
def test_THE_FINDING_an_event_our_bars_never_hold_is_not_refused(turn, source, said):
    client, r, trace = turn(source, said)
    assert r["ok"] is True and r["script"]["source"] == source and len(client.calls) == 1 and trace["blank_on_probe"] is True


def test_blank_on_the_members_own_bars_is_sent_back_once_and_ships_if_no_better_one_comes(turn):
    empty = door_self_verify.Finding("plots-empty", "level", "`level` has no value on any bar")
    client, r, _ = turn(EVENT_LINE, BLANK, (empty,), js_writes("var broken = 1"))
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["source"] == EVENT_LINE


def test_CONTROL_a_program_that_can_never_draw_is_still_turned_down(turn):
    client, r, trace = turn(NOTHING, NO_DRAWING, (), js_writes(NOTHING))
    assert r["ok"] is False and r["gate"] == sjs.SHAPE_GATE and "blank_on_probe" not in trace


@pytest.mark.parametrize("said", ["the program stops with an error when UCT runs it: x", "an output breaks when UCT runs it: x",
                                  "the program does not compile: x", None])
def test_CONTROL_every_other_finding_stands(said):
    assert sjs.blank_on_probe(said, EVENT_LABEL) is False


def test_the_real_check_says_the_words_this_reads():
    if not __import__("api.services.script_server_lane", fromlist=["x"]).available():
        pytest.skip("no sandbox here")
    for source in (EVENT_LINE, EVENT_LABEL):
        assert sjs.blank_on_probe(sjs.program_check(source)[0], source)
    assert not sjs.blank_on_probe(sjs.program_check(NOTHING)[0], NOTHING)
