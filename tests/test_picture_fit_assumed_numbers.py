"""(2026-12-22, rig drive P6034p and the FV2 measurement: 16 of 33 failing picture builds had an assumed number the
picture fixes) THE DOOR FITS AN ASSUMED NUMBER TO WHAT THE PICTURE SHOWS, WITH NO MODEL CALL (`door_picture_fit`).

The build is run again over a short ladder of values of the one or two number settings the differing part is computed
from, on the chart's own bars read once. A value is kept only when it is the only best, brings the picture's items
inside their tolerance (or lowers the miss with none made worse), and the door's own check of the rewritten program
agrees. The member's typed numbers are never moved. Kill switch: ``DOOR_PICTURE_FIT=off``.

The bars, scripts and pictures here are this file's own."""
from __future__ import annotations

import math

import pytest

from api.services import definition_conversation as dconv
from api.services import door_finding_words as words
from api.services import door_picture_facts as facts
from api.services import door_picture_fit as fit
from api.services import door_self_verify as dsv
from api.services import picture_reads as pr
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl
from tests.test_door_events_parts import _said_to_model, model  # noqa: F401 -- fixture by name
from tests.test_g1_picture_turn import PICTURE

CHART = {"sym": "AAPL", "tf": "D"}
N = 400
#: a slow wave with a drift, and a last bar of its own close (no other of the newest 30 closes within 0.05%)
CLOSES = [100 + 8 * math.sin(i / 23) + 0.06 * i for i in range(N - 1)]
CLOSES.append(CLOSES[-1] + 1.37)
LAST = round(CLOSES[-1], 2)
#: volume 1,000 a bar, with four spikes on the picture's stretch: 2.2x, 2.6x, 3.2x and 4.5x
VOLUME = [1000.0] * N
for _back, _v in ((10, 2200.0), (40, 2600.0), (70, 3200.0), (100, 4500.0)):
    VOLUME[N - 1 - _back] = _v
BARS = [{"t": 20250101 + i, "o": c - 0.2, "h": c + 0.5, "l": c - 0.5, "c": c, "v": VOLUME[i]} for i, c in enumerate(CLOSES)]

EMA = ("indicator({ name: 'Trend line', pane: 'price',\n"
       "  inputs: { len: { type: 'int', default: 20, min: 2, max: 500, label: 'Length' },\n"
       "            col: { type: 'color', default: '#2962ff', label: 'Colour' } },\n"
       "  outputs: { up: { type: 'line', label: 'Upper band', color: '#2962ff', barColor: true } },\n"
       "  compute(bar) { const I = bar.input\n"
       "    const m = bar.ta.ema('close', I.len)\n"
       "    return { up: m === null ? null : { value: m, color: I.col } } } })")
CROSS = ("indicator({ name: 'Two averages', pane: 'price',\n"
         "  inputs: { fast: { type: 'int', default: 12, label: 'Fast' }, slow: { type: 'int', default: 21, label: 'Slow' } },\n"
         "  outputs: { f: { type: 'line', label: 'Fast EMA' }, s: { type: 'line', label: 'Slow EMA' } },\n"
         "  compute(bar) { const I = bar.input\n"
         "    return { f: bar.ta.ema('close', I.fast), s: bar.ta.ema('close', I.slow) } } })")
SPIKE = ("indicator({ name: 'Spike', pane: 'price',\n"
         "  inputs: { k: { type: 'float', default: 2, min: 0.5, label: 'Multiple' } },\n"
         "  outputs: { sig: { type: 'marker', label: 'Volume spike' } },\n"
         "  compute(bar) { return { sig: bar.volume > 1000 * bar.input.k } } })")


def ema_at(n: int) -> float:
    return ssl.run(EMA, BARS, inputs={"len": n})["columns"]["up"][-1]


def check(source, *a, rows=None, **k):
    """The door's check, as far as the picture compare reads it: this program run on these bars."""
    rows = BARS if rows is None else rows
    full = ssl.run(source, rows, ticker="AAPL")
    meta, cols = full.get("meta") or {}, full.get("columns") or {}
    v = dsv.Verdict(ran=True)
    v.record = dsv.run_record(meta, cols, full.get("drawings"))
    v.facts = {"sym": "AAPL", "tf": "D", "bars": N, "events": [], **dsv.last_values(meta, cols, rows)}
    return v


def answer(source, values=(), markers=(), reply="Built from your picture. The length is assumed."):
    reads = {"symbol": "AAPL", "last_close": LAST, "bars": 160,
             "values": [{"output": o, "value": v, "printed": True} for o, v in values],
             "markers": [{"output": o, "count": c} for o, c in markers]}
    return {"disposition": "script", "name": "Built", "source": source, "not_built": [], pr.KEY: reads, "reply": reply}


