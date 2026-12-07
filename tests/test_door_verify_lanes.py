"""⭐⭐ (2026-12-07, PR2) Self-verification on the FORMULA and PINE lanes (`door_self_verify.verify_formula` /
`verify_pine`, through the browser's own engine bundle, `door_verify_engine`).

The engine's ANSWER is stubbed here (`door_verify_engine.run`), so these rails run anywhere; the bundle itself is built
and run for real in `tests/test_door_verify_bundle.py`. Every check has, on each lane, a rail that fires and a MUTANT
(the check replaced by one that finds nothing) proving the rail can fail; the turns are rails for the one repair, the
honest line, the clean line and the silent skip."""
from __future__ import annotations

import json
import math
from types import SimpleNamespace

import pytest

from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve

N = 120
CHART = {"sym": "AAPL", "tf": "D"}


def _bars(n=N):
    import datetime as dt
    d0 = dt.date(2025, 6, 2)
    out = []
    for i in range(n):
        c = 100 + 10 * math.sin(i / 9.0) + i * 0.05
        d = d0 + dt.timedelta(days=i)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1e6})
    return out


BARS = _bars()
MOVING = [100 + 10 * math.sin(i / 9.0) for i in range(N)]
SOMETIMES = [1.0 if i % 20 == 5 else 0.0 for i in range(N)]

#: (check, engine answer, ask, finding code): each answer is what the bundle would send for a build with that defect
CASES = [
    ("check_plots", {"meta": {"pane": "pane", "outputs": {"a": {"type": "line", "label": "A"}}},
                     "columns": {"a": [None] * N}}, "an oscillator", "plots-empty"),
    ("check_events", {"meta": {"pane": "price", "outputs": {"buy": {"type": "marker", "label": "Buy"}}},
                      "columns": {"buy": [0.0] * N}}, "buy signal", "never-fires"),
    ("check_levels", {"meta": {"pane": "pane", "outputs": {"r": {"type": "line"},
                                                           "g#0": {"type": "hline", "label": "g 999", "price": 999}}},
                      "columns": {"r": [float(i % 7) for i in range(N)]}}, "an oscillator", "level-off-range"),
    ("check_scale", {"meta": {"pane": "price", "outputs": {"r": {"type": "line"}}},
                     "columns": {"r": [1.0 + i % 3 for i in range(N)]}}, "a line", "off-price-scale"),
    ("check_lookahead", {"meta": {"pane": "price", "outputs": {"m": {"type": "line"}}},
                         "columns": {"m": MOVING}, "prefix": {"m": [v + 1 for v in MOVING[:N - 20]]}},
     "a line", "lookahead"),
]
LANES = ["formula", "pine"]
FORMULA = {"disposition": "change", "ops": [{"op": "add_output", "key": "x"}], "reply": "Built."}
PINE = '//@version=5\nindicator("X")\nplot(close)\n'


@pytest.fixture
def engine(monkeypatch):
    """The bundle stubbed: `seen` records each request, `answer` is what it sends back."""
    seen = {"requests": [], "answer": None}
    monkeypatch.setattr(dve, "available", lambda: True)

    def run(request, **_k):
        seen["requests"].append(request)
        a = seen["answer"]
        return a(request) if callable(a) else a
    monkeypatch.setattr(dve, "run", run)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    dsv._FORMULA_RUNS.clear()
    return seen


def _verify(lane, message):
    return (dsv.verify_formula(FORMULA, message, CHART, {"empty": True}) if lane == "formula"
            else dsv.verify_pine(PINE, message, CHART))


def _ok(answer):
    return {"ok": True, "prefix": None, "ms": 5, **answer}


@pytest.mark.parametrize("lane", LANES)
@pytest.mark.parametrize("name, answer, ask, code", CASES, ids=[c[0] for c in CASES])
def test_each_check_fires_on_each_lane_and_its_mutant_does_not(engine, monkeypatch, lane, name, answer, ask, code):
    engine["answer"] = _ok(answer)
    v = _verify(lane, ask)
    assert v.ran and code in [f.code for f in v.findings]                    # the rail: the real check reports it
    dsv._FORMULA_RUNS.clear()
    monkeypatch.setattr(dsv, name, lambda *a, **k: [])                       # the mutant: this check finds nothing
    v = _verify(lane, ask)
    assert v.ran and code not in [f.code for f in v.findings]                # ...and the rail sees the difference


@pytest.mark.parametrize("lane", LANES)
def test_the_request_carries_the_lane_the_chart_bars_and_the_cut(engine, lane):
    engine["answer"] = _ok({"meta": {"pane": "price", "outputs": {"m": {"type": "line"}}}, "columns": {"m": MOVING}})
    _verify(lane, "a line")
    req = engine["requests"][0]
    assert req["lane"] == lane and req["sym"] == "AAPL" and req["tf"] == "D" and req["cut"] == dsv.LOOKAHEAD_CUT
    assert req["bars"][0]["t"] == "2025-06-02"                               # the chart's own date string
    assert (req.get("envelope") == FORMULA) if lane == "formula" else (req.get("source") == PINE)


