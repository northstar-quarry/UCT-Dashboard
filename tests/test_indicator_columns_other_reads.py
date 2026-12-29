"""(2026-12-28) A SMALL TABLE AND A SMALL SCAN COMPUTE AN OUTPUT THAT READS ANOTHER SYMBOL OR A HIGHER TIMEFRAME.

Before: an output that read another symbol (a formula's ``sym('QQQ', close)``, a script's ``bar.symbol('QQQ', ...)``)
or a higher timeframe (``bar.tf('W', ...)``) was refused in every table, in the My Indicators widget and in every scan,
though the alert lane computes the same output with the same value functions.

Now: a table or a run of at most ``indicator_columns.DATA_READ_SYMBOLS`` symbols computes it (the alert lane's own
placement: another symbol's bar by exact time, a week from the bars handed in); a larger one names it; the nightly
re-check is unchanged. An output left blank on the newest bar because the other symbol has NO BAR there is refused by
name, never shown as an unexplained blank.

The weekly read's own tests sit with the fixture that declares it (tests/test_indicator_columns_data_reads.py).
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services import alert_user_series as aus
from api.services import definition_recheck as dr
from api.services import indicator_columns as ic
from api.services import indicator_scan as isc

USER = "u-other-cols"
ET = ZoneInfo("America/New_York")
CLOSE = {"type": "series", "name": "close"}


def _sessions(start: date, n: int) -> list:
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


DAYS = _sessions(date(2026, 9, 1), 30)
LAST = DAYS[-1]
NIGHT = datetime.combine(LAST + timedelta(days=1), datetime.min.time(), ET).timestamp() + 3 * 3600


def _bars(scale: float, days=DAYS) -> list:
    return [{"t": int(d.strftime("%Y%m%d")), "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000 + i}
            for i, d in enumerate(days) for c in [scale * (100.0 + i)]]


OWN = _bars(1.0)                                        # every row's own bars: close 100 .. 129
QQQ = _bars(2.0)                                        # the other symbol: twice the row's close on every day

FORMULA = {"schemaVersion": 1, "version": 1, "meta": {"name": "Against QQQ", "semantics": 2},
           "compute": {"kind": "ast", "source": "sym('QQQ', close) - close",
                       "ast": {"type": "op", "name": "-", "args": [{"type": "sym", "value": "QQQ", "args": [CLOSE]}, CLOSE]}},
           "placement": {"target": "pane"}, "plots": [{"key": "value", "style": "line", "role": "primary"}], "inputs": []}
SRC = ("indicator({ symbols: ['QQQ'], outputs: { ratio: {}, own: {} }, "
       "compute(bar) { return { ratio: bar.symbol('QQQ', 'close') / bar.close, own: bar.close } } })")
SCRIPT = {"schemaVersion": 1, "version": 1, "meta": {"name": "QQQ ratio"},
          "compute": {"kind": "script", "source": SRC, "symbols": ["QQQ"]},
          "plots": [{"key": "ratio", "style": "line"}, {"key": "own", "style": "line"}], "inputs": []}


def _row(def_id, doc):
    return {"def_id": def_id, "user_id": USER, "version": 1, "definition": doc}


ROWS = {"u_bbbbbbbbbbb1": _row("u_bbbbbbbbbbb1", FORMULA), "u_bbbbbbbbbbb2": _row("u_bbbbbbbbbbb2", SCRIPT)}
F_KEY, S_KEY, S_OWN = "ind:u_bbbbbbbbbbb1.value", "ind:u_bbbbbbbbbbb2.ratio", "ind:u_bbbbbbbbbbb2.own"
WANT_F = QQQ[-1]["c"] - OWN[-1]["c"]                    # 129
WANT_S = 2.0


def _reader(sym, tf, want):
    return list(OWN[-int(want):])


@pytest.fixture
def store(monkeypatch):
    """The store the alert lane reads another symbol from (``alert_user_series._symbol_bars``), counted."""
    monkeypatch.setenv(ic.FLAG, "1")
    held = {"QQQ": QQQ, "asked": []}

    def other(ticker, tf, want):
        held["asked"].append((ticker, tf))
        return list((held.get(ticker) or [])[-int(want):])
    monkeypatch.setattr(aus, "_symbol_bars", other)
    isc.cache_clear()
    yield held
    isc.cache_clear()


def _cells(keys, syms, now=NIGHT):
    out = ic.columns_for(USER, keys, syms, now=now, reader=_reader, load=lambda _u, d: ROWS.get(d))
    return {k: out[k]["cells"] for k in keys}


# ─── a small table computes it ────────────────────────────────────────────────────────────────────────────────

def test_a_formula_that_reads_another_symbol_is_computed_on_that_symbols_bar_of_the_same_day(store):
    c = _cells([F_KEY], ["AAPL"])[F_KEY]["AAPL"]
    assert c == {"state": ic.STATE_VALUE, "value": pytest.approx(WANT_F), "t": LAST.isoformat()}
    assert ("QQQ", "D") in store["asked"]


def test_a_script_that_reads_another_symbol_is_computed_and_its_own_output_with_it(store):
    pytest.importorskip("quickjs")
    cells = _cells([S_KEY, S_OWN], ["AAPL"])
    assert cells[S_KEY]["AAPL"] == {"state": ic.STATE_VALUE, "value": pytest.approx(WANT_S), "t": LAST.isoformat()}
    assert cells[S_OWN]["AAPL"]["value"] == pytest.approx(OWN[-1]["c"])


def test_the_other_symbols_bar_is_placed_by_its_day_never_by_its_position(store):
    # QQQ holds one bar MORE (a later day the row does not have yet): the row's newest day still reads QQQ's same day
    later = LAST + timedelta(days=3 if LAST.weekday() == 4 else 1)
    store["QQQ"] = QQQ + [dict(QQQ[-1], t=int(later.strftime("%Y%m%d")), c=9999.0)]
    assert _cells([F_KEY], ["AAPL"])[F_KEY]["AAPL"]["value"] == pytest.approx(WANT_F)


# ─── a missing bar is named ───────────────────────────────────────────────────────────────────────────────────

def test_no_bar_of_the_other_symbol_on_the_newest_day_is_refused_by_name_never_a_blank(store):
    pytest.importorskip("quickjs")
    store["QQQ"] = QQQ[:-1]                              # everything but the newest day
    cells = _cells([F_KEY, S_KEY, S_OWN], ["AAPL"])
    for key in (F_KEY, S_KEY):
        c = cells[key]["AAPL"]
        assert c["state"] == ic.STATE_REFUSED and c["reason"] == ic.R_NOT_COMPUTABLE
        assert c["why"] == f"it reads QQQ, and this server holds no bar of QQQ on the newest closed bar ({LAST.isoformat()})"
    # ⚰️ before the check a script answered 0 here: JavaScript's null / close. A number built on a bar that is not
    # there is not shown; and its other output is named with it (one program, one run on the same missing read)
    assert cells[S_OWN]["AAPL"]["state"] == ic.STATE_REFUSED


def test_a_store_that_holds_none_of_it_is_named_the_same_way(store):
    store["QQQ"] = []
    c = _cells([F_KEY], ["AAPL"])[F_KEY]["AAPL"]
    assert c["state"] == ic.STATE_REFUSED and "no bar of QQQ" in c["why"]


def test_CONTROL_a_blank_that_is_not_the_other_symbols_is_not_blamed_on_it(store):
    # a 50-bar average over 30 bars has no value yet; QQQ holds every day, so the cell is the plain "no value"
    warm = {**FORMULA, "compute": {"kind": "ast", "source": "sma(sym('QQQ', close), 50)", "ast": {
        "type": "call", "name": "sma", "args": [{"type": "sym", "value": "QQQ", "args": [CLOSE]}, {"type": "num", "value": 50}]}}}
    rows = {"u_bbbbbbbbbbb9": _row("u_bbbbbbbbbbb9", warm)}
    out = ic.columns_for(USER, ["ind:u_bbbbbbbbbbb9.value"], ["AAPL"], now=NIGHT, reader=_reader,
                         load=lambda _u, d: rows.get(d))
    c = out["ind:u_bbbbbbbbbbb9.value"]["cells"]["AAPL"]
    assert c["state"] == ic.STATE_REFUSED and c["reason"] == ic.R_NO_VALUE
    assert "QQQ" not in c["why"]


# ─── a larger table still names it, and reads nothing for it ──────────────────────────────────────────────────

def test_one_symbol_more_and_both_are_named_in_a_tables_words_and_no_other_bars_are_read(store):
    pytest.importorskip("quickjs")
    syms = [f"S{i:02d}" for i in range(ic.DATA_READ_SYMBOLS + 1)]
    cells = _cells([F_KEY, S_KEY], syms)
    tail = f"a table of more than {ic.DATA_READ_SYMBOLS} symbols computes each row on its own daily bars only"
    for sym in syms:
        f, s = cells[F_KEY][sym], cells[S_KEY][sym]
        assert f == ic.refused(ic.R_ANOTHER_SYMBOL, f"it reads another symbol (QQQ); {tail}")
        assert s == ic.refused(ic.R_NOT_COMPUTABLE, f"it reads QQQ; {tail}")
    assert store["asked"] == []


def test_the_largest_small_table_still_computes_it(store):
    syms = [f"S{i:02d}" for i in range(ic.DATA_READ_SYMBOLS)]
    cells = _cells([F_KEY], syms)[F_KEY]
    assert len(cells) == ic.DATA_READ_SYMBOLS
    assert all(c["state"] == ic.STATE_VALUE and c["value"] == pytest.approx(WANT_F) for c in cells.values())


# ─── the nightly re-check is unchanged; a held answer is not held past the other symbol's next bar ────────────────

def test_CONTROL_the_nightly_recheck_still_names_both(store):
    pytest.importorskip("quickjs")
    for row, key, said in ((ROWS["u_bbbbbbbbbbb1"], "value", "reads another symbol (QQQ)"),
                           (ROWS["u_bbbbbbbbbbb2"], "ratio", "it reads QQQ")):
        try:
            cols, skipped = dr.compute_columns(row, list(OWN), "AAPL", "D", outputs=[key])
        except dr.NotComputable as exc:
            cols, skipped = {}, {key: exc.sentence}
        assert key not in cols
        assert said in skipped[key] and "last night's window" in skipped[key]
    assert store["asked"] == []


def test_a_column_that_reads_another_symbol_is_held_for_the_ttl_and_read_again_after_it(store):
    assert isc.may_read_data(FORMULA) and isc.may_read_data(SCRIPT)
    first = _cells([F_KEY], ["AAPL"])[F_KEY]["AAPL"]["value"]
    asked = len(store["asked"])
    store["QQQ"] = _bars(3.0)                            # the other symbol's bars are revised
    assert _cells([F_KEY], ["AAPL"], now=NIGHT + 60)[F_KEY]["AAPL"]["value"] == pytest.approx(first)
    assert len(store["asked"]) == asked                  # inside the hold: the first answer, no second read
    again = _cells([F_KEY], ["AAPL"], now=NIGHT + isc.DATA_READ_TTL_S + 1)[F_KEY]["AAPL"]["value"]
    assert again == pytest.approx(3.0 * OWN[-1]["c"] - OWN[-1]["c"])


def test_a_script_with_a_symbol_or_timeframe_setting_counts_as_reading_outside_its_bars():
    base = {"compute": {"kind": "script", "source": "x"}, "inputs": []}
    assert not isc.may_read_data(base)
    assert isc.may_read_data({**base, "inputs": [{"key": "s", "scriptRead": "symbol"}]})
    assert isc.may_read_data({**base, "compute": {"kind": "script", "source": "x", "timeframes": ["W"]}})


# ─── a scan over a small list, and a small table's condition column ───────────────────────────────────────────

def _run(row, output, rule, syms):
    return isc.run(row, output, rule, syms, now=NIGHT, reader=_reader, pause=lambda _s: None)


ABOVE = {"kind": "level", "condition": "above", "threshold": WANT_F - 1}
BELOW = {"kind": "level", "condition": "below", "threshold": WANT_F - 1}


def test_a_scan_over_a_small_list_judges_an_output_that_reads_another_symbol(store):
    hit = _run(ROWS["u_bbbbbbbbbbb1"], "value", ABOVE, ["AAPL", "MSFT"])
    assert hit["hits"] == ["AAPL", "MSFT"]
    assert hit["results"]["AAPL"]["value"] == pytest.approx(WANT_F)
    assert _run(ROWS["u_bbbbbbbbbbb1"], "value", BELOW, ["AAPL"])["results"]["AAPL"]["state"] == isc.MISS


def test_a_scan_over_a_larger_universe_still_names_it_and_reads_no_other_bars(store):
    syms = [f"S{i:02d}" for i in range(ic.DATA_READ_SYMBOLS + 1)]
    out = _run(ROWS["u_bbbbbbbbbbb1"], "value", ABOVE, syms)
    assert out["hits"] == [] and out["coverage"]["refused"] == len(syms)
    for sym in syms:
        r = out["results"][sym]
        assert r["state"] == isc.REFUSED and r["reason"] == isc.R_ANOTHER_SYMBOL
        assert r["why"] == (f"it reads another symbol (QQQ); a scan over more than {ic.DATA_READ_SYMBOLS} symbols "
                            "computes each row on its own bars only")
    assert store["asked"] == []


def test_a_small_scan_names_a_missing_bar_of_the_other_symbol(store):
    store["QQQ"] = QQQ[:-1]
    r = _run(ROWS["u_bbbbbbbbbbb1"], "value", ABOVE, ["AAPL"])["results"]["AAPL"]
    assert r["state"] == isc.REFUSED and "no bar of QQQ" in r["why"]


def test_a_small_tables_condition_column_judges_it_too(store):
    cond = {"key": "cond:qqq", "def_id": "u_bbbbbbbbbbb1", "output": "value", "test": ABOVE}
    out = ic.columns_for(USER, [], ["AAPL"], now=NIGHT, reader=_reader, load=lambda _u, d: ROWS.get(d), conditions=[cond])
    cell = out["cond:qqq"]["cells"]["AAPL"]
    assert cell["state"] == ic.STATE_SIGNAL and cell["fired"] is True and cell["value"] == pytest.approx(WANT_F)