@pytest.fixture
def bars(monkeypatch):
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(BARS))


def run_fit(source, ans, message="Recreate the indicator in this picture", trace=None, verified=check):
    trace = {} if trace is None else trace
    got = fit.fitted(ans, source, check(source), CHART, message, verified, trace, sjs.declared_outputs(source))
    return got, trace


# ------------------------------------------------------------------------------------------------- the fits
def test_THE_FIT_a_printed_value_picks_the_one_length_that_gives_it(bars):
    printed = f"{ema_at(34):.2f}"
    tol = 0.01 + pr.PRINTED_TOLERANCE * float(printed)
    assert abs(ema_at(30) - float(printed)) > tol and abs(ema_at(40) - float(printed)) > tol   # 34 alone fits
    got, trace = run_fit(EMA, answer(EMA, [("up", printed)]))
    assert got and "default: 34, min: 2, max: 500" in got["source"] and got["source"].count("default: 34") == 1
    assert got["source"].replace("default: 34", "default: 20") == EMA                  # that one literal, nothing else
    assert got["said"] == (f"I set `Length` to 34 instead of the usual 20 because that is what makes the `Upper band` "
                           f"read {pr._n(float(printed))} like your picture.")
    assert trace["picture_fit"] == ["len:20->34"] and "picture_fit_none" not in trace
    assert trace["picture_fit_runs"] <= fit.MAX_RUNS
    assert facts.differences(answer(EMA, [("up", printed)]), got["source"], sjs.declared_outputs(EMA),
                             got["verdict"], CHART, CLOSES) == []
    said = got["said"]
    assert dsv.member_safe(said) and not words.machine_words(said) and not words.reads_as_code(said)


def test_THE_FIT_a_count_picks_the_one_multiple_that_marks_it_once(bars):
    got, trace = run_fit(SPIKE, answer(SPIKE, markers=[("sig", 1)]))
    assert got and "k: { type: 'float', default: 4, min: 0.5" in got["source"]
    assert got["said"] == ("I set `Multiple` to 4 instead of the usual 2 because that marks `Volume spike` once on "
                           "these bars like your picture.")
    assert trace["picture_fit"] == ["k:2->4"]


def test_THE_FIT_two_settings_take_a_second_pass(bars):
    run = lambda f, s: ssl.run(CROSS, BARS, inputs={"fast": f, "slow": s})["columns"]   # noqa: E731
    want = run(18, 30)
    tol = 0.01 + pr.PRINTED_TOLERANCE * 117
    assert abs(run(12, 21)['f'][-1] - want['f'][-1]) > tol and abs(run(12, 21)['s'][-1] - want['s'][-1]) > tol
    ans = answer(CROSS, [("f", f"{want['f'][-1]:.2f}"), ("s", f"{want['s'][-1]:.2f}")])
    got, trace = run_fit(CROSS, ans)
    assert got and "fast: { type: 'int', default: 18" in got["source"] and "slow: { type: 'int', default: 30" in got["source"]
    assert sorted(trace["picture_fit"]) == ["fast:12->18", "slow:21->30"]
    assert got["said"].startswith("I set `") and "instead of the usual" in got["said"]
    assert "`Fast EMA` read" in got["said"] and "`Slow EMA` read" in got["said"]


# ---------------------------------------------------------------------------------------------- the controls
def test_CONTROL_a_tie_fits_nothing(monkeypatch):
    # the 3.2x spike made 2.7x: 3x and 4x then both leave the 4.5x spike alone, two values with one score
    tied = [dict(b, v=2700.0) if i == N - 1 - 70 else dict(b) for i, b in enumerate(BARS)]
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(tied))
    trace = {}
    got = fit.fitted(answer(SPIKE, markers=[("sig", 1)]), SPIKE, check(SPIKE, rows=tied), CHART, "Recreate this",
                     lambda src: check(src, rows=tied), trace, sjs.declared_outputs(SPIKE))
    assert got is None and trace["picture_fit_none"] is True and trace["picture_fit_why"] == "tie"
    assert "picture_fit" not in trace


