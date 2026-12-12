"""(2026-12-11) Two classes of the door's self-check:

* A SILENCE IS CONFIRMED ON THE CHART'S HISTORY (1,200-idea eval fix #3, 27 FAIL items): on the check's 260 daily bars a
  long warm-up read "has no value on any bar", "never fired", "draw nothing" while the chart's ~1,500 bars draw it, and
  the reply repeated the false finding. A silence finding is kept only when a run on the longer history agrees; a
  last-bar readout is never "sparse".
* TWO LINTS ON THE BUILD ITSELF (`door_lints`), every lane, also when the run was skipped: a distance from the high
  read one bar back (high-52w-proximity, three rounds), and a "latest event" anchor latched on the first
  (anchored-vwap-earnings, three rounds)."""
from __future__ import annotations

import math

from api.services import door_lints
from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve
from tests.test_door_verify_every_lane import CHART, _bars

LONG = _bars(1500)


def _stub(monkeypatch, empty_on_long):
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(LONG[-260:]))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(LONG[-cap:]))

    def run(req, **k):
        n = len(req["bars"])
        col = [None] * n if (n <= 260 or empty_on_long) else [None] * 1200 + [1.0 + i % 7 for i in range(n - 1200)]
        return {"ok": True, "meta": {"pane": "pane", "outputs": {"x": {"type": "line", "label": "x"}}},
                "columns": {"x": col}, "prefix": None}
    monkeypatch.setattr(dve, "run", run)


def test_THE_FINDING_a_warm_up_longer_than_the_check_is_not_an_empty_plot(monkeypatch):
    _stub(monkeypatch, empty_on_long=False)
    v = dsv.verify_pine("//@version=5\nindicator('x')\nplot(ta.sma(close, 1200))\n", "plot it", CHART)
    assert v.ran and v.findings == [] and v.facts["bars"] == 1500


def test_CONTROL_an_empty_plot_on_the_whole_history_is_still_said(monkeypatch):
    _stub(monkeypatch, empty_on_long=True)
    v = dsv.verify_pine("//@version=5\nindicator('x')\nplot(na)\n", "plot it", CHART)
    assert [f.code for f in v.findings] == ["plots-empty"]


def test_THE_RULE_a_last_bar_readout_is_not_sparse():
    assert not dsv._sparse([None] * 259 + [349.7])                                      # a POC on the last bar
    assert dsv._sparse([None] * 100 + [1.0] + [None] * 159)                             # CONTROL: one lost value


ENVELOPE = {"ops": [{"op": "create", "outputs": [{"key": "dd", "tree": {"type": "op", "name": "-", "args": [
    {"type": "series", "name": "close"},
    {"type": "offset", "value": 1, "args": [{"type": "call", "name": "highest", "args": [
        {"type": "series", "name": "high"}, {"type": "num", "value": 252}]}]}]}}]}]}
DIST = "Plot how far the close is below the highest high of the last 252 bars, as a percent (0 means at the high)"
JS_LATCH = ("compute(bar) { const s = bar.state; const frl = bar.data('EV-FRD-D0')\n"
            "  if (frl !== null && !s.earn) { s.earn = true; s.pv = 0 } }")
JS_MOVES = "compute(bar) { const s = bar.state; const frl = bar.data('EV-FRD-D0')\n  if (frl !== null) { s.pv = 0 } }"
PINE_LATCH = ("//@version=5\nindicator('a')\nvar bool done = false\nev = ta.change(time('W')) != 0\n"
              "if ev and not done\n    done := true\nplot(close)\n")
LATEST = "Draw an anchored VWAP that starts on the bar of the most recent earnings report"


def test_THE_LINT_a_distance_from_the_high_read_one_bar_back():
    assert [x.code for x in door_lints.lints("formula", ENVELOPE, DIST)] == ["from-high-lagged"]
    pine = "//@version=5\nindicator('d')\nplot((close / ta.highest(high, 252)[1] - 1) * 100)\n"
    assert [x.code for x in door_lints.lints("pine", pine, DIST)] == ["from-high-lagged"]
    assert door_lints.lints("formula", ENVELOPE, "mark a close above the prior 252-bar high") == []   # CONTROL: a break
    assert door_lints.lints("pine", pine.replace("[1]", ""), DIST) == []                              # CONTROL: fixed


def test_THE_LINT_a_latest_event_anchor_latched_on_the_first():
    assert [x.code for x in door_lints.lints("js", JS_LATCH, LATEST)] == ["first-event-latch"]
    assert [x.code for x in door_lints.lints("pine", PINE_LATCH, LATEST)] == ["first-event-latch"]
    # (2026-12-11, gallery blind grade b32a7a, coordinator ruling) re-anchoring at EVERY report is a different
    # indicator: an anchored line from the latest report is one line from the latest-only read
    assert [x.code for x in door_lints.lints("js", JS_MOVES, LATEST)] == ["anchor-moves"]
    assert door_lints.lints("js", JS_MOVES.replace("EV-FRD-D0", "EV-FRL-D0"), LATEST) == []  # CONTROL: the latest read
    assert door_lints.lints("js", JS_LATCH, "mark the first earnings report on the chart") == []      # CONTROL: first


def test_THE_RULE_a_lint_is_a_finding_even_when_the_run_was_skipped(monkeypatch):
    monkeypatch.setattr(dsv, "_verify_js", lambda *a, **k: dsv.Verdict(skipped="declares-reads"))
    v = dsv.verify_js(JS_LATCH, LATEST, CHART)
    assert v.ran and [f.code for f in v.findings] == ["first-event-latch"] and v.skipped == "declares-reads"
    assert "NEWEST one" in dsv.repair_note(v.facts, v.findings) and "EV-FRL-D0" in dsv.repair_note(v.facts, v.findings)
    assert math.isfinite(len(dsv.skips()))


