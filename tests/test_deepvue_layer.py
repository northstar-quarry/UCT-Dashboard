"""⭐⭐⭐ (2026-12-19, plan T1/T2: "take any indicator and see it exactly as it was") THE DEEPVUE LAYER. A Deepvue program
(``globalThis.indicator = {...}``) is ported with NO model (``script_server_lane.port_deepvue``): kept verbatim behind one
``indicator(deepvue(...))`` header read off its own definition, and run by the prelude's ``deepvue`` with a Deepvue-shaped
bar. The programs here are written for this test in Deepvue's documented API (``deepvue-SKILL.md``); none is copied."""
from __future__ import annotations

import math

import pytest

quickjs = pytest.importorskip("quickjs")

from api.services import alert_user_series as aus  # noqa: E402
from api.services import code_paste  # noqa: E402
from api.services import script_js_conversation as sjs  # noqa: E402
from api.services import script_server_lane as ssl  # noqa: E402

DAILY = [{"t": 1735776000 + 86400 * i, "o": 100.0 + i * 0.3 + 6 * math.sin(i / 7),
          "h": 103.0 + i * 0.3 + 6 * math.sin(i / 7) + i % 3, "l": 97.0 + i * 0.3 + 6 * math.sin(i / 7) - i % 2,
          "c": 100.5 + i * 0.3 + 6 * math.sin(i / 7) + (1 if i % 5 == 0 else -0.4), "v": 5000 + 37 * i} for i in range(150)]

#: a band cloud the way a Deepvue author writes it: params, panel, resolve() of daily bars, dashes, rgba, chars labels
CLOUD = """globalThis.indicator = {
  name: 'Band Cloud', shortName: 'BC', category: 'Volatility', panel: 'overlay',
  params: {
    len: { type: 'number', default: 20, min: 1, step: 1, label: 'Length', settingsTab: 'inputs', affects: ['compute'] },
    mult: { type: 'number', default: 2.5, min: 0.1, step: 0.1, label: 'Multiple' },
    mode: { type: 'select', default: 'b', options: [{ label: 'Wide', value: 'a' }, { label: 'Narrow', value: 'b' }], label: 'Mode' },
    showCloud: { type: 'boolean', default: true, label: 'Show cloud' },
  },
  outputs: {
    up: { type: 'line', color: '#EAB308', width: 2, label: 'Up', showPriceAxisLabel: true },
    dn: { type: 'line', color: 'rgba(239,68,68,0.4)', width: 1, dash: [4, 5], label: 'Down' },
    tag: { type: 'chars', color: '#F59E0B', location: 'absolute', size: 11, label: 'Tag' },
    cloud: { type: 'fill', between: ['up', 'dn'], color: 'rgba(234,179,8,0.15)', label: 'Cloud' },
  },
  resolve: (params) => ({ daily: { timeframe: '1D', gaps: 'raw', requiredHistory: params.len } }),
  computeWhileResolving: true,
  compute: (bar) => {
    const p = bar.params;
    const daily = bar.tf('daily');
    const out = { up: null, dn: null, tag: null, tag_y: null, cloud: null };
    if (daily.index < 0) return out;
    const sma = daily.ta.sma('close', p.len);
    const atr = daily.ta.atr(14);
    if (!Number.isFinite(sma) || !Number.isFinite(atr)) return out;
    const k = p.mode === 'a' ? p.mult * 2 : p.mult;
    out.up = sma + k * atr;
    out.dn = sma - k * atr;
    if (bar.isLast) { out.tag = `${k}X`; out.tag_y = out.up; }
    out.cloud = p.showCloud ? { color: 'rgba(234,179,8,0.4)' } : null;
    return out;
  },
};
"""


def _reads(rows, tf="D"):
    definition = {"id": "u_dvl", "compute": {"kind": "script", "symbols": [], "timeframes": ["D"], "data": []}}
    return aus._script_reads_supply(definition, aus._script_read_fns("u_dvl", definition), rows, tf)


def _sma(xs, n, i):
    return sum(xs[i - n + 1:i + 1]) / n if i >= n - 1 else None


def _atr(rows, n=14):
    tr = [rows[0]["h"] - rows[0]["l"]] + [max(r["h"] - r["l"], abs(r["h"] - p["c"]), abs(r["l"] - p["c"]))
                                         for p, r in zip(rows, rows[1:])]
    out = [None] * len(rows)
    for i in range(n - 1, len(rows)):
        out[i] = sum(tr[:n]) / n if i == n - 1 else (out[i - 1] * (n - 1) + tr[i]) / n
    return out


