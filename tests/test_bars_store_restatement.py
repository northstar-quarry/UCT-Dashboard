"""A replacing write that only restates a stored row at the store's grain changes nothing (2026-12-13).

Rows stored before the grain held everywhere (the live feed's 0.270001, a fractional volume 925.276412) are served as
they are. A deeper vendor read of the series brings the same bars AT the grain (0.27, 925); written, they replaced the
stored rows, moved `history_rev` and every holder re-read: IRAB-WS / COPR-WS / BWIV-WS / FLYX-WS redrew 1-12 candles
150-600 ms after their first paint, by 0.0001 or less. The stored row stays; a real change is written as before."""
from __future__ import annotations

import pytest

from api.services import bars_fetch
from api.services import bars_sqlite as bs
from tests.test_history_rev_corrections import et, hrev, store  # noqa: F401

T0 = et(2026, 10, 1, 9, 30)
RAW = (0.2525, 0.270001, 0.2501, 0.26, 18100)          # the sweep's own rows (IRAB-WS 60m, COPR-WS 5m)
RAW2 = (0.575049, 0.575049, 0.575049, 0.575049, 200)


def _put_raw(tf, rows):
    """Rows as the store kept them before the grain (written past the write door, as they were)."""
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
                      [("AAA", tf, t, *r) for t, r in rows])
        bs.bump_series_revs(c, [("AAA", tf)], history={("AAA", tf): rows[0][0]}, changed_from={("AAA", tf): rows[0][0]})
        c.commit()


def _series(n=200, step=300):
    rows = [(T0 + i * step, (10.0, 10.5, 9.5, 10.25, 1000 + i)) for i in range(n)]
    rows[3] = (rows[3][0], RAW)                          # held history: far older than the mutable window
    rows[7] = (rows[7][0], RAW2)
    rows[9] = (rows[9][0], (0.3251, 0.3251, 0.3251, 0.3251, 925.276412))
    return rows


def _grain(r):
    return {"o": bars_fetch._px(r[0]), "h": bars_fetch._px(r[1]), "l": bars_fetch._px(r[2]),
            "c": bars_fetch._px(r[3]), "v": int(r[4])}


def _stored(tf="5"):
    return {int(r[0]): tuple(r[1:]) for r in bs.get_bars("AAA", tf, 10 ** 6)}


def test_a_re_read_at_the_grain_leaves_the_stored_rows_and_the_revisions(store):
    rows = _series()
    _put_raw("5", rows)
    before, h0, r0 = _stored(), hrev(), bs.series_meta("AAA", "5")["rev"]
    again = [{"t": t, **_grain(r)} for t, r in rows]      # the vendor's deeper read: every bar, at the grain
    assert again[3]["h"] == 0.27 and again[9]["v"] == 925
    n = bs.put_bars("AAA", "5", again)
    assert n == len(again)                                 # accepted: the store holds every bar of it
    assert _stored() == before                             # the stored digits stay (none lost)
    assert hrev() == h0                                    # no history change: no holder re-reads
    assert bs.series_meta("AAA", "5")["rev"] >= r0


def test_a_change_of_a_tick_or_a_share_is_written_and_moves_history(store):
    rows = _series()
    _put_raw("5", rows)
    h0 = hrev()
    t3, t7 = rows[3][0], rows[7][0]
    bs.put_bars("AAA", "5", [{"t": t3, **_grain(RAW), "h": 0.2701},           # one tick: a real change
                             {"t": t7, **_grain(RAW2), "v": 201}])            # one share: a real change
    got = _stored()
    assert got[t3][1] == 0.2701 and got[t7][4] == 201
    assert hrev() > h0


def test_an_upgrade_past_the_grain_is_written(store):
    """A row stored coarser than the grain (2 decimals) is not a restatement of its 4-decimal re-read."""
    _put_raw("D", [(20261001, (0.94, 0.94, 0.94, 0.94, 10))])
    bs.put_bars("AAA", "D", [{"t": "2026-10-01", "o": 0.9427, "h": 0.9427, "l": 0.9427, "c": 0.9427, "v": 10}],
                date_tf=True)
    assert bs.get_bars("AAA", "D", 5)[-1][1] == 0.9427


def test_an_identical_write_and_an_add_only_write_are_as_before(store):
    rows = _series()
    _put_raw("5", rows)
    same = [{"t": t, "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": int(r[4])} for t, r in rows if t != rows[9][0]]
    assert bs.put_bars("AAA", "5", same) == len(same)
    assert bs.put_bars("AAA", "5", [{"t": rows[3][0], **_grain(RAW)}], on_conflict="ignore") == 1
    assert _stored()[rows[3][0]] == RAW[:4] + (RAW[4],)


@pytest.mark.parametrize("old,new,same", [
    ((0.2525, 0.270001, 0.2501, 0.26, 18100), (0.2525, 0.27, 0.2501, 0.26, 18100), True),
    ((0.40625, 0.40625, 0.40625, 0.40625, 5), (0.4063, 0.4063, 0.4063, 0.4063, 5), True),   # a tie, either side
    ((0.3251, 0.3251, 0.3251, 0.3251, 925.276412), (0.3251, 0.3251, 0.3251, 0.3251, 925), True),
    ((0.95, 0.95, 0.95, 0.95, 734), (0.9501, 0.9501, 0.95, 0.95, 734), False),             # a whole tick
    ((10.0, 10.5, 9.5, 10.25, 100), (10.0, 10.5, 9.5, 10.25, 100), False),                 # identical: as before
    ((10.0, 10.5, 9.5, 10.25, 100), (10.0, 10.5, 9.5, 10.25, 101), False),
    ((10.0, None, 9.5, 10.25, 100), (10.0, 10.5, 9.5, 10.25, 100), False),
])
def test_what_a_restatement_is(old, new, same):
    assert bs._restates(old, new) is same


def test_the_grain_has_one_definition():
    from api.services import bars_15m_from_5m
    half = 0.5 * 10 ** -bars_fetch.PRICE_DP
    assert bars_fetch.same_price(0.82675, 0.8268) and not bars_fetch.same_price(0.8267, 0.8268 + half / 10)
    assert bars_15m_from_5m._same_px(0.82675, 0.8268) == bars_fetch.same_price(0.82675, 0.8268)