def test_CONTROL_a_length_the_member_typed_is_never_moved(bars):
    printed = f"{ema_at(34):.2f}"
    got, trace = run_fit(EMA, answer(EMA, [("up", printed)]), message="Recreate this, with a 20 day length")
    assert got is None and trace["picture_fit_why"] == "no-setting" and trace["picture_fit_none"] is True
    # ...and on an earlier turn of the conversation
    trace = {}
    got = fit.fitted(answer(EMA, [("up", printed)]), EMA, check(EMA), CHART, "Recreate this", check, trace,
                     sjs.declared_outputs(EMA), ["make the length 20"])
    assert got is None and trace["picture_fit_why"] == "no-setting"


def test_CONTROL_no_number_setting_feeds_the_part(bars):
    fixed = EMA.replace("bar.ta.ema('close', I.len)", "bar.ta.ema('close', 20)")
    got, trace = run_fit(fixed, answer(fixed, [("up", f"{ema_at(34):.2f}")]))
    assert got is None and trace["picture_fit_why"] == "no-setting"


def test_CONTROL_a_build_that_already_agrees_is_not_touched(bars):
    trace = {}
    got = fit.fitted(answer(EMA, [("up", f"{ema_at(20):.2f}")]), EMA, check(EMA), CHART, "Recreate this", check,
                     trace, sjs.declared_outputs(EMA))
    assert got is None and trace == {}


def test_CONTROL_the_check_of_the_rewritten_program_must_agree(bars):
    printed = f"{ema_at(34):.2f}"

    def worse(source, *a, **k):
        v = check(source)
        if "default: 34" in source:
            v.findings = [dsv.Finding("plots-sparse", "up", "drawn on 3 bars", detail="Fix it.")]
        return v
    got, trace = run_fit(EMA, answer(EMA, [("up", printed)]), verified=worse)
    assert got is None and trace["picture_fit_why"] == "check-disagrees" and trace["picture_fit_none"] is True


def _item(kind, key, miss, inside):
    return {"kind": kind, "key": key, "label": key, "picture": 1, "build": 1, "miss": miss, "inside": inside}


def test_THE_RULE_a_fit_that_makes_another_item_worse_is_refused():
    base = {("value", "up"): _item("value", "up", 4.0, False), ("count", "sig"): _item("count", "sig", 0.0, True)}
    worse = {("value", "up"): _item("value", "up", 0.2, True), ("count", "sig"): _item("count", "sig", 2.0, False)}
    better = {("value", "up"): _item("value", "up", 2.0, False), ("count", "sig"): _item("count", "sig", 0.0, True)}
    inside = {("value", "up"): _item("value", "up", 0.2, True), ("count", "sig"): _item("count", "sig", 0.5, True)}
    assert not fit.accepted(base, worse)          # the value is fixed, the count now differs
    assert fit.accepted(base, better)             # lower, none worse
    assert fit.accepted(base, inside)             # every item inside
    assert not fit.accepted(base, base)           # not lower
    assert not fit.accepted(base, {("value", "up"): _item("value", "up", 0.0, True)})   # an item lost
    # a printed value outranks a count: a lower value miss wins over a higher count miss only if none is worse
    assert fit.score(worse) == (0.2, 2.0) and fit._lower(fit.score(worse), fit.score(base))


def test_THE_CAPS_runs_and_seconds(monkeypatch):
    calls = []
    ladder = {"a": [float(v) for v in range(1, 200)]}

    def evaluate(inputs):
        calls.append(dict(inputs))
        return {("value", "x"): _item("value", "x", abs(inputs.get("a", 0) - 150), False)}
    got = fit.search(evaluate, ladder, fit._now(), 1e9)
    assert got["runs"] == fit.MAX_RUNS - 1 and len(calls) == fit.MAX_RUNS - 1   # one run kept back for the proof
    # two settings: the second pass runs on until the run cap, one run kept back
    calls.clear()
    got = fit.search(evaluate, {"a": [1.0, 2.0], "b": [float(v) for v in range(1, 200)]}, fit._now(), 1e9, max_runs=12)
    assert got["stopped"] and len(calls) == 11 and got["runs"] == 11
    # the clock: each run takes 0.5 s, the budget 4 s: it stops before the run that would pass it
    t = {"now": 0.0}

    def slow(inputs):
        t["now"] += 0.5
        return evaluate(inputs)
    monkeypatch.setattr(fit, "_now", lambda: t["now"])
    calls.clear()
    got = fit.search(slow, ladder, 0.0, fit.MAX_S)
    assert got["stopped"] and t["now"] <= fit.MAX_S and len(calls) == 8      # the default and 7 values
    # the best of the runs made is only a candidate: it is kept by the accept rule alone
    base = got["base"]
    assert got["inputs"] == {"a": 7.0} and fit.accepted(base, got["best"])   # lower, none worse: acceptable alone