def test_THE_CASE_a_deepvue_program_runs_as_written_with_its_own_numbers_look_and_settings():
    ported = ssl.port_deepvue(CLOUD)
    src = ported["source"]
    assert src.startswith(ssl.DV_PORT_BANNER) and "globalThis.__dvDef =" in src and "globalThis.indicator" not in src
    assert CLOUD.split("\n", 1)[1].strip() in src                       # the program itself, verbatim after line one
    assert sjs.declared_timeframes(src) == ["D"]                       # the header is what every reader sees
    out = ssl.run(src, DAILY, reads=_reads(DAILY), raw_drawings=True)
    meta, cols = out["meta"], out["columns"]
    assert meta["pane"] == "price" and meta["name"] == "Band Cloud"
    assert meta["inputs"]["len"]["type"] == "int" and meta["inputs"]["mult"]["type"] == "float"
    assert meta["inputs"]["mode"] == {**meta["inputs"]["mode"], "type": "choice", "options": ["Wide", "Narrow"], "default": "Narrow"}
    assert meta["outputs"]["up"]["axisLabel"] is True and meta["outputs"]["dn"]["lineStyle"] == "dashed"
    assert meta["outputs"]["dn"]["color"] == "#EF444466" and meta["outputs"]["cloud"]["color"] == "#EAB30826"
    closes, atr = [r["c"] for r in DAILY], _atr(DAILY)
    worst = 0.0
    for i in range(len(DAILY)):
        s = _sma(closes, 20, i)
        if s is None or atr[i] is None:
            assert cols["up"][i] is None
            continue
        worst = max(worst, abs(cols["up"][i] - (s + 2.5 * atr[i])), abs(cols["dn"][i] - (s - 2.5 * atr[i])))
    assert worst < 1e-9
    assert [t["text"] for t in out["drawings"]["texts"]] == ["2.5X"]     # the chars tag, on the last bar only


def test_a_select_setting_hands_the_program_its_value_not_its_label():
    out = ssl.run(ssl.port_deepvue(CLOUD)["source"], DAILY, inputs={"mode": "Wide"}, reads=_reads(DAILY))
    closes, atr = [r["c"] for r in DAILY], _atr(DAILY)
    i = len(DAILY) - 1
    assert abs(out["columns"]["up"][i] - (_sma(closes, 20, i) + 5.0 * atr[i])) < 1e-9


HISTORY = """globalThis.indicator = {
  name: 'History forms', panel: 'pane', params: {},
  outputs: { avg: { type: 'line' }, rise: { type: 'line' }, since: { type: 'line' }, piv: { type: 'line' } },
  compute(bar) {
    const sma = bar.ta.sma('close', 5);
    const before = bar.prev('_s', 3);
    bar.set('_s', sma);
    const up = Number.isFinite(bar.close) && bar.close > bar.open;
    return { avg: sma, rise: Number.isFinite(before) && Number.isFinite(sma) ? sma - before : null,
             since: bar.ta.barssince(up, 'up'), piv: bar.ta.pivothigh('high', 2, 2) };
  },
};
"""


def test_deepvue_history_forms_prev_scalar_barssince_and_a_source_first_pivot():
    cols = ssl.run(ssl.port_deepvue(HISTORY)["source"], DAILY)["columns"]
    closes = [r["c"] for r in DAILY]
    for i in range(8, len(DAILY)):
        assert abs(cols["rise"][i] - (_sma(closes, 5, i) - _sma(closes, 5, i - 3))) < 1e-9
    last_up = None
    for i, r in enumerate(DAILY):
        if r["c"] > r["o"]:
            last_up = i
        assert cols["since"][i] == (None if last_up is None else i - last_up)
    native = ssl.run("indicator({ pane: 'own', outputs: { p: { type: 'line' } }, compute(bar) { return { p: bar.ta.pivothigh(2, 2, 'high') } } })", DAILY)
    assert cols["piv"] == native["columns"]["p"] and any(v is not None for v in cols["piv"])


