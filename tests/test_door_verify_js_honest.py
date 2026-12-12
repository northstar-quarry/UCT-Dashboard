"""(2026-12-11, house gallery rerun at #4800's head) Four things the check said of WORKING JavaScript builds:

* "`Band top` is the same value (0) on every bar": the fixed edge of a shaded band (`type: 'fill', between`);
* a distribution count "off the price scale": a `value` output (a number for the data window, not drawn);
* "`Under pressure` fires on 153 of 153 bars": a background is a regime, on for every bar of it by design;
* "look-ahead" on a run with supplied reads: a supplied read holds back its own newest period (the alert lane's rule).
Each is a rule of the check, with a CONTROL that the finding still stands where it is true."""
from api.services import door_self_verify as dsv

N = 200
BARS = [{"t": 20250102 + i, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0 + (i % 5), "v": 1e6} for i in range(N)]


def test_THE_RULE_a_fill_edge_and_a_value_are_not_flat_lines():
    meta = {"pane": "own", "outputs": {"pct": {"type": "line", "label": "pct"}, "top": {"type": "value", "label": "Band top"},
                                        "edge": {"type": "line", "label": "Edge"},
                                        "zone": {"type": "fill", "between": ["edge", "pct"]}}}
    cols = {"pct": [float(i % 9) for i in range(N)], "top": [0.0] * N, "edge": [0.0] * N}
    assert dsv.check_plots(meta, cols, dsv.Intent()) == []
    meta["outputs"]["zone"]["between"] = ["pct", "top"]                         # CONTROL: `edge` is a lone flat line
    assert [f.key for f in dsv.check_plots(meta, cols, dsv.Intent())] == ["edge"]


def test_THE_RULE_a_value_output_is_not_judged_on_the_price_scale():
    meta = {"pane": "price", "outputs": {"dist": {"type": "value", "label": "Distribution days"},
                                          "osc": {"type": "line", "label": "Osc"}}}
    cols = {"dist": [float(i % 6) for i in range(N)], "osc": [float(i % 6) for i in range(N)]}
    assert [f.key for f in dsv.check_scale(meta, cols, BARS)] == ["osc"]           # CONTROL: the drawn line is


def test_THE_RULE_a_background_regime_is_not_a_signal_on_every_bar():
    meta = {"pane": "price", "outputs": {"bear": {"type": "background", "label": "Under pressure"},
                                          "buy": {"type": "marker", "label": "Buy"}}}
    cols = {"bear": [1 if i < 153 else None for i in range(N)], "buy": [1] * N}
    assert [(f.code, f.key) for f in dsv.check_events(meta, cols, dsv.Intent(events=True))] == [("fires-every-bar", "buy")]


def test_THE_LINT_an_anchor_set_only_while_unset_is_a_first_event_latch():
    """(gallery anchored-vwap-earnings, round 4) `if (frl !== null && s.a === undefined) { s.a = bar.index ... }`"""
    from api.services import door_lints
    src = ("compute(bar) { const s = bar.state; const frl = bar.data('EV-FRD-D0')\n"
           "  if (frl !== null && s.a === undefined) { s.a = bar.index; s.pv = 0 } }")
    assert door_lints.js_set_once(src)
    assert [x.code for x in door_lints.lints("js", src, "anchor at the most recent earnings report")] == ["first-event-latch"]
    moves = src.replace(" && s.a === undefined", "")                                        # CONTROL: re-anchors
    assert not door_lints.js_set_once(moves)
    first = ("compute(bar) { const s = bar.state; const days = bar.data('EV-FRD-D0')\n"
             "  if (s.anchor == null && days !== null) { s.anchor = bar.index; s.pv = 0 } }")               # round 5
    assert door_lints.js_set_once(first)
    latest = first.replace("EV-FRD-D0", "EV-FRL-D0")       # CONTROL: the LATEST-report read is blank before it
    assert door_lints.lints("js", latest, "anchor at the most recent earnings report") == []
    init = "compute(bar) { const s = bar.state\n  if (s.n == null) { s.n = 0 } }"                       # CONTROL: init
    assert not door_lints.js_set_once(init)


def test_THE_RULE_a_skipped_pine_run_still_says_what_the_chart_does_not_draw(monkeypatch):
    from api.services import door_verify_engine as dve
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    said = ["`bgcolor` (line 41): `bgcolor` (line 41) is not drawn: `bgcolor`'s colour is an expression this door cannot "
            "carry yet."]
    monkeypatch.setattr(dve, "run", lambda req, **k: {"ok": False, "skip": "other-symbol:bare", "withheld": said})
    v = dsv.verify_pine("//@version=5\nindicator('x')\nplot(close)\n", "market state background", {"sym": "AAPL", "tf": "D"})
    assert v.ran and [f.code for f in v.findings] == [dsv.PAINT_WITHHELD] and v.skipped == "engine:other-symbol:bare"
    monkeypatch.setattr(dve, "run", lambda req, **k: {"ok": False, "skip": "other-symbol:bare"})     # CONTROL
    w = dsv.verify_pine("//@version=5\nindicator('y')\nplot(open)\n", "plot", {"sym": "AAPL", "tf": "D"})
    assert not w.ran


def test_THE_FINDING_a_rolling_window_of_numbers_is_not_a_drawing_cap():
    """(gallery market-direction-ftd, graded 60) `if (s.dist.length > bar.input.distWin) s.dist.shift()` keeps 25
    distribution flags, no drawing; the reply was told "it keeps only the newest 25 drawings (setting: distWin)"."""
    from api.services import script_js_conversation as sjs
    rolling = ("indicator({ name: 'D', inputs: { distWin: { type: 'int', default: 25 } }, compute(bar) { const s = bar.state;"
               " s.dist ??= []; s.dist.push(bar.close < bar.open); if (s.dist.length > bar.input.distWin) s.dist.shift();"
               " return {} } })")
    assert sjs.drawing_cap_setting(rolling) is None and sjs.with_drawing_cap_note("Built.", rolling) == "Built."
    capped = rolling.replace("s.dist.push(bar.close < bar.open)", "s.dist.push(bar.label({ text: 'x' }))").replace(
        "s.dist.shift()", "bar.remove(s.dist.shift())")                                     # CONTROL: drawings removed
    assert sjs.drawing_cap_setting(capped) == (25, "drawings", "distWin")
