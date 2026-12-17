"""(2026-12-16, capability K027 "hide the lagging line with a setting", failed the same way in both gradings) A LINE ITS OWN
SWITCH TURNS OFF IS NOT AN EMPTY LINE. The build that started the line hidden was sent back as "`Lagging span` has no value
on any bar", and the member got a checkbox that starts ticked with the line still showing. Held here: the finding is dropped
when the line has values with its switch on, kept when it has none either way, and no extra run is made without cause."""
from __future__ import annotations

import datetime as dt

from api.services import door_self_verify as dsv


def _daily(n):
    out, day = [], dt.date(2026, 12, 11)
    while len(out) < n:
        if day.weekday() < 5:
            k = len(out)
            c = 100 + k * 0.5 - (k % 9) * 0.4
            out.append({"t": int(dt.datetime(day.year, day.month, day.day).timestamp()) * 1000, "o": c, "h": c + 1,
                        "l": c - 1, "c": c, "v": 1000})
        day -= dt.timedelta(days=1)
    return out[::-1]


def _src(default, lag="bar.input.showLag ? bar.past('close', 5) : null"):
    return ("indicator({ name: 'x', pane: 'price', inputs: { showLag: { type: 'bool', default: %s, label: 'Show lagging line' } }, "
            "outputs: { m: { type: 'line', label: 'Average' }, lag: { type: 'line', label: 'Lagging line' } }, "
            "compute(bar) { return { m: bar.ta.sma('close', 10), lag: %s } } })" % (default, lag))


def _chart(monkeypatch):
    rows = _daily(1500)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(rows[-260:]))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(rows[-cap:]))


def _empty(v):
    return [f.key for f in v.findings if f.code == "plots-empty"]


def test_THE_FINDING_a_line_that_starts_switched_off_is_not_sent_back(monkeypatch):
    _chart(monkeypatch)
    v = dsv.verify_js(_src("false"), "an average and a lagging line, hide the lagging line with a setting", {"sym": "AAPL", "tf": "D"})
    assert v.ran and _empty(v) == []


def test_CONTROL_a_line_with_no_value_whatever_the_switch_is_still_found(monkeypatch):
    _chart(monkeypatch)
    v = dsv.verify_js(_src("false", "bar.input.showLag ? null : null"), "an average and a lagging line", {"sym": "AAPL", "tf": "D"})
    assert v.ran and _empty(v) == ["lag"]


def test_the_arithmetic_and_no_extra_run_without_cause():
    empty = dsv.Finding("plots-empty", "lag", "`Lagging line` has no value on any bar")
    other = dsv.Finding("plots-flat", "m", "flat")
    off = {"inputs": {"showLag": {"type": "bool", "default": False}, "len": {"type": "int", "default": 10}}}
    ran = []

    def run(inputs):
        ran.append(dict(inputs))
        return {"columns": {"lag": [None, 1.0, 2.0], "m": [None, None, None]}}
    assert dsv.off_by_setting([empty, other], off, run) == [other]
    assert ran == [{"showLag": True}]                                  # every switch that starts off, and only those
    # no empty line, or no switch that starts off: the script is not run again
    ran.clear()
    assert dsv.off_by_setting([other], off, run) == [other]
    on = {"inputs": {"showLag": {"type": "bool", "default": True}}}
    assert dsv.off_by_setting([empty], on, run) == [empty]
    assert dsv.off_by_setting([empty], None, run) == [empty]
    assert ran == []
    # still empty with the switch on: kept; a run that throws: kept
    assert dsv.off_by_setting([empty], off, lambda inputs: {"columns": {"lag": [None, None]}}) == [empty]

    def boom(inputs):
        raise RuntimeError("no")
    assert dsv.off_by_setting([empty], off, boom) == [empty]