DRAWS = """globalThis.indicator = {
  name: 'Every bar a label', panel: 'overlay', params: {}, outputs: { v: { type: 'line' } },
  compute(bar) { bar.label(bar.index, bar.high, 'x', { labelStyle: 'label_down', size: 10 }); return { v: bar.close }; },
};
"""


def test_drawings_without_ids_accumulate_and_the_oldest_give_way_at_the_cap():
    out = ssl.run(ssl.port_deepvue(DRAWS)["source"], DAILY, raw_drawings=True)
    cap = ssl.drawing_caps()["maxDrawings"]
    assert out["drawings"]["count"] == min(cap, len(DAILY))            # never a refusal of the whole run
    assert out["drawings"]["newest"]["x"] == len(DAILY) - 1


SESSION = """globalThis.indicator = {
  name: 'Premarket high', panel: 'overlay', params: {}, outputs: { pmh: { type: 'line' } },
  compute(bar) {
    if (!bar.isintraday) return { pmh: null };
    const d = bar.timepart(bar.time), key = d.year + '-' + d.month + '-' + d.dayofmonth, st = bar.state;
    if (st.key !== key) { st.key = key; st.hi = null; st.open = false; }
    const s = bar.sessionAt(bar.index);
    if (s === 'pre') st.hi = st.hi === null ? bar.high : Math.max(st.hi, bar.high);
    else if (s === 'regular') st.open = true;
    return { pmh: st.open && bar.session.ismarket ? st.hi : null };
  },
};
"""


def test_session_reads_resolution_flags_and_timepart_on_an_intraday_chart():
    rows = []
    for day in range(2):                                              # 04:00 to 16:00 New York, 5-minute bars
        for k in range(144):
            px = 100 + day + 0.01 * k + (2 if k == 30 else 0)
            rows.append({"t": 1736154000 + day * 86400 + k * 300, "o": px, "h": px + 0.2, "l": px - 0.2, "c": px, "v": 1000})
    col = ssl.run(ssl.port_deepvue(SESSION)["source"], rows)["columns"]["pmh"]
    first = next(i for i, v in enumerate(col) if v is not None)
    assert first == 66 and abs(col[first] - 102.5) < 1e-9             # the 09:30 bar, the 06:30 premarket high
    assert abs(col[-1] - 103.5) < 1e-9
    assert ssl.run(ssl.port_deepvue(SESSION)["source"], DAILY)["columns"]["pmh"] == [None] * len(DAILY)


def test_the_door_opens_a_deepvue_paste_as_written_with_no_model_call():
    trace: dict = {}
    answer = sjs.pasted_deepvue_turn(CLOUD, revision=3, contract_id="c", trace=trace)
    assert answer is not None and answer["model"] is None and answer["cost_usd"] == 0.0
    assert answer["reply"].startswith(code_paste.DV_PORT_REPLY)
    assert answer["script"]["name"] == "Band Cloud" and trace["js"]["deepvue_port"] is True
    assert ssl.dv_aliases(answer["script"]["source"]) == ["DAILY"]
    assert sjs.shape_problem(answer["script"]["source"]) is None       # bar.tf('daily') is declared by its alias


def test_CONTROL_what_the_layer_cannot_run_goes_to_the_writer_and_a_uct_program_is_not_deepvue():
    # (a program that reads another timeframe is only COMPILED by the door's first look; the chart's sandbox runs it)
    broken = CLOUD.replace("return out;\n  },\n};", "return out;\n  },,\n};")
    assert sjs.pasted_deepvue_turn(broken, revision=1, contract_id="c") is None
    assert not ssl.is_deepvue_program("indicator({ outputs: { v: { type: 'line' } }, compute(bar) { return { v: 1 } } })")
    assert not ssl.is_deepvue_program(CLOUD + "\n" + CLOUD)                 # two containers: not one program
    with pytest.raises(ssl.ScriptRefused):
        ssl.port_deepvue("const x = 1;")


def test_what_has_no_counterpart_is_named_never_dropped():
    odd = CLOUD.replace("showCloud: { type: 'boolean', default: true, label: 'Show cloud' },",
                        "showCloud: { type: 'boolean', default: true, label: 'Show cloud' },\n"
                        "    tf: { type: 'timeframe', default: '1D', label: 'Timeframe' },")
    notes = ssl.port_deepvue(odd)["notes"]
    assert any("Timeframe" in n for n in notes)
    assert "Where it can differ from Deepvue:" in code_paste.dv_port_reply(notes)