def test_THE_CAPS_a_turn_with_no_time_left_fits_nothing(bars, monkeypatch):
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: 12.0)
    got, trace = run_fit(EMA, answer(EMA, [("up", f"{ema_at(34):.2f}")]))
    assert got is None and trace["picture_fit_why"] == "no-time"


def test_THE_CAPS_a_capped_fit_that_does_not_reach_the_picture_is_not_kept(bars, monkeypatch):
    t = {"now": 0.0}

    def tick():
        t["now"] += 0.2
        return t["now"]
    monkeypatch.setattr(fit, "_now", tick)
    got, trace = run_fit(EMA, answer(EMA, [("up", f"{ema_at(34):.2f}")]))
    assert got is None and trace.get("picture_fit_capped") is True and trace["picture_fit_none"] is True


# ------------------------------------------------------------------------------------------ the ladder, the rewrite
def test_THE_LADDER_holds_to_the_declared_bounds_and_step():
    assert fit.candidates({"type": "int", "min": 2, "max": 60}, "20")[:4] == [21.0, 26.0, 15.0, 14.0]
    assert all(2 <= v <= 60 and v != 20 and v == int(v) for v in fit.candidates({"type": "int", "min": 2, "max": 60}, "20"))
    stepped = fit.candidates({"type": "float", "min": 1, "max": 2.5, "step": 0.25}, "1.5")
    assert stepped and all(1 <= v <= 2.5 and abs((v - 1) / 0.25 - round((v - 1) / 0.25)) < 1e-9 for v in stepped)
    assert 1.5 not in stepped
    negative = fit.candidates({"type": "float"}, "-2")
    assert negative and all(v < 0 for v in negative) and -1.0 in negative and -4.0 in negative
    assert fit.candidates({"type": "int"}, "0") == [] and fit.candidates({}, "x") == []
    assert set(fit.candidates({"type": "int"}, "100")) >= {50.0, 150.0, 200.0, 75.0}


@pytest.mark.parametrize("spec, key, text", [
    ("len: { type: 'int', default: 20, min: 2, max: 400, step: 1, label: 'Length' }", "len", "34"),
    ("k: { type: 'float', default: -1.5, min: -5, max: -0.25, step: 0.25, label: 'Shift' }", "k", "-2.25"),
    ("w: { type: 'float', default: 2.0, label: 'Width' }", "w", "2.5"),
    ("n: { default: 14, label: 'Bars' }", "n", "21"),
])
def test_THE_REWRITE_one_literal_and_the_program_reads_it(spec, key, text):
    src = ("indicator({ name: 'R', pane: 'own',\n  inputs: { " + spec + ", other: { type: 'int', default: 20 } },\n"
           "  outputs: { v: { type: 'line', label: 'V' } },\n"
           f"  compute(bar) {{ return {{ v: bar.close * bar.input.{key} }} }} }})")
    new = fit.rewrite(src, key, text)
    assert new and len(new) - len(src) == len(text) - len(facts.numeric_settings(src)[0]["default"])
    meta = ssl.run(new, BARS[:60])["meta"]
    assert meta["inputs"][key]["default"] == float(text) and meta["inputs"]["other"]["default"] == 20
    assert fit.rewrite(src, "missing", "3") is None


def test_THE_REWRITE_a_setting_named_twice_is_not_guessed():
    src = ("indicator({ name: 'R', inputs: { len: { type: 'int', default: 20 }, len: { type: 'int', default: 30 } },\n"
           "  outputs: { v: { type: 'line' } }, compute(bar) { return { v: bar.close } } })")
    assert fit.rewrite(src, "len", "34") is None


# ------------------------------------------------------------------------------------------- the switch, the turn
@pytest.fixture
def off(monkeypatch):
    monkeypatch.setenv(fit.ENV, "off")


@pytest.mark.parametrize("source, ans", [
    (EMA, lambda: answer(EMA, [("up", f"{ema_at(34):.2f}")])),
    (SPIKE, lambda: answer(SPIKE, markers=[("sig", 1)])),
    (CROSS, lambda: answer(CROSS, [("f", "1.00"), ("s", "2.00")])),
])
def test_THE_SWITCH_off_nothing_is_run_or_traced(bars, off, source, ans, monkeypatch):
    read = ans()
    monkeypatch.setattr(ssl, "run", lambda *a, **k: pytest.fail("ran"))
    trace = {}
    assert fit.fitted(read, source, dsv.Verdict(ran=True), CHART, "Recreate", check, trace,
                      sjs.declared_outputs(source)) is None
    assert trace == {}


