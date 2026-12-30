"""(2026-12-29) A PROGRAM'S OWN WEEKS AND MONTHS ARE COMPUTED IN A TABLE AND A SCAN OF ANY SIZE.

``bar.tf('W', 'close')`` of the row's own symbol is built from the daily bars the row was handed: no other bar is read.
A formula's ``tf(…, 'W')`` was always computed in a large table and the nightly sweep runs such a program over the whole
universe; a table or a rule scan of more than ``DATA_READ_SYMBOLS`` symbols refused the program. A read of another symbol
or of UCT data is still named there, and the nightly re-check is unchanged. Programs here are written for the test.
"""
from __future__ import annotations

from datetime import date

import pytest

pytest.importorskip("quickjs")

from api.services import definition_recheck as dr
from api.services import indicator_columns as ic
from api.services import indicator_scan as isc
from api.services import script_server_lane as ssl
from tests.test_indicator_columns_other_reads import NIGHT, OWN, USER, DAYS, _row, _reader, store  # noqa: F401

W_SRC = ("indicator({ timeframes: ['W', 'M'], outputs: { w: {}, m: {} }, "
         "compute(bar) { return { w: bar.tf('W', 'close'), m: bar.tf('M', 'close') } } })")
MIX_SRC = ("indicator({ symbols: ['QQQ'], timeframes: ['W'], outputs: { w: {} }, "
           "compute(bar) { return { w: bar.tf('W', 'close') } } })")


def _doc(source, plots, inputs=(), **compute):
    return {"schemaVersion": 1, "version": 1, "meta": {"name": "weeks"}, "compute": {"kind": "script", "source": source, **compute},
            "plots": [{"key": k, "style": "line"} for k in plots], "inputs": list(inputs)}


WEEKS = _row("u_ccccccccccc1", _doc(W_SRC, ("w", "m"), timeframes=["W", "M"]))
MIX = _row("u_ccccccccccc2", _doc(MIX_SRC, ("w",), symbols=["QQQ"], timeframes=["W"]))
ROWS = {r["def_id"]: r for r in (WEEKS, MIX)}
MANY = [f"S{i:02d}" for i in range(ic.DATA_READ_SYMBOLS + 1)]


def _finished(key_of) -> float:
    """The close of the newest day of the newest FINISHED period, worked out here from the calendar alone."""
    newest = key_of(DAYS[-1])
    done = [b["c"] for d, b in zip(DAYS, OWN) if key_of(d) != newest]
    return done[-1]


WEEK = _finished(lambda d: d.isocalendar()[:2])
MONTH = _finished(lambda d: (d.year, d.month))


def _cells(row, output, syms):
    key = f"ind:{row['def_id']}.{output}"
    return ic.columns_for(USER, [key], syms, now=NIGHT, reader=_reader, load=lambda _u, d: ROWS.get(d))[key]["cells"]


def test_a_larger_table_computes_a_programs_own_weeks_and_months_as_a_small_one_does(store):  # noqa: F811
    small = _cells(WEEKS, "m", ["AAPL"])["AAPL"]
    assert small["state"] == ic.STATE_VALUE and small["value"] == pytest.approx(MONTH) and MONTH != OWN[-1]["c"]
    isc.cache_clear()
    cells = _cells(WEEKS, "m", MANY)
    assert len(cells) == ic.DATA_READ_SYMBOLS + 1
    assert all(c == {"state": ic.STATE_VALUE, "value": pytest.approx(MONTH), "t": small["t"]} for c in cells.values())
    week = {c["value"] for c in _cells(WEEKS, "w", MANY).values()}
    isc.cache_clear()
    assert week == {_cells(WEEKS, "w", ["AAPL"])["AAPL"]["value"]}
    assert store["asked"] == []                                              # its own bars only: no other symbol's read


def test_a_larger_scan_judges_it_too(store):  # noqa: F811
    r = isc.run(WEEKS, "m", {"kind": "level", "condition": "above", "threshold": MONTH - 1}, MANY, now=NIGHT, reader=_reader, pause=lambda _s: None)
    assert r["coverage"]["answered"] == len(MANY) and r["hits"] == MANY
    r = isc.run(WEEKS, "m", {"kind": "level", "condition": "above", "threshold": MONTH + 1}, MANY, now=NIGHT, reader=_reader, pause=lambda _s: None)
    assert r["coverage"]["answered"] == len(MANY) and r["hits"] == []


def test_CONTROL_with_another_symbol_beside_it_a_larger_table_still_names_it(store):  # noqa: F811
    for c in _cells(MIX, "w", MANY).values():
        assert c["state"] == ic.STATE_REFUSED and "QQQ" in c["why"] and "W timeframe" not in c["why"]
        assert f"a table of more than {ic.DATA_READ_SYMBOLS} symbols" in c["why"]
    assert store["asked"] == []


def test_CONTROL_the_nightly_recheck_still_names_it(store):  # noqa: F811
    with pytest.raises(dr.NotComputable) as exc:
        dr.compute_columns(WEEKS, OWN, "AAPL", "D")
    assert "the W timeframe, the M timeframe" in str(exc.value) and "last night's window" in str(exc.value)


@pytest.mark.parametrize("tf,inputs,tfs", [
    ("W", (), ["M"]),                                                        # a month on weekly bars reads the store's days
    ("D", ({"key": "htf", "type": "select", "scriptRead": "timeframe", "default": "W"},), ["W"]),  # a setting chooses it
    ("D", (), ["60"]),                                                       # no daily bar holds an hour
])
def test_what_is_not_built_from_the_rows_own_daily_bars_is_still_named(store, tf, inputs, tfs):  # noqa: F811
    src = W_SRC.replace("['W', 'M']", str(tfs)).replace("bar.tf('W', 'close')", f"bar.tf('{tfs[0]}', 'close')").replace(
        "bar.tf('M', 'close')", "null")
    row = _row("u_ccccccccccc3", _doc(src, ("w",), inputs=inputs, timeframes=tfs))
    with pytest.raises(dr.NotComputable) as exc:
        dr.compute_columns(row, OWN, "AAPL", tf, own_frames=True)
    assert f"the {tfs[0]} timeframe" in str(exc.value)


def test_one_weekly_read_is_one_read_and_a_loop_over_weeks_still_takes_few_rounds():
    asked = []

    def read(key):
        asked.append(key)
        return {"v": [float(ssl.parse_read_key(key)["back"])] * len(OWN)}
    reads = {"symbols": [], "timeframes": ["W", "M"], "read": read}
    ssl.run(W_SRC, OWN, reads=reads)
    # ⚰️ sixty-four: each of the two brought the 31 periods before it, a pass over the whole history apiece
    assert sorted(asked) == ["|M|close", "|W|close"]
    asked.clear()
    loop = ("indicator({ timeframes: ['W'], outputs: { s: {} }, compute(bar) { let s = 0; for (let k = 0; k < 60; k++) { "
            "const c = bar.tf('W', 'close', k); if (c === null) return { s: null }; s += c } return { s } } })")
    runs = []
    real = ssl.with_reads_ahead
    ssl.with_reads_ahead = lambda keys: runs.append(1) or real(keys)
    try:
        out = ssl.run(loop, OWN, reads=reads)
    finally:
        ssl.with_reads_ahead = real
    assert out["columns"]["s"][-1] == sum(range(60)) and len(runs) <= 3