TABLES = """globalThis.indicator = {
  name: 'Tables', panel: 'overlay', params: {},
  outputs: { grid: { type: 'table', position: 'bottom_left', textSize: 12 } },
  compute(bar) {
    if (!bar.isLast) return { grid: null };
    bar.table('summary', 'top_right', 2, 2, { bgColor: '#101010', borderColor: 'darkRed', borderWidth: 2, frameColor: '#333333', frameWidth: 3, textSize: 14 })
      .cell(0, 0, 'ATR', { textColor: '#FFFFFF', bold: true, textAlign: 'right' }).cell(1, 0, '1.5', { bgColor: 'rgba(0,128,0,0.5)' }).cell(0, 1, 'x');
    return { grid: [{ column: 0, row: 0, text: 'decl' }] };
  },
};
"""


def test_deepvue_tables_the_builder_and_the_declared_form_draw_as_tables():
    out = ssl.run(ssl.port_deepvue(TABLES)["source"], DAILY, raw_drawings=True)
    tables = {t["id"]: t for t in out["drawings_raw"] if t.get("kind") == "table"}
    assert set(tables) == {"summary", "grid"}
    s = tables["summary"]
    assert s["props"]["position"] == "top_right" and s["props"]["border_color"] == "#8B0000"   # 'darkRed', any case
    cells = {(c["row"], c["col"]): c["props"] for c in s["cells"]}
    assert s["props"]["border_width"] == 2 and s["props"]["frame_color"] == "#333333" and s["props"]["frame_width"] == 3
    assert cells[(0, 0)]["text_formatting"] == "bold" and cells[(0, 0)]["text_halign"] == "right" and cells[(0, 0)]["text_size"] == 14
    assert cells[(0, 0)]["text"] == "ATR" and cells[(0, 1)]["bgcolor"] == "#00800080" and cells[(1, 0)]["text"] == "x"
    assert tables["grid"]["props"]["position"] == "bottom_left"
    assert out["drawings"]["tables"] == [[["ATR", "1.5"]]]               # what a reply reads off the summary table


MARKS = """globalThis.indicator = {
  name: 'Marks', panel: 'overlay', params: {},
  outputs: {
    up: { type: 'marker', shape: 'triangle_up', location: 'below_bar', color: '#26A69A', size: 9 },
    at: { type: 'marker', shape: 'circle', location: 'absolute', colors: { hot: { value: '#FF0000', label: 'Hot' }, cold: '#0000FF' } },
    paint: { type: 'barcolor', colors: { a: { value: '#FFA500', label: 'A' } } },
    ln: { type: 'line', color: '#2962FF', colors: { pos: '#00FF00', neg: '#FF0000' } },
  },
  compute(bar) {
    const up = bar.close > bar.open;
    return { up: up ? 1 : null, at: up ? bar.high : null, at_color: bar.index % 2 ? 'hot' : 'cold',
             paint: bar.index % 3 === 0 ? 'a' : null, ln: bar.close, ln_color: up ? 'pos' : 'neg' };
  },
};
"""


def _pack(hex_):
    """the lane's colour column value (prelude `__pack`: r + 256 g + 65536 b, opacity above)"""
    r, g, b = int(hex_[1:3], 16), int(hex_[3:5], 16), int(hex_[5:7], 16)
    return (255 - int(hex_[7:9], 16) if len(hex_) == 9 else 0) * 16777216 + b * 65536 + g * 256 + r


def test_deepvue_markers_barcolor_and_per_bar_colours_by_palette_key():
    out = ssl.run(ssl.port_deepvue(MARKS)["source"], DAILY)
    meta, cols = out["meta"]["outputs"], out["columns"]
    assert meta["up"]["type"] == "marker" and meta["up"]["shape"] == "triangleUp" and meta["up"]["position"] == "below"
    assert meta["at"]["position"] == "value" and meta["paint"]["type"] == "barcolor"
    for i, r in enumerate(DAILY):
        up = r["c"] > r["o"]
        assert bool(cols["up"][i]) == up
        assert (cols["at__at"][i] == r["h"]) if up else not cols["at"][i]  # a price marker's price, shown or not
        assert cols["paint"][i] == (_pack("#FFA500") if i % 3 == 0 else None)
        assert cols["ln__color"][i] == _pack("#00FF00" if up else "#FF0000")
        if up:
            assert cols["at__color"][i] == _pack("#FF0000" if i % 2 else "#0000FF")