def test_CONTROL_an_answer_without_a_picture_read_is_not_touched(bars):
    trace = {}
    ans = {"disposition": "script", "source": EMA, "reply": "An average."}
    assert fit.fitted(ans, EMA, check(EMA), CHART, "Draw a 20 EMA", check, trace, sjs.declared_outputs(EMA)) is None
    assert trace == {}


@pytest.fixture
def turn(monkeypatch, model, bars):  # noqa: F811
    token = dconv._PICTURE_TURN.set(True)
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: 70.0)
    monkeypatch.setattr(dsv, "verify_js", check)
    monkeypatch.setenv("DOOR_SPEC", "off")
    yield model
    dconv._PICTURE_TURN.reset(token)


def _picture_turn(trace, picture=PICTURE, message="Recreate the line in this picture"):
    return sjs.js_turn(message, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace, picture=picture)


def test_THE_TURN_the_fit_ships_and_no_repair_is_spent(turn):
    printed = f"{ema_at(34):.2f}"
    turn["answers"] += [answer(EMA, [("up", printed)])]
    trace = {}
    out = _picture_turn(trace)
    assert out["ok"] and "default: 34" in out["script"]["source"] and len(turn["messages"]) == 1
    assert trace["js"]["picture_fit"] == ["len:20->34"] and "verify_repaired" not in trace["js"]
    assert "I set `Length` to 34 instead of the usual 20" in out["reply"] and "Your picture's" not in out["reply"]
    assert "js:picture_fit" in dconv.routes_of(trace)


def test_THE_TURN_what_still_differs_is_repaired_and_the_note_keeps_the_fit(turn):
    printed = f"{ema_at(34):.2f}"
    ans = answer(EMA, [("up", printed)])
    ans["picture_facts"] = {"candles_coloured": True}               # the candles: no number fixes those
    turn["answers"] += [ans, answer(EMA.replace("default: 20", "default: 34"), [("up", printed)])]
    trace = {}
    out = _picture_turn(trace)
    assert trace["js"]["picture_fit"] == ["len:20->34"] and trace["js"]["verify_repaired"] == ["picture-differs"]
    said = _said_to_model(turn["messages"][1][-1:])
    assert "[js:picture-fit] UCT already set `len` to 34 (it was 20)" in said
    assert "default: 34" in out["script"]["source"]


def test_THE_SWITCH_off_the_turn_is_the_stacked_base(turn, off):
    printed = f"{ema_at(34):.2f}"
    turn["answers"] += [answer(EMA, [("up", printed)]), answer(EMA.replace("default: 20", "default: 34"), [("up", printed)])]
    trace = {}
    out = _picture_turn(trace)
    assert not any(k.startswith("picture_fit") for k in trace["js"])
    assert trace["js"]["verify_repaired"] == ["picture-differs"] and len(turn["messages"]) == 2
    assert "default: 34" in out["script"]["source"] and "I set `Length`" not in out["reply"]


def test_CONTROL_a_turn_without_a_picture_is_untouched(turn, monkeypatch):
    called = []
    monkeypatch.setattr(fit, "fitted", lambda *a, **k: called.append(1))
    turn["answers"] += [answer(EMA, [("up", f"{ema_at(34):.2f}")])]
    trace = {}
    out = _picture_turn(trace, picture=None, message="Draw an average of the close")
    assert out["ok"] and called == [] and not any(k.startswith("picture_fit") for k in trace["js"])


def test_the_route_tags_are_storable():
    assert {"js:picture_fit", "js:picture_fit_none"} <= dconv.route_names()
    assert dconv.routes_of({"js": {"picture_fit": ["len:20->34"], "picture_fit_none": True}}) == (
        "js:picture_fit,js:picture_fit_none")


def test_the_sentence_and_the_note_are_built_from_facts():
    changed = [{"key": "k", "label": "Multiple", "was": "2", "now": "3.5"}]
    assert fit.sentence(changed, [_item("count", "sig", 0, True) | {"label": "Volume spike"}]) == (
        "I set `Multiple` to 3.5 instead of the usual 2 because that marks `Volume spike` once on these bars like your "
        "picture.")
    assert fit.sentence(changed, []) == "" and fit.sentence([], [_item("count", "sig", 0, True)]) == ""
    assert fit.with_note("fix it", None) == "fix it"
    assert fit.said_line({"said": "x", "changed": changed}, "inputs: { k: { type: 'float', default: 3.5 } }") == "x"
    assert fit.said_line({"said": "x", "changed": changed}, "inputs: { k: { type: 'float', default: 2 } }") == ""