@pytest.mark.parametrize("lane", LANES)
def test_a_build_the_engine_skips_says_nothing(engine, lane):
    engine["answer"] = {"ok": False, "skip": "runtime-lane"}
    v = _verify(lane, "buy signal")
    assert not v.ran and dsv.line_for(v) is None and dsv.public_facts(v) is None


@pytest.mark.parametrize("lane", LANES)
def test_no_bundle_no_bars_or_the_switch_off_says_nothing(engine, monkeypatch, lane):
    engine["answer"] = _ok({"meta": {"pane": "price", "outputs": {"buy": {"type": "marker"}}},
                            "columns": {"buy": [0.0] * N}})
    monkeypatch.setattr(dve, "available", lambda: False)
    assert not _verify(lane, "buy").ran
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: [])
    assert not _verify(lane, "buy").ran
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    monkeypatch.setenv("DOOR_SELF_VERIFY", "0")
    assert not _verify(lane, "buy").ran and engine["requests"] == []


def test_a_formula_EDIT_is_not_checked(engine):
    engine["answer"] = _ok({"meta": {"pane": "price", "outputs": {"buy": {"type": "marker"}}},
                            "columns": {"buy": [0.0] * N}})
    assert not dsv.verify_formula(FORMULA, "buy", CHART, {"empty": False}).ran
    assert not dsv.verify_formula({**FORMULA, "disposition": "clarify"}, "buy", CHART, {"empty": True}).ran
    assert engine["requests"] == []


def test_a_pine_script_reading_the_last_bar_is_not_rerun(engine):
    engine["answer"] = _ok({"meta": {"pane": "price", "outputs": {"m": {"type": "line"}}}, "columns": {"m": MOVING}})
    dsv.verify_pine('//@version=5\nindicator("X")\nplot(barstate.islast ? close : na)\n', "a line", CHART)
    assert engine["requests"][0]["cut"] == 0


def test_one_formula_run_per_patch(engine):
    engine["answer"] = _ok({"meta": {"pane": "price", "outputs": {"m": {"type": "line"}}}, "columns": {"m": MOVING}})
    for _ in range(3):
        dsv.verify_formula({**FORMULA, "assumptions": [{"text": "a note added later"}]}, "a line", CHART, {"empty": True})
    assert len(engine["requests"]) == 1


def test_the_clean_line_is_facts_from_the_run(engine):
    engine["answer"] = _ok({"meta": {"pane": "price", "outputs": {"buy": {"type": "marker", "label": "Buy"}}},
                            "columns": {"buy": SOMETIMES}})
    v = dsv.verify_pine(PINE, "buy signal", CHART)
    assert v.ok and dsv.line_for(v).startswith("Checked on 120 AAPL daily bars: `Buy` fired 6 times, most recently")


# ----------------------------------------------------------------------------------------------- the pin (unit)

def test_the_pin_refuses_a_bundle_whose_sources_moved(tmp_path):
    import hashlib
    src = tmp_path / "app" / "src" / "a.js"
    src.parent.mkdir(parents=True)
    src.write_text("export const A = 1\n")
    bundle = tmp_path / "door-verify.mjs"
    bundle.write_text("// bundle\n")
    h = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()   # noqa: E731
    dve.manifest_path(bundle).write_text(json.dumps({"sha256": h(bundle), "inputs": {"app/src/a.js": h(src)}}))
    assert dve.pin_problem(bundle, tmp_path) is None                          # the control: identical sources run
    src.write_text("export const A = 2\n")                                    # the browser's source moved
    assert "differs" in dve.pin_problem(bundle, tmp_path)
    src.write_text("export const A = 1\n")
    bundle.write_text("// another bundle\n")                                  # the bundle is not its manifest's
    assert "not the one" in dve.pin_problem(bundle, tmp_path)
    assert "no readable bundle" in dve.pin_problem(tmp_path / "missing.mjs", tmp_path)


# ------------------------------------------------------------------------------------------- the Pine turn