CLOCKS = """globalThis.indicator = {
  name: 'Clocks', panel: 'pane', params: { src: { type: 'source', default: 'hl2' } },
  outputs: { dow: { type: 'line' }, pdow: { type: 'line' }, nd: { type: 'line' }, wk: { type: 'line' }, src: { type: 'line' },
             cnt: { type: 'line' }, conf: { type: 'line' }, mx: { type: 'line' }, day: { type: 'line' } },
  compute(bar) {
    return { dow: bar.dayOfWeek, pdow: bar.timepart().dayofweek, nd: bar.isNewDay ? 1 : 0, wk: bar.weekofyear,
             src: bar.source, cnt: bar.lastBarIndex, conf: bar.barstate.isconfirmed ? 1 : 0, mx: bar.ta.max('high'),
             day: bar.timeFor('1W') };
  },
};
"""


def test_deepvue_clocks_bar_getters_are_utc_timepart_is_pine_style_and_the_rest():
    import datetime as dt
    cols = ssl.run(ssl.port_deepvue(CLOCKS)["source"], DAILY)["columns"]
    hi = None
    for i, r in enumerate(DAILY):
        d = dt.datetime.fromtimestamp(r["t"], dt.timezone.utc)
        hi = r["h"] if hi is None else max(hi, r["h"])
        assert cols["dow"][i] == (d.weekday() + 1) % 7 and cols["pdow"][i] == (d.weekday() + 1) % 7 + 1
        assert cols["wk"][i] == d.isocalendar()[1] and cols["nd"][i] == 1
        assert abs(cols["src"][i] - (r["h"] + r["l"]) / 2) < 1e-9 and cols["cnt"][i] == len(DAILY) - 1
        assert cols["conf"][i] == (0 if i == len(DAILY) - 1 else 1) and cols["mx"][i] == hi
        monday = d - dt.timedelta(days=d.weekday())
        assert cols["day"][i] == monday.replace(hour=0).timestamp() * 1000


def test_a_container_in_a_wrapper_and_one_the_program_names_again_are_one_program():
    wrapped = "(function () {\n" + HISTORY + "})();\n"
    named = HISTORY + "\nconst again = globalThis.indicator.name;\n"
    base = ssl.run(ssl.port_deepvue(HISTORY)["source"], DAILY)["columns"]["avg"]
    assert ssl.run(ssl.port_deepvue(wrapped)["source"], DAILY)["columns"]["avg"] == base
    assert ssl.run(ssl.port_deepvue(named)["source"], DAILY)["columns"]["avg"] == base
    commented = "// this indicator (a note) is not a call\n" + HISTORY
    assert ssl.is_deepvue_program(commented)


LIVE = """globalThis.indicator = {
  name: 'Live resolve', panel: 'pane',
  params: { per: { type: 'select', default: 'Off', options: ['Off', 'Weekly'] } },
  outputs: { v: { type: 'line' } },
  resolve: (params) => params.per === 'Weekly' ? { src: { timeframe: '1W', gaps: 'raw' } } : {},
  compute(bar) {
    let s = null;
    try { s = bar.tf('src'); } catch (e) { return { v: -1 }; }
    return { v: s.close };
  },
};
"""


def test_requirements_follow_the_settings_and_every_choice_is_declared():
    src = ssl.port_deepvue(LIVE)["source"]
    assert sjs.declared_timeframes(src) == ["W"] and sjs.shape_problem(src) is None
    assert set(ssl.run(src, DAILY)["columns"]["v"]) == {-1}             # 'Off': no requirement, the program's own catch
    d = {"id": "u_dvl", "compute": {"kind": "script", "symbols": [], "timeframes": ["W"], "data": []}}
    reads = aus._script_reads_supply(d, aus._script_read_fns("u_dvl", d), DAILY, "D")
    on = ssl.run(src, DAILY, inputs={"per": "Weekly"}, reads=reads)["columns"]["v"]
    assert -1 not in on and any(v is not None for v in on)


