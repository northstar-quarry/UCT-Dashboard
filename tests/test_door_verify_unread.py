"""⭐⭐ (2026-12-13, set d on 398345: ambiguous_clarify-D004 "the oil correlation", -D001 "options flow net premium") THE CHECK
SAYS NO SILENCE OVER A READ IT DID NOT HAVE.

Each build read something beyond the chart (USO; a served options series) that came back with no value on the check's
bars (not held here, or its lookup ran out of time), and the reply said "UCT's check on 1500 bars: `Correlation with oil`
has no value on any bar" under a chart that draws it. Now a declared read with no value marks the run `unread`: no silence
is said and no signal is counted over it."""
from __future__ import annotations

import datetime as dt

from api.services import door_self_verify as dsv


def _daily(n):
    out, day = [], dt.date(2026, 12, 11)
    while len(out) < n:
        if day.weekday() < 5:
            c = 100 + (n - len(out)) % 13
            out.append({"t": int(dt.datetime(day.year, day.month, day.day).timestamp()) * 1000, "o": c, "h": c + 1,
                        "l": c - 1, "c": c, "v": 1000})
        day -= dt.timedelta(days=1)
    return out[::-1]


LONG = _daily(1500)
CHART = {"sym": "XLE", "tf": "D"}
CORR = ("indicator({ name: 'x', pane: 'own', inputs: {}, symbols: ['USO'], outputs: { corr: { type: 'line', label: "
        "'Correlation with oil' }, hi: { type: 'marker', label: 'High' } }, compute(bar) { const o = bar.symbol('USO', 'close'); "
        "bar.set('oil', o); return { corr: o === null ? null : bar.ta.correlation('close', 'oil', 20), hi: o !== null && o > 1e9 ? 1 : 0 } } })")


def _stub(monkeypatch, uso):
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(LONG[-260:]))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(LONG[-cap:]))
    from api.services import alert_user_series as aus
    real = aus._script_reads_supply

    def supply(definition, read_fns, bars, tf, sym=None, **k):
        got = real(definition, read_fns, bars, tf, sym, **k)
        if got and not uso:
            inner = got["read"]
            got = {**got, "read": lambda key: {"v": [None] * len(bars)} if key.startswith("USO|") else inner(key)}
        return got
    monkeypatch.setattr(aus, "_script_reads_supply", supply)
    monkeypatch.setattr(aus, "_script_read_fns", lambda def_id, d: {f"USO||{f}": None for f in
                                                                     ("open", "high", "low", "close", "volume")})


def test_THE_FINDING_a_read_with_no_value_here_says_no_silence(monkeypatch):
    _stub(monkeypatch, uso=False)
    v = dsv.verify_js(CORR, "show me the oil correlation", CHART)
    assert v.ran
    assert not [f for f in v.findings if f.code in dsv.SILENCE_CODES], [f.sentence for f in v.findings]
    assert v.facts.get("unread") == ["USO"] and v.facts.get("events") == []
    assert "no value" not in (dsv.verified_line(v.facts) or "") and "has not fired" not in (dsv.verified_line(v.facts) or "")


def test_THE_RULE_watched_notes_an_empty_read_and_an_empty_data_column_only():
    empty = set()
    given = dsv.watched({"reads": {"read": lambda k: {"v": [None, None]} if k.startswith("USO") else {"v": [1.0, None]}},
                         "data_columns": {"SCR:OPT": [None, None], "EV-X": [None, 2.0]}}, empty)
    given["reads"]["read"]("USO||close")
    given["reads"]["read"]("|W|close")
    assert empty == {"USO", "SCR:OPT"}


def test_THE_FINDING_a_marker_at_a_price_is_measured_over_its_span_not_its_dots():
    meta = {"outputs": {"top": {"type": "marker", "label": "Turn down", "position": "value"}}}
    dots = [None] * 1500
    for i in range(40, 1500, 50):
        dots[i] = 100.0 + i                                     # 30 dots, each at the line's price
    assert not [f for f in dsv.check_events(meta, {"top": dots}, dsv.intent_of("recreate this"))
                if f.code == "fires-every-bar"]
    every = [None] * 40 + [100.0] * 1460                        # CONTROL: a dot on every bar is still said
    assert [f.code for f in dsv.check_events(meta, {"top": every}, dsv.intent_of("recreate this"))] == ["fires-every-bar"]
    zeros = [0] * 1500                                          # CONTROL: a 0/1 marker keeps its own denominator
    for i in range(0, 1500, 2):
        zeros[i] = 1
    assert [f.code for f in dsv.check_events(meta, {"top": zeros}, dsv.intent_of("recreate this"))] == []
