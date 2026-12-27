"""A week or month the split repair corrected is not put back by a re-read of the vendor's old prices (2026-12-26).

RUSHA and RUSHB monthly on the worker: corrected every night, put back by every boot's full monthly re-read, and named
in every evening's split alert. Synthetic store; RUSHA's own closes around its 2007-10-11 split of 1.5."""
from __future__ import annotations

import pytest

from api.services import bars_split_repair as bsr
from api.services import bars_sqlite as bs
from tests.test_history_rev_corrections import store  # noqa: F401

SPLITS = [["2007-10-11", 1.5]]
OLD = {20070701: 8.2815, 20070801: 7.5141, 20070901: 7.5111}                # the vendor's months before the split
RIGHT = {k: round(v / 1.5, 4) for k, v in OLD.items()}
DAILY = {20070731: 5.521, 20070831: 5.0094, 20070928: 5.0074, 20071031: 5.0222}


def _bar(t, c):
    return {"t": t, "o": c, "h": round(c * 1.1, 4), "l": round(c * 0.9, 4), "c": c, "v": 1000}


def _iso(rows):
    return [{**b, "t": f"{b['t'] // 10000}-{b['t'] // 100 % 100:02d}-{b['t'] % 100:02d}"} for b in rows]


def _closes(tf="M"):
    return {int(r[0]): r[4] for r in bs.get_bars("RUSHA", tf, 1000)}


VENDOR = [_bar(k, v) for k, v in OLD.items()] + [_bar(20071001, 5.0222)]     # its whole history, as every boot reads it


def _repair(tf, rows, splits=SPLITS):
    return bsr.repair_ticker("RUSHA", tf, apply=True, plan={"scanned": len(rows), "boundaries": splits, "rows": rows})


@pytest.fixture
def corrected(store):
    bs.put_bars("RUSHA", "D", [_bar(k, v) for k, v in DAILY.items()])
    bs.put_bars("RUSHA", "M", VENDOR)
    assert _repair("M", [_bar(k, v) for k, v in RIGHT.items()])["written"] == 3
    assert _closes() == {**RIGHT, 20071001: 5.0222}
    return store


@pytest.mark.parametrize("date_tf", [True, False])
def test_the_boot_re_read_does_not_put_the_old_months_back(corrected, date_tf):
    rev = bs.series_meta("RUSHA", "M")["history_rev"]
    n = bs.put_bars("RUSHA", "M", _iso(VENDOR) if date_tf else VENDOR, date_tf=date_tf)
    assert _closes() == {**RIGHT, 20071001: 5.0222}
    assert n == len(VENDOR)                                                  # accepted: the caller sees no refusal
    assert bs.series_meta("RUSHA", "M")["history_rev"] == rev                # no browser is asked to read it again


def test_new_rows_in_the_same_write_still_go_in(corrected):
    bs.put_bars("RUSHA", "M", VENDOR + [_bar(20071101, 4.6697)])
    assert _closes() == {**RIGHT, 20071001: 5.0222, 20071101: 4.6697}


def test_CONTROL_a_later_split_moves_every_row_and_is_written(corrected):
    again = [_bar(k, round(v / 2, 4)) for k, v in OLD.items()]
    bs.put_bars("RUSHA", "M", again)
    assert {k: v for k, v in _closes().items() if k in OLD} == {b["t"]: b["c"] for b in again}


def test_CONTROL_a_wrong_repair_does_not_hold_when_the_daily_says_the_old_price(corrected):
    # IMMP, FCDH, PPCB (2026-12-23): the repair was wrong and the daily was set right; the month must follow it
    bs.put_bars("RUSHA", "D", [_bar(20070731, 8.2815), _bar(20070831, 7.5141), _bar(20070928, 7.5111)])
    bs.put_bars("RUSHA", "M", VENDOR)
    assert _closes() == {**OLD, 20071001: 5.0222}


def test_CONTROL_without_a_daily_row_nothing_is_held(corrected):
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.execute("DELETE FROM ohlcv WHERE ticker='RUSHA' AND tf='D' AND ts=20070831")
        c.commit()
    bs.put_bars("RUSHA", "M", VENDOR)
    assert _closes() == {**RIGHT, 20070801: OLD[20070801], 20071001: 5.0222}


def test_CONTROL_an_undone_repair_holds_nothing(corrected):
    assert bsr.undo_repair("RUSHA", "M")["restored"] == 3                    # the undo itself is never held
    assert _closes() == {**OLD, 20071001: 5.0222}
    bs.put_bars("RUSHA", "M", [_bar(k, v) for k, v in RIGHT.items()])         # someone sets them right by hand
    bs.put_bars("RUSHA", "M", VENDOR)
    assert _closes() == {**OLD, 20071001: 5.0222}


def test_a_different_price_for_a_corrected_month_is_written(corrected):
    bs.put_bars("RUSHA", "M", [_bar(20070901, 5.03)])
    assert _closes()[20070901] == 5.03


def test_a_cleared_series_is_refilled_whole(corrected):
    # held back here, a month would be a HOLE in the chart: only a row the store still holds can be kept
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.execute("DELETE FROM ohlcv WHERE ticker='RUSHA' AND tf='M'")
        c.commit()
    bs.put_bars("RUSHA", "M", VENDOR)
    assert _closes() == {**OLD, 20071001: 5.0222}


def test_a_row_written_since_the_repair_is_not_the_repair_s_to_keep(corrected):
    bs.put_bars("RUSHA", "M", [_bar(20070901, 5.03)])
    bs.put_bars("RUSHA", "M", VENDOR)
    assert _closes() == {**RIGHT, 20070901: OLD[20070901], 20071001: 5.0222}


def test_a_week_is_judged_by_its_own_days(store):
    bs.put_bars("RUSHA", "D", [_bar(20071004, 5.05), _bar(20071005, 5.0333), _bar(20071008, 7.55)])
    bs.put_bars("RUSHA", "W", [_bar(20071005, 7.55)])
    _repair("W", [_bar(20071005, 5.0333)])
    bs.put_bars("RUSHA", "W", [_bar(20071005, 7.55)])
    assert _closes("W") == {20071005: 5.0333}


def test_a_daily_write_is_never_held(corrected):
    bs.put_bars("RUSHA", "D", [_bar(20070928, 7.5111)])
    _repair("D", [_bar(20070928, 5.0074)])
    bs.put_bars("RUSHA", "D", [_bar(20070928, 7.5111)])
    assert _closes("D")[20070928] == 7.5111


def test_a_store_no_repair_ever_touched_writes_as_before(store):
    bs.put_bars("RUSHA", "M", VENDOR)
    bs.put_bars("RUSHA", "M", [_bar(20070901, 5.0074)])
    assert _closes()[20070901] == 5.0074


def test_switched_off_the_old_months_come_back(corrected, monkeypatch):
    monkeypatch.setenv(bsr.KEEP_ENV, "0")
    bs.put_bars("RUSHA", "M", VENDOR)
    assert _closes() == {**OLD, 20071001: 5.0222}