BENCH_TA = """globalThis.indicator = {
  name: 'Benchmark TA', panel: 'pane', params: { benchmark: { type: 'symbol', default: 'SPY' } },
  outputs: { s: { type: 'line' }, a: { type: 'line' }, t: { type: 'line' } },
  resolve: (params) => ({ benchmark: { symbol: params.benchmark } }),
  compute(bar) {
    const b = bar.symbol('benchmark');
    return { s: b.ta.sma('close', 10), a: b.ta.atr(14), t: b.index >= 0 ? b.series.close[b.index] : null };
  },
};
"""


def test_ta_and_the_raw_series_of_another_symbol_are_computed_on_its_own_bars():
    bench = [{"h": 401 + 0.5 * i + 3 * math.sin(i / 5), "l": 398 + 0.5 * i + 3 * math.sin(i / 5),
              "c": 400 + 0.5 * i + 3 * math.sin(i / 5)} for i in range(len(DAILY))]
    pick = {"open": "c", "high": "h", "low": "l", "close": "c", "volume": "c"}
    src = ssl.port_deepvue(BENCH_TA)["source"]
    assert sjs.declared_symbols(src) == ["SPY"] and sjs.shape_problem(src) is None
    reads = {"symbols": ["SPY"], "timeframes": [], "read": lambda k: {"v": [b[pick[k.split("|")[2]]] for b in bench]}}
    cols = ssl.run(src, DAILY, reads=reads)["columns"]
    atr = _atr([{"h": b["h"], "l": b["l"], "c": b["c"]} for b in bench])
    for i in range(20, len(DAILY)):
        assert abs(cols["s"][i] - sum(b["c"] for b in bench[i - 9:i + 1]) / 10) < 1e-9
        assert abs(cols["a"][i] - atr[i]) < 1e-9 and cols["t"][i] == bench[i]["c"]


TWO = """globalThis.indicator = {
  name: 'Two-colour cloud', panel: 'overlay', params: {},
  outputs: {
    f: { type: 'line', color: '#2962FF' }, s: { type: 'line', color: '#FF9800' },
    hid: { type: 'line', color: '#FFFFFF', visible: false, label: 'Raw' },
    band: { type: 'fill', between: ['f', 's'], colors: { above: { value: '#26A69A33', label: 'Up' }, below: { value: '#EF535033', label: 'Down' } } },
  },
  compute(bar) { return { f: bar.ta.ema('close', 5), s: bar.ta.ema('close', 20), hid: bar.close }; },
};
"""


def test_a_two_colour_fill_follows_which_edge_is_on_top_and_a_hidden_output_is_not_drawn():
    ported = ssl.port_deepvue(TWO)
    out = ssl.run(ported["source"], DAILY)
    cols, meta = out["columns"], out["meta"]["outputs"]
    seen = set()
    for i in range(len(DAILY)):
        f, s = cols["f"][i], cols["s"][i]
        if f is None or s is None:
            continue
        seen.add(f >= s)
        assert cols["band__color"][i] == _pack("#26A69A33" if f >= s else "#EF535033")
    assert seen == {True, False}                                          # both colours are exercised
    assert meta["hid"]["type"] == "value" and any("'Raw' is hidden" in n for n in ported["notes"])


LEVELS = """globalThis.indicator = {
  name: 'Levels', panel: 'pane',
  params: { ob: { type: 'number', default: 70, label: 'Overbought' } },
  outputs: {
    rsi: { type: 'line', color: '#7E57C2' },
    obLine: { type: 'hline', valueParam: 'ob', color: '#787B86', dash: [4, 4] },
    mid: { type: 'hline', value: 50, color: '#787B86' },
    mom: { type: 'columns', colorUp: '#26A69A', colorDown: '#EF5350' },
    zone: { type: 'band', upper: 60, lower: 40, fillColor: '#2962FF22' },
    tag: { type: 'label', color: '#000000', textColor: '#FFFFFF', size: 10 },
    trend: { type: 'line_drawing', color: '#FFFFFF' },
  },
  compute(bar) {
    const rsi = bar.ta.rsi('close', 14);
    return { rsi, mom: bar.ta.change('close', 1), tag: bar.isLast ? 'end' : null, tag_y: bar.isLast ? rsi : null };
  },
};
"""


