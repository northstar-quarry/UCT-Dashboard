"""(2026-12-21, shortfall triage theme 1) THE PINE LANE'S HALF OF TWO SELF-CHECK RULES THE JAVASCRIPT LANE HAS.

1. A plot with no value, or a shape that never fired, on the whole history read is repaired whenever a call fits the
   turn, not only inside the hint budget (`door_pine_silence.repair_wanted`).
2. An `alertcondition` is counted on the chart's longer history and said under its own title, or said not to have fired
   (`door_pine_silence.counted`): the engine's run holds no column of it, so the check line never named it."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import door_pine_silence as dps
from api.services import door_self_verify as dsv
from tests.test_door_verify_lanes import (  # noqa: F401  (pytest fixtures, imported by name)
    engine, pine_model, _bars, _ok, _pine_turn, FIRES_PINE, NEVER_PINE, SOMETIMES, N, CHART)

UP, DOWN = "VI+ crosses above VI-", "VI- crosses above VI+"
VORTEX = ('//@version=5\nindicator("My Vortex")\nlen = input.int(14, "Length")\n'
          'vp = ta.sma(high - low[1], len)\nvm = ta.sma(low - high[1], len)\n'
          'plot(vp, "VI+", color.green)\nplot(vm, "VI-", color.red)\n'
          f'alertcondition(ta.crossover(vp, vm), "{UP}", "up")\n'
          f'alertcondition(ta.crossunder(vp, vm), "{DOWN}", "down")\n')
LINES = {"value": {"type": "line", "label": "VI+"}, "out2": {"type": "line", "label": "VI-"}}
MOVES = [1.0 + (i % 9) * 0.1 for i in range(N)]


def _fires(n, on):
    return [1.0 if i in on else 0.0 for i in range(n)]


def _vortex_engine(seen, up=(5, 50, 100), down=()):
    """The stubbed bundle for `VORTEX`: its two lines, and one probe shape per alert condition when the probe is run."""
    def answer(req):
        n = len(req["bars"])
        outs, cols = dict(LINES), {"value": [MOVES[i % N] for i in range(n)], "out2": [MOVES[(i + 3) % N] for i in range(n)]}
        if dps.PROBE_TITLE in req["source"]:
            outs = {**outs, "out3": {"type": "marker", "label": dps.PROBE_TITLE + "1"},
                    "out4": {"type": "marker", "label": dps.PROBE_TITLE + "2"}}
            cols = {**cols, "out3": _fires(n, up), "out4": _fires(n, down)}
        return _ok({"meta": {"pane": "pane", "outputs": outs}, "columns": cols})
    seen["answer"] = answer


# ── the alert conditions a script declares ───────────────────────────────────────────────────────────────────────────
def test_the_conditions_are_read_as_written_with_their_titles():
    assert dps.alert_conditions(VORTEX) == [("ta.crossover(vp, vm)", UP), ("ta.crossunder(vp, vm)", DOWN)]
    src = ('//@version=5\nindicator("x")\nc = close > open // alertcondition(nope, "x")\n'
           'alertcondition(condition = ta.crossover(close, ta.sma(close,\n     20)), title = "Cross, up", message = "a // b")\n'
           'alertcondition(barstate.islast and c, "Live")\nalertcondition(c, title=name)\nplot(close)\n')
    assert dps.alert_conditions(src) == [("ta.crossover(close, ta.sma(close, 20))", "Cross, up"), ("c", "Alert 3")]
    assert dps.alert_conditions(FIRES_PINE) == [] and dps.alert_conditions(None) == [] and dps.alert_conditions("alertcondition(") == []
    many = '//@version=5\nindicator("x")\n' + "".join(f'alertcondition(close > {i}, "A{i}")\n' for i in range(20))
    assert len(dps.alert_conditions(many)) == dps.PROBES_MAX


def test_the_probe_is_the_script_and_one_shape_per_condition():
    probe = dps.probe_source(VORTEX, dps.alert_conditions(VORTEX))
    assert probe.startswith(VORTEX)
    assert probe[len(VORTEX):] == ('plotshape(ta.crossover(vp, vm), title="__uct_alert_1")\n'
                                   'plotshape(ta.crossunder(vp, vm), title="__uct_alert_2")\n')


# ── counted, and said ────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_CASE_each_alert_condition_is_counted_and_said_under_its_title(engine):
    _vortex_engine(engine)
    v = dsv.verify_pine(VORTEX, "add alerts on each cross", CHART)
    assert v.ran and v.ok, (v.skipped, v.findings)
    assert [(e["key"], e["label"], e["count"]) for e in v.facts["events"]] == [("__alert:1", UP, 3), ("__alert:2", DOWN, 0)]
    assert all(e.get("unmarked") for e in v.facts["events"])
    line = dsv.line_for(v)
    assert f"`{UP}` fired 3 times, most recently" in line and f"`{DOWN}` has not fired" in line
    assert "scroll back" not in line                                    # an alert draws nothing to scroll back to
    assert engine["requests"][-1]["source"].endswith('title="__uct_alert_2")\n') and v.record["outputs"].keys() == LINES.keys()


def test_THE_CASE_the_count_is_made_on_the_longer_history_and_the_line_names_that_run(engine, monkeypatch):
    longer = _bars(300)
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: longer[-cap:])
    _vortex_engine(engine, up=(7,), down=())                            # bar 7 of 300: not in the check's last 120
    v = dsv.verify_pine(VORTEX, "alert me on each cross", CHART)
    assert v.ran and v.facts["bars"] == 300
    assert [(e["label"], e["count"]) for e in v.facts["events"]] == [(UP, 1), (DOWN, 0)]
    assert dsv.line_for(v).startswith("On the last 300 daily bars,") and f"`{UP}` fired once" in dsv.line_for(v)


def test_an_alert_that_never_fired_is_a_fact_never_a_finding(engine):
    _vortex_engine(engine, up=(), down=())
    v = dsv.verify_pine(VORTEX, "add alerts on each cross", CHART)
    assert v.ok and not v.findings and f"`{UP}` has not fired" in dsv.line_for(v)


def _with_marker(seen, marker_on, alert_on):
    def answer(req):
        n = len(req["bars"])
        outs, cols = {"buy": {"type": "marker", "label": "Buy"}}, {"buy": _fires(n, marker_on)}
        if dps.PROBE_TITLE in req["source"]:
            outs["p1"], cols["p1"] = {"type": "marker", "label": dps.PROBE_TITLE + "1"}, _fires(n, alert_on)
        return _ok({"meta": {"pane": "price", "outputs": outs}, "columns": cols})
    seen["answer"] = answer


MARKED = FIRES_PINE + 'alertcondition(close > open, "Buy alert", "buy")\n'


def test_an_asked_alert_is_said_first_and_an_unasked_one_after_the_markers(engine):
    _with_marker(engine, marker_on=(5, 25, 45), alert_on=(10, 30))
    asked = dsv.verify_pine(MARKED, "alert me when the bar closes up", CHART)
    assert [e["label"] for e in asked.facts["events"]] == ["Buy alert", "Buy"]
    plain = dsv.verify_pine(MARKED, "make the arrows bigger", CHART)
    assert [e["label"] for e in plain.facts["events"]] == ["Buy", "Buy alert"]


def test_CONTROL_an_alert_on_the_very_bars_a_shape_marks_is_not_said_twice(engine):
    _with_marker(engine, marker_on=(5, 25, 45), alert_on=(5, 25, 45))
    v = dsv.verify_pine(MARKED, "alert me when the bar closes up", CHART)
    assert [e["label"] for e in v.facts["events"]] == ["Buy"]


def test_CONTROL_a_script_with_no_alert_condition_is_run_no_further(engine, pine_model):
    v = dsv.verify_pine(FIRES_PINE, "buy signal", CHART)
    assert v.ran and [e["label"] for e in v.facts["events"]] == ["Buy"]
    assert not any(dps.PROBE_TITLE in r["source"] for r in engine["requests"])


@pytest.mark.parametrize("probe_answer", [None, {"ok": False, "skip": "needs"}, "no-probes"],
                         ids=["no-answer", "not-ok", "probe-shapes-missing"])
def test_CONTROL_a_probe_run_that_cannot_answer_leaves_the_facts_as_the_check_made_them(engine, probe_answer):
    def answer(req):
        if dps.PROBE_TITLE in req["source"] and probe_answer != "no-probes":
            return probe_answer
        n = len(req["bars"])
        return _ok({"meta": {"pane": "pane", "outputs": dict(LINES)},
                    "columns": {"value": [MOVES[i % N] for i in range(n)], "out2": [MOVES[(i + 3) % N] for i in range(n)]}})
    engine["answer"] = answer
    v = dsv.verify_pine(VORTEX, "add alerts on each cross", CHART)
    assert v.ran and v.facts["events"] == [] and v.facts["bars"] == N


def test_CONTROL_a_check_with_a_finding_or_one_that_did_not_run_is_left_alone(engine):
    _vortex_engine(engine)
    found = dsv.Verdict(ran=True, facts={"bars": N, "sym": "AAPL", "tf": "D", "events": []},
                        findings=[dsv.Finding("plots-empty", "value", "s")])
    before = len(engine["requests"])
    assert dps.counted(found, VORTEX, "alerts", CHART) is found and found.facts["events"] == []
    skipped = dsv.Verdict(skipped="engine:x")
    assert dps.counted(skipped, VORTEX, "alerts", CHART) is skipped and len(engine["requests"]) == before
    for odd in (None, 7):
        assert dps.counted(odd, VORTEX, "alerts", CHART) is odd


# ── the repair past the hint budget ──────────────────────────────────────────────────────────────────────────────────
def _room(monkeypatch, hint, call):
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_a, **_k: hint)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *_a, **_k: call)


def _two(pine_model):  # noqa: F811
    pine_model["answers"] += [{"disposition": "script", "name": "B", "pine": NEVER_PINE, "reply": "Marks up bars."},
                              {"disposition": "script", "name": "B", "pine": FIRES_PINE, "reply": "Marks up bars."}]


def test_THE_CASE_a_shape_that_never_fires_is_repaired_past_the_hint_budget(pine_model, monkeypatch):  # noqa: F811
    _room(monkeypatch, hint=False, call=True)
    _two(pine_model)
    r = _pine_turn()
    assert r["ok"] and len(pine_model["messages"]) == 2 and r["script"]["pine"] == FIRES_PINE
    assert "[script:verify]" in pine_model["messages"][1][-1]["content"][0]["content"]
    assert "never fired" not in r["reply"] and "fired 6 times" in r["verified"]["line"]   # (2026-12-23) on the answer only


def test_CONTROL_no_repair_when_the_call_does_not_fit_and_the_note_is_said(pine_model, monkeypatch):  # noqa: F811
    _room(monkeypatch, hint=False, call=False)
    _two(pine_model)
    r = _pine_turn()
    assert r["ok"] and len(pine_model["messages"]) == 1 and r["script"]["pine"] == NEVER_PINE
    assert "Buy never fired" in r["reply"]                 # (2026-12-23) the door's one line, plain (`door_reply_lines`)


def test_CONTROL_any_other_finding_keeps_the_hint_budget(pine_model, engine, monkeypatch):  # noqa: F811
    _room(monkeypatch, hint=False, call=True)
    monkeypatch.setattr(dsv, "run_checks", lambda *a, **k: [dsv.Finding("plots-flat", "buy", "`Buy` is flat")])
    _two(pine_model)
    r = _pine_turn()
    assert r["ok"] and len(pine_model["messages"]) == 1 and r["script"]["pine"] == NEVER_PINE


def test_inside_the_hint_budget_it_is_the_ordinary_repair_and_only_one(pine_model, monkeypatch):  # noqa: F811
    _room(monkeypatch, hint=True, call=True)
    pine_model["answers"] += [{"disposition": "script", "name": "B", "pine": NEVER_PINE, "reply": "Marks up bars."},
                              {"disposition": "script", "name": "B", "pine": NEVER_PINE + "// again\n", "reply": "Marks up bars."},
                              {"disposition": "script", "name": "B", "pine": FIRES_PINE, "reply": "Marks up bars."}]
    r = _pine_turn()
    assert r["ok"] and len(pine_model["messages"]) == 2


def test_which_checks_want_the_repair():
    f = lambda code, **kw: dsv.Finding(code, "buy", "s", **kw)  # noqa: E731
    v = lambda *found: dsv.Verdict(ran=True, findings=list(found))  # noqa: E731
    assert dps.repair_wanted(v(f("never-fires"))) and dps.repair_wanted(v(f("plots-sparse"), f("plots-empty")))
    assert not dps.repair_wanted(v(f("plots-sparse"))) and not dps.repair_wanted(v(f("drawings-none")))
    assert not dps.repair_wanted(v(f("never-fires", sessions=12)))      # quiet in a few held sessions only
    assert not dps.repair_wanted(v()) and not dps.repair_wanted(None) and not dps.repair_wanted(dsv.Verdict())
    withheld = dsv.Finding(dsv.PAINT_WITHHELD, "", "the chart does not draw its fill")
    assert not dps.repair_wanted(v(withheld))
