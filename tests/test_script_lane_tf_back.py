"""⭐⭐ (2026-12-13, path 69-99 M3) A JAVASCRIPT READ k CLOSED PERIODS BACK, ON THE SERVER: ``bar.tf(code, src, k)``.

The chart reads it as the formula lane's ``tf(src[k], code)`` (``app/.../jsLaneTfBack.test.js``); the server's lanes (the
alert lane and the door's self-check) read the very same tree, so a script the chart draws is armed and checked on the
same values. A run gathers every read it needs in ONE round (a key not held yet reads as an empty column), so a script
reading 45 daily values is never refused for running out of rounds.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from api.services import alert_user_series as aus
from api.services import ast_interpret
from api.services import script_server_lane as ssl

ROOT = Path(__file__).resolve().parents[1]
FX = json.loads((ROOT / "tests/fixtures/ast/p5_cross_context_parity.json").read_text("utf-8"))
CROSS = json.loads((ROOT / "app/src/components/chart/builder/authoring/crossContext.json").read_text("utf-8"))
DEF_ID = "u_b2b2b2b2b2b2"


def _same(got, want):
    assert len(got) == len(want)
    for i, (g, w) in enumerate(zip(got, want)):
        if w is None or (isinstance(w, float) and math.isnan(w)):
            assert g is None, i
        else:
            assert g is not None and abs(g - w) < 1e-9, i


def _formula(tree):
    return [None if (v is None or (isinstance(v, float) and math.isnan(v))) else v
            for v in ast_interpret.interpret(tree, FX["bars"])]


def test_the_key_and_the_tree_are_the_charts_spelling_from_the_one_bounds_file():
    assert ssl.read_back_max() == CROSS["scriptReadBackMax"]
    assert ssl.read_key("", "D", "close", 3) == "|D|close|3" and ssl.read_key("", "D", "close") == "|D|close"
    assert ssl.parse_read_key("|D|close|3") == {"base": "|D|close", "sym": "", "tf": "D", "field": "close", "back": 3}
    assert ssl.parse_read_key("|D|close|0") is None
    assert ssl.parse_read_key(f"|D|close|{CROSS['scriptReadBackMax'] + 1}") is None
    assert ssl.read_tree("", "D", "high", 2) == {"type": "tf", "value": "D", "args": [
        {"type": "offset", "value": 2, "args": [{"type": "series", "name": "high"}]}]}


@pytest.fixture
def qjs():
    return pytest.importorskip("quickjs")


SRC = ("indicator({ timeframes: ['W'], outputs: { w0: {}, w1: {}, w3: {} }, compute(bar) { "
       "return { w0: bar.tf('W', 'close'), w1: bar.tf('W', 'close', 1), w3: bar.tf('W', 'close', 3) } } })")


def test_a_read_k_weeks_back_is_the_formula_lanes_and_one_round_gathers_every_read(qjs):
    d = {"id": DEF_ID, "compute": {"kind": "script", "source": SRC, "timeframes": ["W"]},
         "plots": [{"key": k, "style": "line"} for k in ("w0", "w1", "w3")], "inputs": []}
    supply = aus._script_reads_supply(d, aus._script_read_fns(DEF_ID, d), FX["bars"], FX["tf"])
    asked = []
    read = supply["read"]
    supply = {**supply, "read": lambda key: asked.append(key) or read(key)}
    r = ssl.run(SRC, FX["bars"], {}, supply)
    for key, k in (("w0", 0), ("w1", 1), ("w3", 3)):
        want = _formula(ssl.read_tree("", "W", "close", k))
        assert any(v is not None for v in want)
        _same(r["columns"][key], want)
    # each once: one round asked all three, and with them the read-ahead (`ssl.with_reads_ahead`, 2026-12-21 #5685)
    need = ["|W|close", "|W|close|1", "|W|close|3"]
    assert len(asked) == len(set(asked)), sorted(asked)
    assert set(asked) == set(ssl.with_reads_ahead(need)), sorted(set(asked) ^ set(ssl.with_reads_ahead(need)))


def test_k_out_of_range_is_refused_by_name(qjs):
    src = "indicator({ timeframes: ['W'], outputs: { a: {} }, compute(bar) { return { a: bar.tf('W', 'close', -1) } } })"
    d = {"id": DEF_ID, "compute": {"kind": "script", "source": src, "timeframes": ["W"]}, "plots": [{"key": "a"}], "inputs": []}
    with pytest.raises(ssl.ScriptRefused) as e:
        ssl.run(src, FX["bars"], {}, aus._script_reads_supply(d, aus._script_read_fns(DEF_ID, d), FX["bars"], FX["tf"]))
    assert e.value.guard == "script:tf-back"


def test_a_read_back_of_an_undeclared_timeframe_is_still_undeclared(qjs):
    src = ("indicator({ timeframes: ['W'], outputs: { a: {} }, compute(bar) { "
           "return { a: JSON.parse(__hostRead('|M|close|2')).v ? 1 : 0 } } })")
    with pytest.raises(ssl.ScriptRefused) as e:
        ssl.run(src, FX["bars"], {}, {"symbols": [], "timeframes": ["W"], "read": lambda k: {"v": [1.0] * len(FX["bars"])}})
    assert e.value.guard == ssl.GUARD_READS_UNDECLARED


def test_the_picture_the_door_checks_draws_a_shifted_line_and_a_marker_at_its_price():
    """The self-check's picture (``picture_render``) draws the two new outputs as the chart does, never crashes on them."""
    pytest.importorskip("matplotlib")
    from api.services import picture_render as pr
    bars = [{"o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1} for i in range(40)]
    meta = {"pane": "own", "outputs": {"lag": {"type": "line", "color": "#7e57c2", "offset": -5},
                                       "on": {"type": "marker", "position": "value", "shape": "square", "size": 1.5}}}
    cols = {"lag": [b["c"] for b in bars], "on": [1 if i % 3 == 0 else None for i in range(40)],
            "on__at": [0.0 if i % 3 == 0 else None for i in range(40)]}
    png = pr.render_png(bars, meta, cols, [])
    assert isinstance(png, (bytes, bytearray)) and png[:4] == b"\x89PNG"


def test_the_inside_read_key_and_tree_are_the_charts_spelling():
    """(2026-12-20, SEC-15 measured on Deepvue) ``|D|<field>|now``: a Deepvue daily read of the day the bar is inside, a
    daily read only, allowed where the declared read is (``scriptReads.js::parseReadKey`` / ``readTree``, the same rules:
    ``jsLaneDeepvueDailyInside.test.js``)."""
    assert ssl.read_key("", "D", "sma(close,50)", 0, True) == "|D|sma(close,50)|now"
    assert ssl.parse_read_key("|D|sma(close,50)|now") == {"base": "|D|close", "sym": "", "tf": "D", "field": "sma(close,50)",
                                                          "back": 0, "inside": True, "helper": True}
    assert ssl.parse_read_key("|D|close|now") == {"base": "|D|close", "sym": "", "tf": "D", "field": "close", "back": 0,
                                                  "inside": True}
    # (2026-12-21, measured on Deepvue's real chart) a weekly or monthly read of the chart's own symbol is inside too;
    # another symbol's is not (not measured)
    assert ssl.parse_read_key("|W|close|now") == {"base": "|W|close", "sym": "", "tf": "W", "field": "close", "back": 0,
                                                  "inside": True}
    assert ssl.parse_read_key("SPY|W|close|now") is None
    assert "inside" not in ssl.parse_read_key("|D|close|3")
    assert ssl.read_tree("", "D", "close", 0, True) == {"type": "tf", "value": "D", "inside": True,
                                                        "args": [{"type": "series", "name": "close"}]}
    assert "inside" not in ssl.read_tree("", "D", "close")


def test_the_owners_atr_cloud_ports_with_no_difference_to_name():
    """(2026-12-20) its daily read on an intraday chart is now Deepvue's own (the day the bar is inside), so the reply
    lists no difference for it.
    (2026-12-21, measured) so is a weekly read of the chart's own symbol (the week the bar is inside, there as here) and
    another symbol's daily read (the day the bar is inside): no difference, no note. Only another symbol's weekly or
    monthly read, which is not measured, is still said (the last completed period)."""
    atr = (Path(__file__).resolve().parent / "fixtures" / "authoring" / "deepvue_atr_cloud.js").read_text(encoding="utf-8")
    assert ssl.port_deepvue(atr)["notes"] == []
    weekly = atr.replace("timeframe: '1D'", "timeframe: '1W'")
    assert weekly != atr
    assert not any("last completed period" in n for n in ssl.port_deepvue(weekly)["notes"])
    other_daily = atr.replace("timeframe: '1D'", "symbol: 'SPY', timeframe: '1D'")
    assert other_daily != atr
    assert not any("last completed period" in n for n in ssl.port_deepvue(other_daily)["notes"])
    other_weekly = atr.replace("timeframe: '1D'", "symbol: 'SPY', timeframe: '1W'")
    assert any("'daily' read uses the last completed period" in n for n in ssl.port_deepvue(other_weekly)["notes"])


WALKS = """var __dvH = { name: "Walks the days", pane: "price", timeframes: ["D"], symbols: [], reqs: { daily: { tf: "D", sym: null } } };
globalThis.__dvDef = {
  name: 'Walks the days',
  panel: 'overlay',
  outputs: { pdc: { type: 'line', color: '#FFFFFF', label: 'Prior day close' }, idx: { type: 'line', color: '#FF0000', label: 'Day index' } },
  resolve: () => ({ daily: { timeframe: '1D', gaps: 'raw' } }),
  compute: (bar) => {
    const d = bar.tf('daily');
    if (d.index < 1) return { pdc: null, idx: null };
    return { pdc: d.series.close[d.index - 1], idx: d.index };
  },
};
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));"""


def test_the_raw_daily_read_key_is_the_charts_spelling():
    """(2026-12-20, SEC-06) ``|D|<field>|raw``: the daily bars' own arrays, a daily read only
    (``scriptReads.js::parseReadKey``, the same rules: ``jsLaneDeepvueDailyInside.test.js``)."""
    assert ssl.parse_read_key("|D|close|raw") == {"base": "|D|close", "sym": "", "tf": "D", "field": "close", "back": 0, "raw": True}
    assert ssl.parse_read_key("|D|index|raw")["raw"] is True
    assert ssl.parse_read_key("|D|time|raw")["field"] == "time"
    for bad in ("|W|close|raw", "SPY|W|close|raw", "|D|sma(close,5)|raw", "|D|bogus|raw"):
        assert ssl.parse_read_key(bad) is None, bad


def _five_and_days():
    days = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]
    daily = [{"t": d, "o": 100 + j, "h": 102 + j, "l": 99 + j, "c": 101 + 1.5 * j, "v": 1000} for j, d in enumerate(days)]
    from datetime import datetime, timezone
    five = []
    for d in days[2:]:
        base = int(datetime.fromisoformat(d + "T14:30:00").replace(tzinfo=timezone.utc).timestamp())
        five += [{"t": base + 300 * m, "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 10} for m in range(3)]
    return days, daily, five


def test_a_deepvue_program_walks_the_daily_bars_on_an_intraday_alert(qjs, monkeypatch):
    """⭐⭐ the alert lane answers ``daily.series`` / ``daily.index`` off the daily bars, as the chart does: each 5 minute bar's
    index is the day it is inside (the 18th, still forming, too) and the program reads the day before's close."""
    from api.services import alert_daily_supply
    days, daily, five = _five_and_days()
    monkeypatch.setattr(alert_daily_supply, "daily_rows", lambda ticker, depth: daily)
    monkeypatch.setattr(alert_daily_supply, "asked_on", lambda ticker: "2026-12-18")
    port = WALKS
    definition = {"id": DEF_ID, "compute": {"kind": "script", "source": port, "timeframes": ["D"], "symbols": []}}
    supply = aus._script_reads_supply(definition, {"|D|close": object()}, five, "5", "NVDA")
    idx = supply["read"]("|D|index|raw")["v"]
    assert idx == [2, 2, 2, 3, 3, 3, 4, 4, 4]
    assert supply["read"]("|D|close|raw")["v"] == [r["c"] for r in daily[:4]] + [None]     # the 18th is not finished: each bar's own
    from datetime import datetime, timezone
    midnight = datetime(2026, 12, 14, tzinfo=timezone.utc).timestamp() * 1000.0   # the chart's Date.parse('2026-12-14')
    assert supply["read"]("|D|time|raw")["v"][0] == midnight
    real = supply["read"]
    # the ordinary daily reads (``|D|close|now``) are the formula lane's, held elsewhere: a filler here; the raw ones real
    run_supply = dict(supply, read=lambda k: real(k) if k.endswith("|raw") else {"v": [1.0] * len(five)})
    r = ssl.run(port, five, {}, run_supply)
    cols = r["columns"] if "columns" in r else r
    pdc = cols["pdc"]
    assert [round(x, 6) for x in pdc] == [daily[j - 1]["c"] for j in idx]
    assert pdc[3] != pdc[2]                                                    # a new day reads a new prior close


def test_a_raw_daily_read_on_a_daily_alert_is_refused_by_name(monkeypatch):
    _days, daily, _five = _five_and_days()
    definition = {"id": DEF_ID, "compute": {"kind": "script", "source": WALKS, "timeframes": ["D"], "symbols": []}}
    supply = aus._script_reads_supply(definition, {"|D|close": object()}, daily, "D", "NVDA")
    got = supply["read"]("|D|index|raw")
    assert got["guard"] == ast_interpret.DAILY_READ_NO_DAILY_BARS
    undeclared = aus._script_reads_supply(definition, {"|W|close": object()}, daily, "5", "NVDA")["read"]("|D|index|raw")
    assert undeclared["guard"] == ssl.GUARD_READS_UNDECLARED


def test_the_doors_self_check_answers_the_raw_daily_reads_as_the_alert_lane_does(monkeypatch):
    """(2026-12-20, SEC-06) the door runs a daily-reading script on the symbol's daily bars too: ``|D|index|raw`` raised
    ``unknown name 'index'`` there (the door would have called a working indicator broken) and ``|D|close|raw`` came back
    one value per CHART bar. Both are now the one shared answer (``script_server_lane.daily_raw_column``)."""
    from api.services import door_self_verify as dsv
    _days, daily, five = _five_and_days()
    monkeypatch.setattr(dsv, "daily_supply", lambda a, sym, syms, rows: {"dailyBars": {sym: daily}, "dailyNewestFinal": True})
    read = dsv.js_daily_supply("NVDA", "5")(five)["reads"]["read"]
    assert read("|D|index|raw")["v"] == [2, 2, 2, 3, 3, 3, 4, 4, 4]
    assert read("|D|close|raw")["v"] == [r["c"] for r in daily]
    assert len(read("|D|close")["v"]) == len(five)                            # CONTROL: the ordinary read is per chart bar


WEEKLY_EMA = """var __dvH = { name: "Weekly EMA", pane: "price", timeframes: ["W"], symbols: [], reqs: { weekly: { tf: "W", sym: null } } };
globalThis.__dvDef = {
  name: 'Weekly EMA',
  panel: 'overlay',
  outputs: { e3: { type: 'line', color: '#00BCD4', label: 'EMA 3' }, wc: { type: 'line', color: '#FF9800', label: 'Week close' } },
  resolve: () => ({ weekly: { timeframe: '1W', gaps: 'raw' } }),
  compute: (bar) => {
    const w = bar.tf('weekly');
    if (!w || w.index < 0 || !Number.isFinite(w.close)) return { e3: null, wc: null };
    return { e3: w.ta.ema('close', 3), wc: w.close };
  },
};
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));"""


def _weeks_fixture():
    from datetime import date, datetime, timedelta, timezone
    days, d = [], date(2026, 6, 1)
    while len(days) < 150:
        if d.weekday() < 5:
            days.append(d.isoformat())
        d += timedelta(days=1)
    daily = [{"t": t, "o": 0, "h": 0, "l": 0, "c": 100 + j + 7 * math.sin(j / 3), "v": 1e6} for j, t in enumerate(days)]
    for b in daily:
        b["o"], b["h"], b["l"] = b["c"] - 1, b["c"] + 2, b["c"] - 2
    last = days[-6:]
    five = []
    for t in last:
        base = int(datetime.fromisoformat(t + "T13:30:00").replace(tzinfo=timezone.utc).timestamp())
        for k in range(4):
            c = daily[days.index(t)]["c"] - (0.37 if k == 3 else 1 + k)
            five.append({"t": base + 300 * k, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000})
    return days, daily, last, five


def test_a_weekly_read_on_an_intraday_alert_is_computed_on_the_daily_bars(qjs, monkeypatch):
    """⭐⭐ (2026-12-20) the alert lane's twin of ``jsLaneWeeksOnDays.test.js``, run end to end (the prelude in the server's
    QuickJS): each 5 minute bar reads its week from the OFFICIAL daily closes (the 5 minute bars' last close is 0.37 under
    it). ⭐⭐⭐ (2026-12-21, MEASURED on Deepvue's real chart: community 284 on AMD daily read 482.92 / 481.63, the week holding
    the bar; the last completed week gives 477.41 / 474.98) a Deepvue weekly read is the week the bar is INSIDE: a past
    week's final values, the forming one's so far (``alert_user_series._periods_inside_read``)."""
    from datetime import date, timedelta
    from api.services import alert_daily_supply
    days, daily, last, five = _weeks_fixture()
    monkeypatch.setattr(alert_daily_supply, "frame_for", lambda sym, o, d, bars, **kw: ({"bars": daily, "symbols": {}, "newestFinal": True}, None))
    week = lambda iso: (date.fromisoformat(iso) - timedelta(days=date.fromisoformat(iso).weekday())).isoformat()

    def closes_through(iso):
        out = []
        for b in daily:
            w = week(b["t"])
            if w > week(iso):
                break
            if out and out[-1][0] == w:
                out[-1][1] = b["c"]
            else:
                out.append([w, b["c"]])
        return [c for _w, c in out]

    def ema3(cl):
        e = sum(cl[:3]) / 3
        for x in cl[3:]:
            e = 0.5 * x + 0.5 * e
        return e
    definition = {"id": DEF_ID, "compute": {"kind": "script", "source": WEEKLY_EMA, "timeframes": ["W"], "symbols": []}}
    fns = {f"|W|{f}": object() for f in ("open", "high", "low", "close", "volume")}
    supply = aus._script_reads_supply(definition, fns, five, "5", "NVDA")
    r = ssl.run(WEEKLY_EMA, five, {}, supply)
    cols = r["columns"] if "columns" in r else r
    for i, b in enumerate(five):
        cl = closes_through(last[i // 4])
        assert cols["wc"][i] == pytest.approx(cl[-1], abs=1e-9), i
        assert cols["e3"][i] == pytest.approx(ema3(cl), abs=1e-9), i
    assert len(set(cols["wc"])) == 2                                   # the six sessions cross a week boundary


def test_a_weekly_read_with_no_daily_bars_held_is_the_resampled_read_as_before(monkeypatch):
    from api.services import alert_daily_supply
    monkeypatch.setattr(alert_daily_supply, "frame_for", lambda *a, **kw: (None, ("daily-read:no-daily-bars", "none held")))
    assert aus._weeks_on_days_read({"tf": "W", "field": "close", "back": 0}, [], "5", "NVDA") is None
    assert aus._weeks_on_days_read({"tf": "W", "field": "close", "back": 0}, [], "D", "NVDA") is None
