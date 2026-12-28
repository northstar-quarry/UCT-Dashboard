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
    # (2026-12-21) the 252 is a setting here: written as a bare number it is also `hardcoded-asked` (the member named it)
    pine = "//@version=5\nindicator('d')\nn = input.int(252, 'Lookback')\nplot((close / ta.highest(high, n)[1] - 1) * 100)\n"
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



def test_THE_SENTENCE_names_a_setting_as_the_member_sees_it():
    """(2026-12-14, set d picture-D003) the member was shown "its setting `h` changes nothing": a code key"""
    said = [x.sentence for x in door_lints.lints("js", JS_INERT, "compare with the index") if x.code == "inert-setting"]
    assert said == ['its setting "Index" changes nothing on the chart']
    pine = "//@version=5\nindicator('p')\nlen = input.int(20, 'Length')\nlvl = input.float(5, title = 'Level')\nplot(ta.sma(close, len))\n"
    assert door_lints.setting_name("pine", pine, "lvl") == '"Level"'
    assert door_lints.setting_name("pine", pine, "len") == '"Length"'
    assert door_lints.setting_name("js", JS_INERT.replace("label: 'Index'", "x: 1"), "idx") == "`idx`"  # CONTROL: no label


JS_LEVEL = ("indicator({ name: 'Chop', pane: 'own', inputs: {\n    hi: { type: 'float', default: 61.8, label: 'Choppy level' },\n  },\n"
            "  outputs: { chop: { type: 'line' }, up: { type: 'hline', price: 61.8 } },\n"
            "  compute(bar) { return { chop: bar.close } } })")


def test_THE_LINT_a_guide_drawn_at_a_setting_reads_it():
    """(2026-12-11, lane U: volatility_regime-005) an hline whose price NAMES the input moves with it, so the input is
    read; a literal guide at the same number is not"""
    assert door_lints.inert_settings("js", JS_LEVEL) == ["hi"]
    assert door_lints.inert_settings("js", JS_LEVEL.replace("price: 61.8", "price: 'hi'")) == []
    assert door_lints.inert_settings("js", JS_LEVEL.replace("price: 61.8", 'price: "hi"')) == []


JS_READS = ("indicator({ name: 'r', inputs: {}, data: ['CBOE:VVIX'], symbols: ['SPY'], timeframes: [],\n"
            "  outputs: { x: { type: 'line' } }, compute(bar) { return { x: bar.symbol('SPY', 'close') } } })")


def test_THE_SUPPLY_a_script_that_declares_reads_is_given_them_as_the_alert_lane_gives_them(monkeypatch):
    from api.services import alert_user_series as aus
    # the ALERT LANE's supply is what this pins, on a read that lane has always answered ('CBOE:VVIX'). It read
    # 'FRED:DGS10', which the check reads off the chart-reads route or not at all (2026-12-20, #5583; 2026-12-27)
    monkeypatch.setattr(dsv, "market_read", lambda did: False)
    asked = {}
    monkeypatch.setattr(aus, "_script_read_fns", lambda d, definition: asked.setdefault("reads", definition) and {"k": 1})
    monkeypatch.setattr(aus, "_script_data_fns", lambda d, definition: {"CBOE:VVIX": object()})
    monkeypatch.setattr(aus, "_script_reads_supply", lambda definition, fns, rows, tf, **_k: {"symbols": ["SPY"], "read": len})
    monkeypatch.setattr(aus, "_script_data_supply", lambda fns, rows, tf, sym: {"CBOE:VVIX": [None] * len(rows)})
    kw = dsv.js_supply(JS_READS, "AAPL", "D")(LONG[:300])
    assert asked["reads"]["compute"] == {"symbols": ["SPY"], "timeframes": [], "data": ["CBOE:VVIX"]}
    assert kw["reads"]["symbols"] == ["SPY"] and len(kw["data_columns"]["CBOE:VVIX"]) == 300
    assert dsv.js_supply("indicator({ compute(bar) { return {} } })", "AAPL", "D")(LONG) == {}   # CONTROL: none declared

    def refuse(d, definition):
        raise aus.AdmissionRefused("withheld", "no such read")
    monkeypatch.setattr(aus, "_script_read_fns", refuse)
    assert dsv.js_supply(JS_READS, "AAPL", "D") is None                                         # CONTROL: unsuppliable


def test_THE_SUPPLY_a_market_wide_series_off_the_chart_reads_route_is_not_handed_to_the_alert_lane(monkeypatch):
    """(2026-12-27) the alert lane answers the Breadth Library and the economic series now, building one cold when it
    must; a member's check never waits for that. With the chart-reads route off, such a read is not supplied."""
    from api.services import alert_user_series as aus

    calls = []

    def asked(d, definition):          # (recorded, never raised: `js_supply` reads any error as "not supplied")
        calls.append(definition)
        return {}
    monkeypatch.setattr(dsv, "market_read", lambda did: False)
    monkeypatch.setattr(aus, "_script_data_fns", asked)
    monkeypatch.setattr(aus, "_script_read_fns", lambda d, definition: {})
    for did in ("FRED:DGS10", "ECON:UST10Y2Y", "NYSE:ADV"):
        assert dsv.js_supply(JS_READS.replace("CBOE:VVIX", did), "AAPL", "D") is None, did
    assert calls == []