def test_levels_columns_bands_and_label_outputs_draw_as_deepvue_declares_them():
    ported = ssl.port_deepvue(LEVELS)
    assert ported["notes"] == [] and "line_drawing" not in str(ported["notes"])
    out = ssl.run(ported["source"], DAILY, raw_drawings=True)
    meta, cols = out["meta"]["outputs"], out["columns"]
    assert meta["obLine"]["type"] == "hline" and meta["obLine"]["price"] == "ob" and meta["mid"]["price"] == 50
    assert meta["obLine"]["lineStyle"] == "dashed"
    assert meta["mom"]["type"] == "histogram" and meta["zone"]["type"] == "fill"
    for i in range(1, len(DAILY)):
        ch = DAILY[i]["c"] - DAILY[i - 1]["c"]
        assert cols["mom__color"][i] == _pack("#26A69A" if ch >= 0 else "#EF5350")
        assert cols["zoneUpper"][i] == 60 and cols["zoneLower"][i] == 40
    labels = [d for d in out["drawings_raw"] if d.get("kind") == "label"]
    assert [d["props"]["text"] for d in labels] == ["end"] and labels[0]["props"]["x"] == len(DAILY) - 1


WORDS = """globalThis.indicator = {
  name: 'Words', panel: 'overlay',
  params: { caption: { type: 'text', default: 'Breakout', label: 'Caption' }, src: { type: 'source', default: 'hlcc4' } },
  outputs: { m: { type: 'line' } },
  compute(bar) {
    if (bar.isLast) bar.label(bar.index, bar.high, bar.params.caption);
    return { m: bar.ta.sma(bar.params.src, 3) };
  },
};
"""


def test_a_text_setting_is_the_members_words_and_hlcc4_is_a_source():
    src = ssl.port_deepvue(WORDS)["source"]
    out = ssl.run(src, DAILY, raw_drawings=True)
    assert out["meta"]["inputs"]["caption"] == {**out["meta"]["inputs"]["caption"], "type": "text", "default": "Breakout"}
    assert [d["props"]["text"] for d in out["drawings_raw"] if d.get("kind") == "label"] == ["Breakout"]
    mine = ssl.run(src, DAILY, inputs={"caption": "Mine"}, raw_drawings=True)
    assert [d["props"]["text"] for d in mine["drawings_raw"] if d.get("kind") == "label"] == ["Mine"]
    h4 = [(r["h"] + r["l"] + 2 * r["c"]) / 4 for r in DAILY]
    assert abs(out["columns"]["m"][10] - sum(h4[8:11]) / 3) < 1e-9


def test_a_programs_own_opening_comments_and_helpers_are_not_the_members_instruction():
    helper = "const twice = (x) => 2 * x;\n" + HISTORY
    commented = "/**\n * Swing helper\n * Add it to any chart.\n */\n" + HISTORY
    for src in (helper, commented):
        assert not sjs.deepvue_instructed(src)
        assert sjs.pasted_deepvue_turn(src, revision=1, contract_id="c") is not None
    # CONTROL: the member's own words above the code are an instruction (the writer edits the port)
    assert sjs.deepvue_instructed("Can you make the average blue?\n" + HISTORY)


NUDGE = """globalThis.indicator = {
  name: 'Nudge', panel: 'overlay', params: {}, outputs: {},
  compute(bar) {
    if (!bar.isLast) return {};
    bar.label(bar.index, bar.high, 'hi', { labelStyle: 'label_center', offsetX: 6, offsetY: -4, bold: true });
    bar.table('t', 'top_left', 1, 1, { borderWidth: 0, frameWidth: 0 }).cell(0, 0, 'x');
    return {};
  },
};
"""


def test_a_label_nudge_and_style_reach_the_drawing_and_a_zero_table_border_is_none_not_a_refusal():
    out = ssl.run(ssl.port_deepvue(NUDGE)["source"], DAILY, raw_drawings=True)
    label = next(d for d in out["drawings_raw"] if d.get("kind") == "label")["props"]
    assert label["offset_x"] == 6 and label["offset_y"] == -4 and label["style"] == "label_center"
    assert label["text_formatting"] == "bold"
    table = next(d for d in out["drawings_raw"] if d.get("kind") == "table")["props"]
    assert table["border_width"] == 0 and table["frame_width"] == 0
    # CONTROL: a LINE's width is still 1 to 10 (the lane's own rule, unchanged)
    bad = "indicator({ outputs: { v: { type: 'line' } }, compute(bar) { if (bar.isLast) bar.line('l', 0, 1, 1, 1, { width: 0 }); return { v: 1 } } })"
    with pytest.raises(ssl.ScriptRefused):
        ssl.run(bad, DAILY)
