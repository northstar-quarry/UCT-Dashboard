"""⭐⭐ (2026-12-13, dev set A on master 57f1e3b0: 4 of 150 replies) A SIGNAL'S COUNT IS SAID OF THE CHART'S HISTORY, NOT OF A
WINDOW THE BUILD SPENT WARMING UP. A 252-bar RS new high or return percentile has 8 warm bars of the check's 260 daily bars,
so the reply said "`RS new high` has not fired" or "fired once" under a chart full of its dots. Silences were already
confirmed on the longer history; a COUNT was not. Held here: a build that names a signal is counted on the longer run, and
a build with no signal and no long warm-up is not re-run (the speed budget)."""
from __future__ import annotations

import datetime as dt

from api.services import door_self_verify as dsv


def _daily(n):
    out, day = [], dt.date(2026, 12, 11)
    while len(out) < n:
        if day.weekday() < 5:
            k = n - len(out)
            c = 100 + k * 0.5 - (k % 9) * 0.4                # a rising series with a wobble: new highs every few bars
            out.append({"t": int(dt.datetime(day.year, day.month, day.day).timestamp()) * 1000, "o": c, "h": c + 1,
                        "l": c - 1, "c": c, "v": 1000})
        day -= dt.timedelta(days=1)
    return out[::-1]


LONG = _daily(1500)
CHART = {"sym": "AAPL", "tf": "D"}
NEW_HIGH = ("indicator({ name: 'x', pane: 'own', inputs: {}, outputs: { c: { type: 'line', label: 'Close' }, "
            "hi: { type: 'marker', label: 'New high', position: 'value' } }, compute(bar) { "
            "const h = bar.ta.highest('close', 252); return { c: bar.close, hi: h !== null && bar.close >= h ? bar.close : null } } })")
PLAIN = ("indicator({ name: 'x', pane: 'own', inputs: {}, outputs: { m: { type: 'line', label: 'Average' } }, "
         "compute(bar) { return { m: bar.ta.sma('close', 10) } } })")


def _stub(monkeypatch):
    asked = []
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(LONG[-260:]))

    def history(sym, tf, cap):
        asked.append(cap)
        return list(LONG[-cap:])
    monkeypatch.setattr(dsv, "read_history", history)
    return asked


def test_THE_FINDING_a_signal_is_counted_on_the_charts_history(monkeypatch):
    asked = _stub(monkeypatch)
    v = dsv.verify_js(NEW_HIGH, "mark new 52-week highs", CHART)
    # (2026-12-22) ...and the store is asked once for the chart's depth (`door_chart_depth`): it holds no more, so no run
    assert v.ran and asked == [1500, 12500]
    assert v.facts["bars"] == 1500
    hi = next(e for e in v.facts["events"] if e["key"] == "hi")
    short = dsv.verify_js(NEW_HIGH, "mark new 52-week highs", CHART, list(LONG[-260:]))
    short_hi = next(e for e in short.facts["events"] if e["key"] == "hi")
    assert hi["count"] > 5 * max(1, short_hi["count"]), (hi, short_hi)
    assert "has not fired" not in (dsv.verified_line(v.facts) or "")


def test_CONTROL_a_build_with_no_signal_and_a_short_warm_up_is_not_run_again(monkeypatch):
    asked = _stub(monkeypatch)
    v = dsv.verify_js(PLAIN, "a 10 day average", CHART)
    # (2026-12-14) the history is read once to catch a late throw (`LONGER_RUN_MAX_S`); the counts stay on 260 bars
    # (2026-12-22) ...and asked once for the chart's depth (`door_chart_depth`); 1,500 bars that agree change nothing
    assert v.ran and asked in ([], [1500], [1500, 12500]) and v.facts["bars"] == 260


def test_THE_RULE_a_line_that_warms_up_past_a_quarter_of_the_bars_is_counted_long():
    meta = {"outputs": {"p": {"type": "line"}, "flag": {"type": "line", "hidden": True}}}
    assert dsv.counted_short({"bars": 260, "events": []}, meta, {"p": [None] * 252 + [1.0] * 8})
    assert not dsv.counted_short({"bars": 260, "events": []}, meta, {"p": [None] * 20 + [1.0] * 240})
    assert not dsv.counted_short({"bars": 260, "events": []}, meta, {"p": [None] * 20 + [1.0] * 240,
                                                                     "flag": [None] * 259 + [1.0]})   # hidden: not drawn
    assert dsv.counted_short({"bars": 260, "events": [{"key": "e", "count": 3}]}, meta, {})