def _msg(answer):
    from api.services import script_conversation as sc
    block = SimpleNamespace(type="tool_use", name=sc.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=10, output_tokens=20,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


NEVER_PINE = '//@version=5\nindicator("B", overlay=true)\nplotshape(close > 1e9, title="Buy")\n'
FIRES_PINE = '//@version=5\nindicator("B", overlay=true)\nplotshape(close > open, title="Buy")\n'


@pytest.fixture
def pine_model(monkeypatch, engine):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_conversation as sc
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        return _msg(seen["answers"].pop(0)), 10, 20
    monkeypatch.setattr(sc, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)

    def answer(req):
        fires = SOMETIMES if req["source"] == FIRES_PINE else [0.0] * N
        return _ok({"meta": {"pane": "price", "outputs": {"buy": {"type": "marker", "label": "Buy"}}},
                    "columns": {"buy": fires}})
    engine["answer"] = answer
    return seen


def _pine_turn(message="buy signal when the bar closes up"):
    from api.services import script_conversation as sc
    return sc.script_turn(message, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                          contract="uct.authoring.patch/1")


def test_THE_PINE_TURN_a_finding_gets_one_targeted_repair_and_the_fix_ships_verified(pine_model):
    pine_model["answers"] += [{"disposition": "script", "name": "B", "pine": NEVER_PINE, "reply": "Marks up bars."},
                              {"disposition": "script", "name": "B", "pine": FIRES_PINE, "reply": "Marks up bars."}]
    r = _pine_turn()
    assert r["ok"] and len(pine_model["messages"]) == 2, r
    assert "[script:verify]" in pine_model["messages"][1][-1]["content"][0]["content"]
    assert r["script"]["pine"] == FIRES_PINE and r["verified"]["ok"] and "fired 6 times" in r["reply"]


def test_THE_PINE_TURN_without_room_it_ships_with_the_honest_line(pine_model, monkeypatch):
    from api.services import definition_conversation as dconv
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda s: False)
    pine_model["answers"].append({"disposition": "script", "name": "B", "pine": NEVER_PINE, "reply": "Marks up bars."})
    r = _pine_turn()
    assert r["ok"] and len(pine_model["messages"]) == 1
    assert "UCT's check on 120 AAPL daily bars: `Buy` never fired." in r["reply"]
    assert r["verified"]["findings"] == ["never-fires"]


def test_THE_PINE_TURN_a_runtime_lane_script_says_nothing(pine_model):
    pine_model["answers"].append({"disposition": "script", "name": "B", "pine": NEVER_PINE, "reply": "Marks up bars."})
    from api.services import door_verify_engine as engine_mod
    engine_mod.run = lambda request, **k: {"ok": False, "skip": "runtime-lane"}   # (restored by monkeypatch teardown)
    r = _pine_turn()
    assert r["ok"] and len(pine_model["messages"]) == 1 and "verified" not in r and "UCT's check" not in r["reply"]


def test_THE_PINE_TURN_mutant_without_the_check_never_repairs(pine_model, monkeypatch):
    monkeypatch.setattr(dsv, "run_checks", lambda *a, **k: [])
    pine_model["answers"].append({"disposition": "script", "name": "B", "pine": NEVER_PINE, "reply": "Marks up bars."})
    r = _pine_turn()
    assert len(pine_model["messages"]) == 1 and "never fired" not in r["reply"]


# ----------------------------------------------------------------------------------------- the formula gate

def test_THE_FORMULA_GATE_sends_a_finding_back_once_then_ships_with_the_honest_line(engine):
    from api.services import definition_conversation as dconv
    engine["answer"] = _ok({"meta": {"pane": "price", "outputs": {"buy": {"type": "marker", "label": "Buy"}}},
                            "columns": {"buy": [0.0] * N}})
    with pytest.raises(dconv._Refused) as hit:                               # an attempt with room: the repair
        dconv.check_self_verify(FORMULA, "buy signal", CHART, {"empty": True})
    assert hit.value.gate == dconv.SELF_VERIFY_GATE and "[formula:verify]" in hit.value.detail
    softened = []
    shipped = dconv.fail_soft(FORMULA, dconv.check_self_verify, "buy signal", CHART, {"empty": True},
                              final=True, softened=softened)                  # the last attempt: the line
    assert softened == [dconv.SELF_VERIFY_GATE]
    assert "UCT's check on 120 AAPL daily bars: `Buy` never fired." in json.dumps(shipped)


def test_THE_FORMULA_GATE_clean_run_gives_the_factual_line_and_its_mutant_does_not_refuse(engine, monkeypatch):
    from api.services import definition_conversation as dconv
    engine["answer"] = _ok({"meta": {"pane": "price", "outputs": {"buy": {"type": "marker", "label": "Buy"}}},
                            "columns": {"buy": SOMETIMES}})
    dconv.check_self_verify(FORMULA, "buy signal", CHART, {"empty": True})    # clean: passes
    assert dconv.self_verified_notes(FORMULA, "buy signal", CHART, {"empty": True})[0].startswith("Checked on 120 AAPL")
    dsv._FORMULA_RUNS.clear()
    engine["answer"] = _ok({"meta": {"pane": "price", "outputs": {"buy": {"type": "marker", "label": "Buy"}}},
                            "columns": {"buy": [0.0] * N}})
    monkeypatch.setattr(dsv, "run_checks", lambda *a, **k: [])                # the mutant: the gate never refuses
    dconv.check_self_verify(FORMULA, "buy signal", CHART, {"empty": True})