JS_INERT = ("indicator({ name: 'RS', inputs: {\n    idx: { type: 'string', default: 'SPY', label: 'Index' },\n"
            "    pct: { type: 'float', default: 3, label: 'Pullback %' },\n  },\n  symbols: ['SPY'],\n"
            "  compute(bar) { const i = bar.input\n    return { x: bar.symbol('SPY', 'close') * i.pct } } })")


def test_THE_LINT_a_setting_the_code_never_reads():
    """(slice relative_strength-007: "SPY, changeable" over an `idx` input the code never read; lane_specific-007)"""
    assert door_lints.inert_settings("js", JS_INERT) == ["idx"]
    assert [x.code for x in door_lints.lints("js", JS_INERT, "compare with the index")] == ["inert-setting"]
    read = JS_INERT.replace("bar.symbol('SPY', 'close')", "bar.symbol('SPY', 'close') + (i.idx ? 0 : 0)")
    assert door_lints.inert_settings("js", read) == []                                       # CONTROL: an alias reads
    unpacked = JS_INERT.replace("const i = bar.input", "const { idx, pct } = bar.input").replace("i.pct", "pct")
    assert door_lints.inert_settings("js", unpacked) == []                                   # CONTROL: destructured
    pine = "//@version=5\nindicator('p')\nlen = input.int(20, 'Length')\nlvl = input.float(5, 'Level')\nplot(ta.sma(close, len))\n"
    assert door_lints.inert_settings("pine", pine) == ["lvl"]


JS_LEVEL = ("indicator({ name: 'Chop', pane: 'own', inputs: {\n    hi: { type: 'float', default: 61.8, label: 'Choppy level' },\n  },\n"
            "  outputs: { chop: { type: 'line' }, up: { type: 'hline', price: 61.8 } },\n"
            "  compute(bar) { return { chop: bar.close } } })")


def test_THE_LINT_a_guide_drawn_at_a_setting_reads_it():
    """(2026-12-11, lane U: volatility_regime-005) an hline whose price NAMES the input moves with it, so the input is
    read; a literal guide at the same number is not"""
    assert door_lints.inert_settings("js", JS_LEVEL) == ["hi"]
    assert door_lints.inert_settings("js", JS_LEVEL.replace("price: 61.8", "price: 'hi'")) == []
    assert door_lints.inert_settings("js", JS_LEVEL.replace("price: 61.8", 'price: "hi"')) == []


def test_THE_LINT_a_guide_that_repeats_a_setting_as_a_number():
    """(2026-12-12, lane U) the setting is read elsewhere, so it is not inert, and its own guide line still never moves"""
    read = JS_LEVEL.replace("chop: bar.close", "chop: bar.close > bar.input.hi ? 1 : 0")
    assert door_lints.inert_settings("js", read) == []
    assert [x.code for x in door_lints.lints("js", read, "chop")] == ["literal-beside-setting"]
    assert door_lints.lints("js", read.replace("price: 61.8", "price: 'hi'"), "chop") == []    # CONTROL: it names the input
    assert door_lints.lints("js", read.replace("price: 61.8", "price: 50"), "chop") == []      # CONTROL: another number
    pine = "//@version=5\nindicator('p')\nob = input.int(70, 'OB')\nr = ta.rsi(close, 14)\nplot(r > ob ? 1 : 0)\nhline(70)\n"
    assert door_lints.literal_beside_setting("pine", pine) == ["ob"]
    assert door_lints.literal_beside_setting("pine", pine.replace("hline(70)", "hline(ob)")) == []
    zero = pine.replace("70", "0")
    assert door_lints.literal_beside_setting("pine", zero) == []                                  # CONTROL: a zero line


JS_READS = ("indicator({ name: 'r', inputs: {}, data: ['EV-FRL-D0'], symbols: ['SPY'], timeframes: [],\n"
            "  outputs: { x: { type: 'line' } }, compute(bar) { return { x: bar.symbol('SPY', 'close') } } })")


def test_THE_SUPPLY_a_script_that_declares_reads_is_given_them_as_the_alert_lane_gives_them(monkeypatch):
    from api.services import alert_user_series as aus
    asked = {}
    monkeypatch.setattr(aus, "_script_read_fns", lambda d, definition: asked.setdefault("reads", definition) and {"k": 1})
    monkeypatch.setattr(aus, "_script_data_fns", lambda d, definition: {"EV-FRL-D0": object()})
    monkeypatch.setattr(aus, "_script_reads_supply", lambda definition, fns, rows, tf: {"symbols": ["SPY"], "read": len})
    monkeypatch.setattr(aus, "_script_data_supply", lambda fns, rows, tf, sym: {"EV-FRL-D0": [None] * len(rows)})
    kw = dsv.js_supply(JS_READS, "AAPL", "D")(LONG[:300])
    assert asked["reads"]["compute"] == {"symbols": ["SPY"], "timeframes": [], "data": ["EV-FRL-D0"]}
    assert kw["reads"]["symbols"] == ["SPY"] and len(kw["data_columns"]["EV-FRL-D0"]) == 300
    assert dsv.js_supply("indicator({ compute(bar) { return {} } })", "AAPL", "D")(LONG) == {}   # CONTROL: none declared

    def refuse(d, definition):
        raise aus.AdmissionRefused("withheld", "no such read")
    monkeypatch.setattr(aus, "_script_read_fns", refuse)
    assert dsv.js_supply(JS_READS, "AAPL", "D") is None                                         # CONTROL: unsuppliable
