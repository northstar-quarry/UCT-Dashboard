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
NO_DRAWING = sjs.NO_OUTPUT_PROBLEM
#: (2026-12-12) a table-only build: it draws, and declares no output, so the chart refuses it (`defSchema.js`: no plot)
TABLE_ONLY = HEAD + "outputs: {}, compute(bar) { if (bar.isLast) bar.table('t', 'top_right', [['ATR', '1.2']]); return {} } })"
TABLE_AND_VALUE = HEAD + ("outputs: { v: { type: 'value' } }, compute(bar) { if (bar.isLast) bar.table('t', 'top_right', "
                          "[['ATR', '1.2']]); return { v: bar.close } } })")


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


@pytest.mark.parametrize("source, said", [(EVENT_LINE, BLANK)])
def test_THE_FINDING_an_event_our_bars_never_hold_is_not_refused(turn, source, said):
    client, r, trace = turn(source, said)
    assert r["ok"] is True and r["script"]["source"] == source and len(client.calls) == 1 and trace["blank_on_probe"] is True


def test_blank_on_the_members_own_bars_is_sent_back_once_and_ships_if_no_better_one_comes(turn):
    empty = door_self_verify.Finding("plots-empty", "level", "`level` has no value on any bar")
    client, r, _ = turn(EVENT_LINE, BLANK, (empty,), js_writes("var broken = 1"))
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["source"] == EVENT_LINE


@pytest.mark.parametrize("source", [NOTHING, EVENT_LABEL, TABLE_ONLY])
def test_CONTROL_a_program_with_no_output_is_never_shipped_as_written(turn, source):
    """⛔ (2026-12-12) drawing calls or not: the chart refuses a script document with no output, so the door never ships one.
    (2026-12-13, #5197) it is mended (`mend_no_output`: one declared value output) or turned down, never let through as is."""
    client, r, trace = turn(source, NO_DRAWING, (), js_writes(source))
    assert "blank_on_probe" not in trace
    if r["ok"]:
        assert r["script"]["source"] != source and "outputs: {}" not in r["script"]["source"]
    else:
        assert r["gate"] == sjs.SHAPE_GATE


@pytest.mark.parametrize("said", ["the program stops with an error when UCT runs it: x", "an output breaks when UCT runs it: x",
                                  "the program does not compile: x", None, sjs.NO_OUTPUT_PROBLEM])
def test_CONTROL_every_other_finding_stands(said):
    assert sjs.blank_on_probe(said, EVENT_LABEL) is False


def test_the_real_check_says_the_words_this_reads():
    if not __import__("api.services.script_server_lane", fromlist=["x"]).available():
        pytest.skip("no sandbox here")
    assert sjs.blank_on_probe(sjs.program_check(EVENT_LINE)[0], EVENT_LINE)
    for source in (NOTHING, EVENT_LABEL):
        assert not sjs.blank_on_probe(sjs.program_check(source)[0], source)


def test_THE_TABLE_ONLY_BUILD_the_door_turns_down_what_the_chart_refuses():
    """(2026-12-12, the 100-idea round) a table-only program passed the door's run (it draws), and the chart refused the
    build: `defSchema.js` "a definition must declare at least one plot or one event". The door now says why and repairs."""
    if not __import__("api.services.script_server_lane", fromlist=["x"]).available():
        pytest.skip("no sandbox here")
    problem = sjs.program_check(TABLE_ONLY)[0]
    assert problem and problem.startswith(sjs.NO_OUTPUT_PROBLEM) and not sjs.blank_on_probe(problem, TABLE_ONLY)
    assert sjs.program_check(TABLE_AND_VALUE)[0] is None                 # CONTROL: the repair it asks for passes


def test_THE_TABLE_ONLY_RULE_a_drawing_with_no_output_is_a_problem_as_on_the_chart():
    """The same rule without the sandbox: what the run of a table-only program reports (one drawing, no output)."""
    assert sjs.output_problem({"outputs": {}}, {}, 1, 160).startswith(sjs.NO_OUTPUT_PROBLEM)
    assert sjs.output_problem({"outputs": {}}, {}, 0, 160) == sjs.NO_OUTPUT_PROBLEM
    assert sjs.output_problem({"outputs": {"v": {"type": "value"}}}, {"v": [1.0] * 160}, 1, 160) is None   # CONTROL
