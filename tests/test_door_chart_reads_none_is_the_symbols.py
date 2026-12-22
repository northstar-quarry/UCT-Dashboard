"""(2026-12-21) A FIGURE'S "NONE" IS SAID AS THE SYMBOL'S ONLY WHERE THE SERVER IS SEEN TO HOLD THAT FIGURE AT ALL.

Rig set d alerts-D005 ("alert me when the put/call ratio goes above 1.2", COST daily), four candidate drives of four: the
door's check ran 1500 daily bars to 2026-12-11 and said the put/call line "has no value on any bar", and the member was
shown that under a chart that drew 46 values of it. The check's bars did overlap the series. The door that answered held an
EMPTY options log: its document for the symbol named every options field "none" (and the company's filings too), which
`door_chart_reads.column` had begun to read as the symbol's final answer (`HeldNone`). A field is named "none" whenever
the store behind it answered nothing, so that state alone cannot tell a symbol without the figure from a server without
the store. Held here: a stored figure's "none" is the symbol's own only when another copy this process holds has that same
figure; otherwise the read is not supplied, the check is skipped and the member is told it was not tested. A current
level and the two filings states stay the symbol's own. And a series that begins after the check's last bar is unread,
never empty; one that begins inside the window is checked on the dates it has.
"""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api.services import ast_data_supply as ads
from api.services import door_chart_reads as der
from api.services import door_self_verify as dsv
from api.services import door_selfcheck_data as dsd
from api.services import pine_financial
from api.services import script_server_lane as ssl
from api.services.rth_calendar import is_trading_day

READ = "EV-FOR-D0"                               # the put/call open interest ratio: a stored figure (the options log)
FIELD = "UCT_PUT_CALL_OI_RATIO:D"
LEVEL = "EV-FGC-D0"                              # the GEX call wall: a current level, never stored
LEVEL_FIELD = "UCT_GEX_CALL_WALL:D"
LOG_STARTS = "2026-09-30"


def _days(first, last):
    out, d = [], date.fromisoformat(first)
    while d.isoformat() <= last:
        if is_trading_day(d):
            o = 100 + len(out) * 0.25
            out.append({"t": d.isoformat(), "o": o, "h": o + 1, "l": o - 1, "c": o + 0.5, "v": 1000})
        d += timedelta(days=1)
    return out


BARS = _days("2025-06-02", "2026-12-11")         # a window that ends ten weeks into the log
BEFORE = [b for b in BARS if b["t"] < LOG_STARTS]
INSIDE = [b for b in BARS if b["t"] >= LOG_STARTS]


def _held(values=1.1):
    return {"state": "ok", "knownFrom": LOG_STARTS,
            "points": [{"knownFrom": b["t"], "periodEnd": b["t"], "v": values + i * 0.01} for i, b in enumerate(INSIDE)]}


def _doc(fields, family="ok", symbol="ACME"):
    return {"state": "ready", "familyState": family, "symbol": symbol, "fields": fields}


def _server(monkeypatch, *copies):
    monkeypatch.setattr(pine_financial, "held_in_process", lambda: list(copies))


PEER = {"symbol": "PEER", "familyState": "ok", "fields": {FIELD: _held()}}
HOLLOW = {"symbol": "PEER", "familyState": "none", "fields": {FIELD: {"state": "none", "points": []}}}


# ---------------------------------------------------------------------------------------------- the column

@pytest.mark.parametrize("copies", [(), (HOLLOW,), ({"symbol": "PEER", "fields": {}},), ("not a copy",),
                                    ({"symbol": "PEER", "fields": {FIELD: {"state": "ok", "points": []}}},),
                                    ({"symbol": "PEER", "fields": {FIELD: {**_held(), "state": "refused"}}},)],
                         ids=["no-copies", "a-copy-without-it", "a-copy-without-the-field", "garbage", "ok-but-no-points",
                              "points-under-a-state-that-is-not-ok"])
def test_THE_CASE_none_on_a_server_that_holds_the_figure_for_nobody_is_not_supplied(monkeypatch, copies):
    _server(monkeypatch, *copies)
    for doc in (_doc({FIELD: {"state": "none"}}), _doc({FIELD: {"state": "none"}}, family="none"), _doc({}, family="none")):
        with pytest.raises(der.NotSupplied):
            der.column(der.read_of(READ), BARS, doc, "ACME")


def test_the_symbols_own_copy_is_no_proof_the_server_holds_the_figure(monkeypatch):
    """A stale copy of the SAME symbol with values proves nothing about the answer in hand now."""
    _server(monkeypatch, {**PEER, "symbol": "acme "})
    with pytest.raises(der.NotSupplied):
        der.column(der.read_of(READ), BARS, _doc({FIELD: {"state": "none"}}), "ACME")


def test_CONTROL_none_on_a_server_that_holds_the_figure_for_another_symbol_is_the_symbols_own(monkeypatch):
    _server(monkeypatch, HOLLOW, PEER)
    col = der.column(der.read_of(READ), BARS, _doc({FIELD: {"state": "none"}}), "ACME")
    assert isinstance(col, der.HeldNone) and len(col) == len(BARS)


@pytest.mark.parametrize("state", ["missing", "withheld"])
def test_CONTROL_a_filings_state_needs_no_other_copy_the_filings_were_read(monkeypatch, state):
    _server(monkeypatch)
    assert isinstance(der.column(der.read_of(READ), BARS, _doc({FIELD: {"state": state}}), "ACME"), der.HeldNone)