# ⭐⭐ (2026-12-15, failure map class 18) a helper's length written as a number in compute is a setting the member cannot change
def test_THE_LINT_a_hardcoded_length_is_found_and_said_with_its_call():
    src = ("indicator({ inputs: { len: { type: 'int', default: 20, label: 'Average length' } }, compute(bar) {\n"
           "  const r = bar.ta.rsi('close', 14); const a = bar.ta.sma('close', bar.input.len); const t = bar.ta.atr(10)\n"
           "  const c = bar.ta.change('close', 1); return { r, a, t, c } } })")
    assert door_lints.hardcoded_lengths("js", src) == ["`bar.ta.rsi('close', 14)`", "`bar.ta.atr(10)`"]
    found = [x for x in door_lints.lints("js", src, "rsi and atr") if x.code == "hardcoded-length"]
    assert found and "fixed in the code" in found[0].sentence
    settled = src.replace("bar.ta.rsi('close', 14)", "bar.ta.rsi('close', bar.input.len)").replace("bar.ta.atr(10)", "bar.ta.atr(bar.input.len)")
    assert door_lints.hardcoded_lengths("js", settled) == []                   # CONTROL: lengths that are settings
    assert door_lints.hardcoded_lengths("pine", src) == []                     # CONTROL: the JavaScript lane only


def test_the_bar_is_whatever_compute_names_it():
    """(2026-12-16, set d picture-D002 / D003) `compute(b){const I=b.input ... I.len}`: the alias reads the setting."""
    short = ("indicator({name:'x',inputs:{len:{type:'int',default:50}},outputs:{e:{type:'line'}},"
             "compute(b){const I=b.input,n=I.len;return{e:b.ta.sma('close',n)}}})")
    assert door_lints.inert_settings("js", short) == []
    unpacked = short.replace("const I=b.input,n=I.len;", "const {len:n}=b.input;")
    assert door_lints.inert_settings("js", unpacked) == []
    dead = short.replace("const I=b.input,n=I.len;", "const n=20;")                    # CONTROL: still found
    assert door_lints.inert_settings("js", dead) == ["len"]
    other = short.replace("const I=b.input,n=I.len;", "const I=q.input,n=20;")         # CONTROL: another object's .input is no alias
    assert door_lints.inert_settings("js", other) == ["len"]


def test_the_length_slot_of_a_helper_is_read_from_the_table_the_writer_is_shown():
    """(2026-12-16) The check named 32 helpers by hand; the table is the one list. A helper whose row says `len` is
    checked at that position, and one with no length is not."""
    from api.services import door_lints as dl
    assert dl._LEN_AT["sma"] == 1 and dl._LEN_AT["atr"] == 0 and dl._LEN_AT["correlation"] == 2
    assert "vwap" not in dl._LEN_AT and "obv" not in dl._LEN_AT
    src = "indicator({name:'x',inputs:{},outputs:{a:{type:'line'}},compute(bar){return {a: bar.ta.correlation('close','volume', 30)}}})"
    assert dl.hardcoded_lengths("js", src) == ["`bar.ta.correlation('close','volume', 30)`"]


def test_a_flag_the_program_sets_back_is_not_a_first_event_latch():
    """(2026-12-20, set N N155) a breakout trade opened `if (brk && !s.inTrade) { s.inTrade = true }` and closed on its stop
    (`s.inTrade = false`) takes every trade: the self-check called it a first-event latch. A flag never set back still is."""
    from api.services import door_lints
    ask = "mark the latest breakout with an entry, a stop at the last swing low and a target"
    trade = ("compute(bar) { const s = bar.state; const brk = bar.close > bar.ta.highest('high', 20);\n"
             "  if (brk && !s.inTrade) { s.inTrade = true; s.entry = bar.close }\n"
             "  if (s.inTrade && bar.low < s.stop) { s.inTrade = false } }")
    assert not any(x.code == "first-event-latch" for x in door_lints.lints("js", trade, ask))
    latch = trade.replace("s.inTrade = false", "s.done = 1")
    assert any(x.code == "first-event-latch" for x in door_lints.lints("js", latch, ask))
    once = "compute(bar) { const s = bar.state; if (brk && s.a === undefined) { s.a = bar.index } }"
    assert door_lints.js_set_once(once) and not door_lints.js_set_once(once + " if (x) { s.a = undefined }")


def test_a_setting_read_by_a_built_key_is_never_called_inert():
    """(2026-12-20, set N N088) `const t = i['t' + n]` in a loop over 20/50/100/200 reads t20..t200: the member was told they
    "change nothing on the chart". A plain quoted name still counts as reading that one setting only."""
    from api.services import door_lints
    head = ("indicator({\n  inputs: {\n    t20: { type: 'choice', options: ['SMA', 'EMA'], default: 'SMA' },\n"
            "    k20: { type: 'float', default: 2 },\n  },\n  outputs: {},\n  compute(bar) { const i = bar.input; ")
    assert door_lints.inert_settings("js", head + "for (const n of [20]) { const t = i['t' + n] } } })") == []
    assert door_lints.inert_settings("js", head + "const t = i['t20'] } })") == ["k20"]
    assert door_lints.inert_settings("js", head + "const t = i[`t${20}`] } })") == []
