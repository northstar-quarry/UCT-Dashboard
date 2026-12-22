"""(2026-12-21) A FIGURE THE CHART'S OWN DOCUMENT SAYS IT DOES NOT HOLD IS CHECKED AS NOTHING, NEVER SKIPPED.

Rig set d impossible_refuse-D002 ("plot gamma exposure by strike", META daily): the JavaScript build read the GEX call wall,
put wall and zero gamma (`EV-FGC-D0`, `EV-FGP-D0`, `EV-FGZ-D0`). The financial document was ready and held none of them for
META; the chart drew nothing and said so in a note, while the reply said three labelled bars are drawn. The door's check
raised `NotSupplied` for that document (`door_chart_reads.column`: `familyState` "none", or a field that is not "ok"), so it
was skipped (`supply-missing`) and said nothing. Held here: a READY document's final "none" (the chart's own
`otherSymbols.js::financialDecision` answer: `FINANCIAL_NONE` / `FINANCIAL_WITHHELD`) is a column of None (`HeldNone`), the
build is run over it, and its empty outputs are said; a document still on its way stays a skip.
"""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api.services import ast_data_supply as ads
from api.services import door_chart_reads as der
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl
from api.services.rth_calendar import is_trading_day

FIELD = "UCT_ANALYST_RATING:D"                  # `EV-FAR-D0`: a read `door_chart_reads` answers (test_door_chart_reads.py)
READ = "EV-FAR-D0"


def _days(first="2026-01-02", last="2026-06-30"):
    out, d = [], date.fromisoformat(first)
    while d.isoformat() <= last:
        if is_trading_day(d):
            o = 100 + len(out) * 0.25
            out.append({"t": d.isoformat(), "o": o, "h": o + 1, "l": o - 1, "c": o + 0.5, "v": 1000})
        d += timedelta(days=1)
    return out


BARS = _days()


@pytest.fixture(autouse=True)
def _a_server_that_holds_the_figure_for_another_symbol(monkeypatch):
    """Every case here is on a server seen to hold the figure (another symbol's copy has it), so a "none" is the
    symbol's own. The server that holds it for nobody is `tests/test_door_chart_reads_none_is_the_symbols.py`."""
    from api.services import pine_financial
    peer = {"symbol": "PEER", "familyState": "ok",
            "fields": {FIELD: {"state": "ok", "points": [{"knownFrom": "2026-02-02", "v": 3}]}}}
    monkeypatch.setattr(pine_financial, "held_in_process", lambda: [peer])


def _doc(fields, family="ok", symbol="ACME", state="ready"):
    return {"state": state, "familyState": family, "symbol": symbol, "fields": fields}


@pytest.mark.parametrize("doc", [
    _doc({FIELD: {"state": "none"}}),
    _doc({FIELD: {"state": "missing"}}),
    _doc({FIELD: {"state": "withheld"}}),
    _doc({}, family="none"),                                   # a fund: no filings, and the figure is not held either
    _doc({FIELD: {"state": "none"}}, family="none"),
], ids=["field-none", "field-missing", "field-withheld", "fund-without-it", "fund-field-none"])
def test_THE_CASE_a_ready_document_that_holds_none_is_a_column_of_none(doc):
    col = der.column(der.read_of(READ), BARS, doc, "ACME")
    assert isinstance(col, der.HeldNone) and len(col) == len(BARS) and set(col) == {None}


@pytest.mark.parametrize("change", [{"state": "pending"}, {"familyState": "refused"}, {"symbol": "OTHER"}, {"fields": {}},
                                    {"fields": {FIELD: {"state": "error"}}}, {"fields": {FIELD: {"state": "ok"}}}],
                         ids=["pending", "refused", "other-symbol", "field-absent", "field-error", "ok-without-points"])
def test_CONTROL_what_is_not_in_hand_is_still_a_skip_never_a_column(change):
    with pytest.raises(der.NotSupplied):
        der.column(der.read_of(READ), BARS, {**_doc({FIELD: {"state": "none"}}), **change}, "ACME")


def test_CONTROL_a_fund_still_reads_a_figure_it_holds_as_the_chart_does():
    """`familyState` "none" says the symbol has no FILINGS; a figure from elsewhere is still read (`financialDecision`)."""
    doc = _doc({FIELD: {"state": "ok", "points": [{"knownFrom": "2026-02-02", "v": 4}]}}, family="none")
    col = der.column(der.read_of(READ), BARS, doc, "ACME")
    assert not isinstance(col, der.HeldNone) and 4.0 in col


def test_the_check_counts_a_held_none_column_as_the_builds_silence_and_a_plain_blank_as_unread():
    empty: set = set()
    dsv.watched({"data_columns": {"A": der.HeldNone([None] * 3), "B": [None] * 3, "C": [1.0, None, 2.0]}}, empty)
    assert empty == {"B"}


def test_the_rig_case_ids_are_reads_this_module_answers():
    """D002's three GEX reads and D005's put/call ratio take this path (a financial read the alert lane does not answer).
    If this fails the rig cases took another path and this fix does not reach them: re-trace before shipping."""
    assert all(der.read_of(d) for d in ("EV-FGC-D0", "EV-FGP-D0", "EV-FGZ-D0", "EV-FOR-D0"))


T0 = 1_700_000_000
ROWS = [{"t": T0 + 86400 * i, "o": 100 + i * .1, "h": 101 + i * .1, "l": 99 + i * .1, "c": 100.5 + i * .1, "v": 1e6}
        for i in range(260)]
JS = """indicator({ name: 'Analyst rating', pane: 'own', inputs: {}, data: ['EV-FAR-D0'], symbols: [], timeframes: [],
  outputs: { r: { type: 'line', label: 'Rating', color: '#2962ff' } },
  compute(bar) { return { r: bar.data('EV-FAR-D0') } } })"""


@pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
def test_THE_FINDING_a_build_over_a_figure_the_symbol_does_not_have_is_said_to_draw_nothing(monkeypatch):
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(ads, "financial_document", lambda sym: _doc({FIELD: {"state": "none"}}, symbol=sym))
    v = dsv.verify_js(JS, "plot the analyst rating", {"sym": "ACME", "tf": "D"}, list(ROWS))
    assert v.ran and not v.skipped
    assert "plots-empty" in [f.code for f in v.findings] and "unread" not in v.facts
    assert "has no value on any bar" in (dsv.line_for(v) or "")


@pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
def test_CONTROL_a_document_on_its_way_is_still_skipped_and_nothing_is_said(monkeypatch):
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(ads, "financial_document", lambda sym: {"state": "pending"})
    v = dsv.verify_js(JS, "plot the analyst rating", {"sym": "ACME", "tf": "D"}, list(ROWS))
    assert (v.ran, v.skipped) == (False, "supply-missing")
    assert not [f for f in v.findings if f.code in dsv.SILENCE_CODES]