def test_CONTROL_a_current_level_with_nothing_computed_needs_no_other_copy(monkeypatch):
    """A current level has no stored history to be missing: "none" is "nothing is computed now", the chart's answer too."""
    _server(monkeypatch)
    doc = _doc({LEVEL_FIELD: {"state": "none", "current": True, "points": []}})
    assert isinstance(der.column(der.read_of(LEVEL), BARS, doc, "ACME"), der.HeldNone)
    with pytest.raises(der.NotSupplied):               # the same block without the mark is a stored figure's
        der.column(der.read_of(LEVEL), BARS, _doc({LEVEL_FIELD: {"state": "none", "points": []}}), "ACME")
    with pytest.raises(der.NotSupplied):               # and a current level in any other state is not this rule's
        der.column(der.read_of(LEVEL), BARS, _doc({LEVEL_FIELD: {"state": "refused", "current": True}}), "ACME")


def test_a_held_series_is_placed_on_the_dates_it_has_and_blank_before_them(monkeypatch):
    _server(monkeypatch)
    col = der.column(der.read_of(READ), BARS, _doc({FIELD: _held()}), "ACME")
    assert not isinstance(col, der.HeldNone)
    assert all(v is None for v in col[:len(BEFORE)]) and all(v is not None for v in col[len(BEFORE):])
    assert len(INSIDE) > 40


def test_a_series_that_begins_after_the_last_bar_is_a_plain_blank_never_the_symbols_none(monkeypatch):
    _server(monkeypatch, PEER)
    col = der.column(der.read_of(READ), BEFORE, _doc({FIELD: _held()}), "ACME")
    assert not isinstance(col, der.HeldNone) and set(col) == {None}
    empty: set = set()
    dsv.watched({"data_columns": {READ: col}}, empty)
    assert empty == {READ}                              # unread: no silence is said over it


def test_held_in_process_is_the_copies_as_they_stand_and_reads_nothing(monkeypatch):
    monkeypatch.setattr(pine_financial, "_MEM", type(pine_financial._MEM)({"PEER": PEER, "HOLLOW": HOLLOW}))
    monkeypatch.setattr(pine_financial, "_read_disk", lambda sym: pytest.fail("a disk read"))
    monkeypatch.setattr(pine_financial, "kick", lambda sym: pytest.fail("a refresh queued"))
    assert pine_financial.held_in_process() == [PEER, HOLLOW]
    assert der.held_for_some_symbol(FIELD, "ACME") and not der.held_for_some_symbol(FIELD, "PEER")
    assert not der.held_for_some_symbol("UCT_PUT_OI:D", "ACME")


def test_a_broken_look_is_no_proof(monkeypatch):
    def boom():
        raise RuntimeError("no")
    monkeypatch.setattr(pine_financial, "held_in_process", boom)
    assert der.held_for_some_symbol(FIELD, "ACME") is False


# ------------------------------------------------------------------------------------------- the whole check

JS = """indicator({ name: 'Put/call alert', pane: 'own', inputs: { lvl: { type: 'float', default: 1.2, label: 'Level' } },
  data: ['EV-FOR-D0'], symbols: [], timeframes: [],
  outputs: { pc: { type: 'line', label: 'Ratio', color: '#7e57c2' },
             up: { type: 'marker', label: 'Above', position: 'top', shape: 'triangleDown', color: '#f23645' } },
  compute(bar) { const r = bar.data('EV-FOR-D0'); const p = bar.state.p ?? null
    const x = r !== null && p !== null && p <= bar.input.lvl && r > bar.input.lvl
    if (r !== null) bar.state.p = r
    return { pc: r, up: x } } })"""
ASK = "alert me when the put/call ratio goes above 1.2"
sandbox = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")


def _check(monkeypatch, doc, bars=BARS, copies=()):
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(ads, "financial_document", lambda sym: {**doc, "symbol": sym})
    _server(monkeypatch, *copies)
    return dsv.verify_js(JS, ASK, {"sym": "ACME", "tf": "D"}, list(bars))


@sandbox
def test_THE_FINDING_a_door_with_an_empty_log_says_no_series_is_empty_and_says_it_was_not_tested(monkeypatch):
    fields = {FIELD: {"state": "none", "points": [], "why": "the log holds nothing"}}
    v = _check(monkeypatch, _doc(fields, family="none"), copies=(HOLLOW,))
    assert (v.ran, v.skipped) == (False, "supply-missing")
    assert not v.findings and dsv.line_for(v) is None
    assert dsd.unchecked_line(v, JS) == dsd.UNCHECKED_LINE


@sandbox
def test_CONTROL_a_symbol_without_the_series_on_a_server_that_holds_it_is_said_to_draw_nothing(monkeypatch):
    v = _check(monkeypatch, _doc({FIELD: {"state": "none", "points": []}}), copies=(PEER,))
    assert v.ran and "plots-empty" in [f.code for f in v.findings] and "unread" not in v.facts
    assert "`Ratio` has no value on any bar" in (dsv.line_for(v) or "")


@sandbox
def test_CONTROL_a_short_series_is_checked_on_the_dates_it_has(monkeypatch):
    v = _check(monkeypatch, _doc({FIELD: _held()}))
    assert v.ran and not [f for f in v.findings if f.code in dsv.SILENCE_CODES] and "unread" not in v.facts
    assert "no value on any bar" not in (dsv.line_for(v) or "")


@sandbox
def test_CONTROL_bars_that_stop_before_the_series_begins_are_not_checked_and_nothing_is_called_empty(monkeypatch):
    v = _check(monkeypatch, _doc({FIELD: _held()}), bars=BEFORE, copies=(PEER,))
    assert v.ran and v.facts.get("unread") == [READ]
    assert not [f for f in v.findings if f.code in dsv.SILENCE_CODES]
    assert "no value on any bar" not in (dsv.line_for(v) or "")
    assert dsd.unchecked_line(v, JS) == dsd.UNCHECKED_LINE
