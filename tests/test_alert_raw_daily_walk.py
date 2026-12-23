"""⭐⭐⭐ (2026-12-22) AN ALERT ON A COPIED PROGRAM THAT WALKS THE DAILY BARS ITSELF ANSWERS WHAT THE CHART SHOWS.

``daily.series.high[k]`` up to ``daily.index``: an ATR and an average by hand, with ``resolve: () => ({ daily: { timeframe:
'1D', gaps: 'raw' } })``. ⚰️ The alert lane's daily arrays ended with the last FINISHED day, so every bar of today had
``daily.index`` -1, the program returned nothing, and an alert on it was admitted, checked every minute and silent all session.
Now each bar walks to its own day so far (``script_server_lane.daily_raw_walk``, ``prelude.js::__dvDaysAt``).

The expected numbers are the CHART's own (``jsLaneDailyWalkForming.test.js`` computes them with the chart's code, at each bar as
it stood when that bar closed, and holds ``tests/fixtures/daily_raw_walk_parity.json``). The run is the alert cycle's: the
arming (``_admit_script_definition``), then ``_closed_judgements``, handed the forming bar after the closed one."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

pytest.importorskip("quickjs")

from api.services import alert_daily_supply as ads  # noqa: E402
from api.services import alert_other_symbols as aos  # noqa: E402
from api.services import alert_user_series as aus  # noqa: E402
from api.services import ast_interpret  # noqa: E402
from api.services import indicator_alert_evaluator as ev  # noqa: E402
from api.services import script_server_lane as ssl  # noqa: E402

FIX = json.loads((Path(__file__).parent / "fixtures" / "daily_raw_walk_parity.json").read_text(encoding="utf-8"))
KEYS = FIX["keys"]
FULL = "5 minutes, a full day"
OTHER = "5 minutes, another symbol's days"
OWN_CASES = [n for n, c in FIX["cases"].items() if c["program"] == "own"]
ID = "u_a1b2c3d4e5f6"


def rows(packed):
    return [dict(zip("tohlcv", b)) for b in packed]


def document(program):
    return {"id": ID, "plots": [{"key": k, "style": "line"} for k in KEYS], "inputs": [],
            "compute": {"kind": "script", "source": FIX["programs"][program], "timeframes": ["D"],
                        "symbols": ["QQQ"] if program == "other" else []}}


class Case:
    def __init__(self, name):
        c = FIX["cases"][name]
        self.tf, self.day, self.bars = c["tf"], c["day"], rows(c["bars"])
        self.daily = {s: rows(r) for s, r in c["daily"].items()}
        self.theirs = rows(c.get("theirs") or [])
        self.chart = {int(i): dict(zip(KEYS, v)) for i, v in c["chart"].items()}
        self.doc, self.first_today = document(c["program"]), min(i for i in map(int, c["chart"])) + 3


@pytest.fixture(autouse=True)
def lane(monkeypatch):
    ast_interpret._TODAY_MEMO.clear()
    held = {}

    def use(name):
        c = Case(name)
        # the store also holds today's row as it was last read this morning: never handed over
        stale = {"t": c.day, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1.0}
        held.update({s: r + [stale] for s, r in c.daily.items()})
        monkeypatch.setattr(ads, "asked_on", lambda ticker: c.day)
        return c
    monkeypatch.setattr(ads, "daily_rows", lambda ticker, depth: [dict(r) for r in held.get(ticker, [])][-depth:])
    return use


def armed(c):
    """Every plot of the document, admitted as setting the alert admits it."""
    with ads.arming():
        plots, _note = aus._admit_script_definition({}, ID, c.doc, c.bars, {}, c.tf, "AMD")
    return {address.split(".", 1)[1]: fn for address, fn in plots}


def column(fn, c, bars):
    return aus.call_series(fn.column, bars, {}, tf=c.tf, sym="AMD")


def same(got, want, said):
    assert (got is None) == (want is None) and (want is None or got == pytest.approx(want, rel=1e-12, abs=1e-12)), said + (got, want)


@pytest.mark.parametrize("name", OWN_CASES)
def test_THE_CASE_every_bar_is_the_charts_answer_when_that_bar_closed(lane, name):
    c = lane(name)
    fns = armed(c)
    for key in KEYS:
        got = column(fns[key], c, c.bars)
        for i, want in c.chart.items():
            same(got[i], want[key], (name, key, i))
    today = [c.chart[i]["stretch"] for i in c.chart if i >= c.first_today]
    assert sum(v is not None for v in today) > 5                                    # and there is an answer to compare


def cycles(monkeypatch, fn, c, condition, threshold, bars=None):
    """One evaluator cycle a bar, the newest bar still forming: the bars it fired on."""
    bars = bars or c.bars
    monkeypatch.setattr(ev, "_user_value_function", lambda alert, bars=None: fn)
    alert = {"id": 1, "user_id": "u", "sym": "AMD", "tf": c.tf, "indicator": f"{ID}.stretch", "condition": condition,
             "threshold": threshold, "params_json": "{}"}
    fired = []
    for j in range(c.first_today, len(bars)):
        for _v, hit, k in ev._closed_judgements(alert, bars[:j + 1], now_epoch=bars[j]["t"] + 1, judged_through=bars[j]["t"] - 1):
            fired += [k] if hit else []
    return sorted(set(fired))


@pytest.mark.parametrize("name", [FULL, "60 minutes, a full day"])
def test_the_alert_cycle_fires_on_the_bars_the_chart_crosses_on(lane, monkeypatch, name):
    c = lane(name)
    fns = armed(c)
    line = {i: v["stretch"] for i, v in c.chart.items()}
    # the first cycle of the day still judges the eve's last bar
    want = [i for i in line if c.first_today - 1 <= i < len(c.bars) - 1 and line[i - 1] is not None and line[i - 1] <= 1 < line[i]]
    assert want[-1] >= c.first_today, "CONTROL: the chart crosses 1 today"
    assert cycles(monkeypatch, fns["stretch"], c, "cross_above", 1.0) == want
    calls = fns[aus.ALERT_CALLS_KEY]
    said = aus.call_series(calls.column, c.bars, {}, tf=c.tf, sym="AMD")              # the program's own bar.alert(...)
    assert [i for i in c.chart if said[i] == 1.0] == [i for i, v in c.chart.items() if v["hot"] == 1]
    assert said.messages[want[0]] == "stretched %.2f" % line[want[0]]


def test_a_later_bar_never_moves_a_bar_already_judged_on_either_side_of_midnight(lane):
    """⛔ The day as of the newest bar, on every bar of it, would be look-ahead: yesterday's last bars too, which the first
    cycle of a new day still judges."""
    c = lane(FULL)
    fns = armed(c)
    keys = ("stretch", "held", "newest")
    whole = {k: column(fns[k], c, c.bars) for k in keys}
    for cut in (c.first_today, c.first_today + 1, c.first_today + 30):
        for k in keys:
            assert column(fns[k], c, c.bars[:cut]) == whole[k][:cut], (k, cut)
    spiked = c.bars[:-1] + [dict(c.bars[-1], h=900.0, c=900.0)]
    for k in keys:
        assert column(fns[k], c, spiked)[:-1] == whole[k][:-1], k


def port(resolve, compute):
    return ssl.port_deepvue("globalThis.indicator = { name: 'W', panel: 'pane', params: {}, outputs: { v: { type: 'line' }, w: { type: 'line' } },\n"
                            "  resolve: () => (%s),\n  compute(bar) { %s } };" % (resolve, compute))["source"]


DAILY = "{ daily: { timeframe: '1D', gaps: 'raw' } }"


def run(c, source, timeframes=("D",), symbols=(), tf=None, bars=None):
    doc = {"id": ID, "plots": [{"key": "v", "style": "line"}, {"key": "w", "style": "line"}], "inputs": [],
           "compute": {"kind": "script", "source": source, "timeframes": list(timeframes), "symbols": list(symbols)}}
    with ads.arming():
        plots, _ = aus._admit_script_definition({}, ID, doc, bars or c.bars, {}, tf or c.tf, "AMD")
    fns = {a.split(".", 1)[1]: f for a, f in plots}
    return [aus.call_series(fns[k].column, bars or c.bars, {}, tf=tf or c.tf, sym="AMD") for k in ("v", "w")]


def test_a_day_the_walk_is_past_is_put_back_to_its_finished_values(lane):
    """Yesterday's place holds yesterday so far on yesterday's bars and the FINISHED row on every bar of today."""
    c = lane(FULL)
    finished = c.daily["AMD"][-1]
    before, own = run(c, port(DAILY, "const d = bar.tf('daily'), s = d.series; return { v: s.high[%d], w: d.index < 0 ? null : s.high[d.index] }"
                              % (len(c.daily["AMD"]) - 1)))
    assert set(before[c.first_today:]) == {finished["h"]}
    assert own[c.first_today - 1] == max(b["h"] for b in c.bars[:c.first_today]) != finished["h"]


def test_a_program_that_first_looks_late_or_only_sometimes_reads_the_same_days(lane):
    c = lane(FULL)
    every, _ = run(c, port(DAILY, "const d = bar.tf('daily'), s = d.series; return { v: d.index < 0 ? null : s.close[d.index] + s.close[d.index - 1] }"))
    late, twice = run(c, port(DAILY, "const again = bar.tf('daily'); if (bar.index % 7 !== 3) return {}; const d = bar.tf('daily'), s = d.series, "
                              "x = s.close[d.index] + s.close[d.index - 1]; return { v: x, w: again.series.close[again.index] + d.series.close[d.index - 1] }"))
    asked = [i for i in range(len(c.bars)) if i % 7 == 3]
    assert [late[i] for i in asked] == [every[i] for i in asked] == [twice[i] for i in asked] and None not in [late[i] for i in asked]


def test_a_program_that_keeps_the_arrays_from_its_first_bar_reads_the_same_days(lane):
    """``const s = kept || (kept = daily.series)``: on the chart the arrays are one object for the whole run."""
    c = lane(FULL)
    kept, _ = run(c, port(DAILY, "const d = bar.tf('daily'); bar.state.s = bar.state.s || d.series; return { v: d.index < 0 ? null : bar.state.s.high[d.index] }"))
    fresh, _ = run(c, port(DAILY, "const d = bar.tf('daily'); return { v: d.index < 0 ? null : d.series.high[d.index] }"))
    assert kept == fresh and None not in kept


def test_a_day_with_no_day_so_far_has_no_index_and_its_array_ends_before_it(lane):
    """The first day held, not from its open: no day so far (as every daily read of the day a bar is inside)."""
    c = lane(FULL)
    bars = c.bars[10:]
    idx, ends = run(c, port(DAILY, "const d = bar.tf('daily'); return { v: d.index, w: d.series.close.length }"), bars=bars)
    n, today = len(c.daily["AMD"]), c.first_today - 10
    assert set(idx[:today - 1]) == {-1.0} and set(ends[:today - 1]) == {n - 1}
    assert idx[today - 1] == n - 1                                                   # its bar that ends at the close: the finished row
    assert set(idx[today:]) == {n} and set(ends[today:]) == {n + 1}


# ─── the siblings ───────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def other_symbols(monkeypatch):
    monkeypatch.setenv("ALERT_OTHER_SYMBOLS_INTRADAY_ENABLED", "1")
    aos.reset_state()
    yield
    aos.reset_state()


def test_another_symbols_days_are_the_charts_too_where_its_bars_of_today_are_supplied(lane, other_symbols, monkeypatch):
    c = lane(OTHER)
    end = {"through": c.bars[-1]["t"] + 86400}
    monkeypatch.setattr(aos, "_fetch", lambda tf, symbols, since: {s: {
        "covered": True, "through": end["through"], "bars": [[b[k] for k in "tohlcv"] for b in c.theirs if b["t"] >= since]} for s in symbols})
    fns = armed(c)

    def supplied():
        rnd = aos.begin_round([])
        rnd.settle()
        aos.end_round(rnd)
    supplied()
    for key in KEYS:
        got = column(fns[key], c, c.bars)
        for i, want in c.chart.items():
            same(got[i], want[key], (key, i))
    assert sum(v["stretch"] is not None for v in c.chart.values()) > 70
    # a bar its feed is not proven through has no value at all, never a "no"
    aos.reset_state()
    with ads.arming():
        column(fns["hot"], c, c.bars)
    end["through"] = c.bars[c.first_today + 20]["t"] + 300
    supplied()
    late = column(fns["hot"], c, c.bars)
    assert set(late[c.first_today + 21:]) == {None} and None not in late[c.first_today:c.first_today + 21]


def test_with_that_switch_off_it_is_refused_by_name_when_the_alert_is_set(lane, monkeypatch):
    monkeypatch.delenv("ALERT_OTHER_SYMBOLS_INTRADAY_ENABLED", raising=False)
    with pytest.raises(aus.AdmissionRefused) as exc:
        armed(lane(OTHER))
    assert "QQQ" in str(exc.value) and "as it forms" in str(exc.value)


def test_the_alerts_own_symbol_named_as_another_is_its_own_day(lane, monkeypatch):
    monkeypatch.delenv("ALERT_OTHER_SYMBOLS_INTRADAY_ENABLED", raising=False)
    c = lane(FULL)
    own, _ = run(c, port(DAILY, "const d = bar.tf('daily'); return { v: d.series.high[d.index] }"))
    named, _ = run(c, port("{ me: { symbol: 'AMD', timeframe: '1D', gaps: 'raw' } }", "const d = bar.symbol('me'); return { v: d.series.high[d.index] }"),
                   symbols=("AMD",))
    assert named == own and named[-1] is not None


@pytest.mark.parametrize("code", ["1W", "1M"])
def test_a_walk_of_the_weekly_or_monthly_bars_is_refused_when_the_alert_is_set(lane, code):
    """The chart gives no weekly array below a week either (it does not draw): an alert on one is never set and silent."""
    with pytest.raises(aus.AdmissionRefused):
        run(lane(FULL), port("{ w: { timeframe: '%s', gaps: 'raw' } }" % code, "const w = bar.tf('w'); return { v: w.series.close[w.index] }"),
            timeframes=(code[1],))


def test_the_daily_bars_are_taken_once_for_a_run(lane, monkeypatch):
    c = lane(FULL)
    real, asked = ads.frame_for, []
    monkeypatch.setattr(ads, "frame_for", lambda *a, **k: asked.append(k) or real(*a, **k))
    read = aus._script_reads_supply(c.doc, aus._script_read_fns(ID, c.doc), c.bars, c.tf, "AMD")["read"]
    for f in ("index", "time", "open", "high", "low", "close", "volume"):
        assert "v" in read(f"|D|{f}|raw")
    assert len(asked) == 1
