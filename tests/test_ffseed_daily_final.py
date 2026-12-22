"""The worker's final daily pass before the packs are built (api/services/ffseed_daily_final.py).

The defect this pins (build 20261222T0422Z, as-of 2026-12-21, read only on both pods at 05:46Z): the D pack's newest row
was the worker's after-close sweep row of 17:13 ET, never written again before the build read it at 23:23 ET. 188 of 200
main tickers' newest pack row was not the row `/api/bars` served (KO volume 14,646,823 against 16,611,206; MU's low
700.00 against 781.66, a print the vendor took back), so the newest daily bar, and the week and month a device builds
from it, painted wrong and were redrawn after the first server read.

What is pinned:
  * F1 right before the build, every held row of the as-of session that is not the vendor's grouped daily bar is
    rewritten to it (volume in whole shares, a price the vendor took back), and the row the D pack reads IS that bar;
    a ticker the store holds no row of is never created; the ask is ONE grouped read, adjusted, with OTC;
  * F2 complete or nothing: an answer of another session, not OK, paged, empty, or short of the rows held writes
    nothing, is asked TRIES times, and the packs are built all the same;
  * F3 a row on another price basis, a row a repair holds, a corrected session, a rebuilt series and a pending split
    are left as they are; an unreadable split record writes nothing at all;
  * F4 `dry` counts and writes nothing; `0` asks nothing;
  * F5 never before the session's daily bar can be final (bars-api's own hour);
  * F6 the pass is the LAST step before `build_and_publish`, after every other pass of the night;
  * F7 a failure here never stops the build;
  * F8 a vendor ERROR (a 429, a timeout) is a try like an unproven answer: asked again, and written when a later try is
    proven;
  * F9 one ticker whose screens raise is left alone (`failed`); every other ticker is still judged and written;
  * F10 the hour is the clock AT THE VENDOR READ, never the tick's start; after midnight (the day after the as-of
    session) it is never "too early";
  * F11 a symbol the grouped answer cannot mean (the store's Yahoo BTC against the vendor's BTC fund, an index) and a
    vendor bar whose high / low do not hold its open and close are left;
  * F12 compare-and-set: a row another writer moved after it was read is left (`raced`), never overwritten;
  * F13 every write is logged in the same transaction and `undo` puts it back, a row only while it still holds what was
    written;
  * F14 more rows than one transaction (CHUNK) are all written, a pause between two;
  * F15 a subpenny row is left;
  * F16 the REAL held tables (a daily-hole repair's and a basis repair's un-reverted rows), not a stubbed screen;
  * F17 the D revisions move as the store's own door moves them (`_history_keys`: the history revision too);
  * F18 the settle and this pass leave a row by ONE composition (`bars_daily_settle.left`), in one order.
Synthetic data; the real bars.db (a private file); no vendor.
"""
from __future__ import annotations

from datetime import date, datetime

import pytest

from api.services import bars_daily_settle as ds
from api.services import bars_live_store as bls
from api.services import bars_rebuild
from api.services import bars_sqlite as bs
from api.services import ffseed, ffseed_daily_catchup, ffseed_daily_final as dfinal, ffseed_daily_quiet, massive_adapter
from tests.test_ffseed_intraday import FRI, THU, _private_and_offline, seq, store  # noqa: F401

YMD = int(FRI.strftime("%Y%m%d"))
NIGHT = datetime(FRI.year, FRI.month, FRI.day, 23, 20, tzinfo=ffseed.ET)
AT_NIGHT = lambda: NIGHT  # noqa: E731 - the clock the pass reads at its vendor read
#: the rows the after-close sweep left (17:13 ET), and the vendor's daily bar at build time
SWEEP = {"KO": (93.0, 93.33, 92.135, 92.78, 14_646_823),
         "MU": (803.49, 807.77, 700.0, 800.0, 28_413_532),
         "SAME": (10.0, 11.0, 9.0, 10.5, 1_000)}
FINAL = {"KO": (93.0, 93.33, 92.135, 92.78, 16_611_206.555278),
         "MU": (803.49, 807.77, 781.66, 800.0, 30_003_309.487164),
         "SAME": (10.0, 11.0, 9.0, 10.5, 1_000.0),
         "NEWW": (3.0, 3.0, 3.0, 3.0, 3.0)}


class _R:
    def __init__(self, value):
        self.value = value


def _seed(rows=SWEEP, day: date = FRI) -> None:
    for sym, r in rows.items():
        bs.put_bars(sym, "D", [{"t": THU.isoformat(), "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": 5},
                               dict(zip("ohlcv", r), t=day.isoformat())], date_tf=True)


def _answer(rows=FINAL, iso: str = FRI.isoformat(), status: str = "OK", **more) -> dict:
    t = int(datetime.fromisoformat(iso + "T16:00:00-05:00").timestamp() * 1000)
    return {"status": status, "results": [{"T": s, "t": t, **dict(zip("ohlcv", b))} for s, b in rows.items()], **more}


def _vendor(monkeypatch, answer) -> list:
    asks: list = []

    def get(path, **k):
        asks.append((path, k.get("params")))
        if isinstance(answer, Exception):
            raise answer
        return _R(answer)
    monkeypatch.setattr(massive_adapter, "get", get)
    return asks


@pytest.fixture
def on(store, monkeypatch):  # noqa: F811
    monkeypatch.setenv(dfinal.ENV, "1")
    monkeypatch.setattr(dfinal, "RETRY_S", 0.0)
    monkeypatch.setattr(dfinal, "REST_S", 0.0)
    monkeypatch.setattr(ds, "_split_pending", lambda: set())
    monkeypatch.setattr(bars_rebuild, "active", lambda sym: False)
    return store


def _held(sym: str, ymd: int = YMD):
    return ds.stored_day(ymd).get(sym)


def test_f1_the_d_pack_reads_the_vendors_daily_bar_of_the_as_of_session(on, monkeypatch):
    _seed()
    asks = _vendor(monkeypatch, _answer())
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert asks == [(f"/v2/aggs/grouped/locale/us/market/stocks/{FRI.isoformat()}",
                     {"adjusted": "true", "include_otc": "true"})]
    assert _held("KO") == (93.0, 93.33, 92.135, 92.78, 16_611_206)          # whole shares, as bars-api stores it
    assert _held("MU") == (803.49, 807.77, 781.66, 800.0, 30_003_309)       # the print the vendor took back is gone
    assert _held("SAME") == SWEEP["SAME"] and _held("NEWW") is None          # never created
    assert (st["vol"], st["price"], st["same"], st["not_held"]) == (1, 1, 1, 1)
    assert (st["written"], st["landed"], st["raced"]) == (2, 2, 0)
    # ...and it is the row the D pack is built from (the build's own read)
    for sym in ("KO", "MU"):
        newest = ffseed.store_read(sym, "D", 600)[0][-1]
        assert (newest["t"], newest["l"], newest["v"]) == (FRI.isoformat(), FINAL[sym][2], int(FINAL[sym][4]))
    # the session before it is not this pass's (the settle's)
    assert ds.stored_day(int(THU.strftime("%Y%m%d")))["KO"][4] == 5


@pytest.mark.parametrize("answer", [
    _answer(iso=THU.isoformat()),
    _answer(status="DELAYED"),
    _answer(next_url="https://x/next"),
    {"status": "OK", "results": []},
    _answer({"KO": FINAL["KO"]}),            # 1 row against 3 held: not the whole market
], ids=["another-session", "status", "paged", "empty", "short"])
def test_f2_an_unproven_answer_writes_nothing_and_is_asked_again(on, monkeypatch, answer):
    _seed()
    asks = _vendor(monkeypatch, answer)
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert len(asks) == dfinal.TRIES and "unproven" in st["skipped"]
    assert {s: _held(s) for s in SWEEP} == SWEEP
    assert "NOT DONE" in dfinal.line(st)


def test_f2b_an_answer_that_is_proven_on_a_later_try_is_written(on, monkeypatch):
    _seed()
    answers = [_answer(status="DELAYED"), _answer()]
    monkeypatch.setattr(massive_adapter, "get", lambda path, **k: _R(answers.pop(0)))
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert st["written"] == 2 and not answers and _held("KO")[4] == 16_611_206


def test_f3_a_row_on_another_basis_or_that_a_repair_holds_is_left(on, monkeypatch):
    rows = {**SWEEP, "SPLT": (50.0, 52.0, 49.0, 51.0, 900), "HELD": (5.0, 6.0, 4.0, 5.5, 10),
            "FIXD": (7.0, 8.0, 6.0, 7.5, 10), "REBL": (1.0, 2.0, 1.0, 1.5, 10), "PEND": (2.0, 3.0, 2.0, 2.5, 10)}
    final = {**FINAL, "SPLT": (25.0, 26.0, 24.5, 25.5, 1_800.0), "HELD": (5.0, 6.0, 4.0, 5.5, 99.0),
             "FIXD": (7.0, 8.0, 6.0, 7.5, 99.0), "REBL": (1.0, 2.0, 1.0, 1.5, 99.0), "PEND": (2.0, 3.0, 2.0, 2.5, 99.0)}
    _seed(rows)
    _vendor(monkeypatch, _answer(final))
    real = ds.screen
    monkeypatch.setattr(ds, "screen", lambda sym, days: {**real(sym, days),
                                                         "held": {YMD} if sym == "HELD" else set(),
                                                         "corrected": {YMD} if sym == "FIXD" else set()})
    monkeypatch.setattr(bars_rebuild, "active", lambda sym: sym == "REBL")
    monkeypatch.setattr(ds, "_split_pending", lambda: {"PEND"})
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert {k: st[k] for k in dfinal.LEFT if st[k]} == {"basis": 1, "held": 1, "corrected": 1, "rebuilt": 1,
                                                        "split_pending": 1}
    assert {s: _held(s) for s in ("SPLT", "HELD", "FIXD", "REBL", "PEND")} == {
        s: rows[s] for s in ("SPLT", "HELD", "FIXD", "REBL", "PEND")}
    assert st["written"] == 2 and _held("KO")[4] == 16_611_206            # the others are still written


def test_f3b_an_unreadable_split_record_writes_nothing(on, monkeypatch):
    _seed()
    _vendor(monkeypatch, _answer())
    monkeypatch.setattr(ds, "_split_pending", lambda: None)
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert "split record" in st["skipped"] and {s: _held(s) for s in SWEEP} == SWEEP


def test_f4_dry_counts_and_writes_nothing_and_off_asks_nothing(on, monkeypatch):
    _seed()
    asks = _vendor(monkeypatch, _answer())
    monkeypatch.setenv(dfinal.ENV, "dry")
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert (st["vol"], st["price"], st["written"]) == (1, 1, 0) and {s: _held(s) for s in SWEEP} == SWEEP
    assert "dry as-of" in dfinal.line(st) and "MU" in dfinal.line(st)
    asks.clear()
    monkeypatch.setenv(dfinal.ENV, "0")
    assert dfinal.before_build(FRI, AT_NIGHT) is None and asks == []
    monkeypatch.delenv(dfinal.ENV)
    assert dfinal.mode() == "on"                                             # the production default


def test_f5_never_before_the_sessions_daily_bar_can_be_final(on, monkeypatch):
    _seed()
    asks = _vendor(monkeypatch, _answer())
    early = NIGHT.replace(hour=bls.FINAL_FROM_MIN // 60, minute=bls.FINAL_FROM_MIN % 60 - 1)
    st = dfinal.before_build(FRI, lambda: early)
    assert "before" in st["skipped"] and asks == [] and _held("KO") == SWEEP["KO"]
    assert dfinal.before_build(FRI, lambda: early.replace(minute=bls.FINAL_FROM_MIN % 60))["written"] == 2


def test_f6_the_pass_is_the_last_step_before_the_packs_are_built(seq, monkeypatch):  # noqa: F811
    monkeypatch.setattr(ffseed_daily_catchup, "before_build", lambda asof: seq.append(("catchup", asof)))
    monkeypatch.setattr(ffseed_daily_quiet, "before_build", lambda asof: seq.append(("quiet", asof)))
    monkeypatch.setattr(dfinal, "before_build", lambda asof, clock=None: seq.append(("final", asof)))
    ffseed.nightly(FRI)
    assert seq == [("1m", FRI), ("intraday", FRI), ("catchup", FRI), ("quiet", FRI), ("final", FRI), ("publish", FRI),
                   ("retention", FRI)]


def test_f7_a_failure_here_never_stops_the_build(on, monkeypatch):
    _seed()
    asks = _vendor(monkeypatch, RuntimeError("vendor down"))
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert len(asks) == dfinal.TRIES and "error (RuntimeError)" in st["skipped"]
    assert {s: _held(s) for s in SWEEP} == SWEEP
    _vendor(monkeypatch, _answer())
    monkeypatch.setattr(dfinal, "_swap", lambda *a, **k: (_ for _ in ()).throw(OSError("disk")))
    assert dfinal.before_build(FRI, AT_NIGHT) is None and {s: _held(s) for s in SWEEP} == SWEEP   # rolled back


def test_bars_apis_own_pass_still_asks_unadjusted_under_the_same_proof(monkeypatch):
    """ONE proof, two bases: bars-api's post-close pass asks the unadjusted bar (the snapshot's basis)."""
    asks = _vendor(monkeypatch, _answer())
    rows, why = bls.final_grouped(FRI.isoformat(), 3)
    assert why is None and asks[0][1] == {"adjusted": "false", "include_otc": "true"}
    assert ("KO", YMD, 93.0, 93.33, 92.135, 92.78, 16_611_206) in rows
    assert bls.final_grouped(FRI.isoformat(), 6) == (None, "unproven (4 rows, 6 held)")      # under 80% of the rows held


def test_f8_a_vendor_error_is_a_try_and_a_later_proven_answer_is_written(on, monkeypatch):
    _seed()
    answers: list = [TimeoutError("read timed out"), _answer()]
    slept: list = []
    monkeypatch.setattr(dfinal, "RETRY_S", 7.0)

    def get(path, **k):
        a = answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return _R(a)
    monkeypatch.setattr(massive_adapter, "get", get)
    st = dfinal.run(FRI, "on", clock=AT_NIGHT, sleep=slept.append)
    assert not answers and slept[:1] == [7.0] and st["written"] == 2 and _held("KO")[4] == 16_611_206


def test_f9_one_tickers_screens_raising_cost_that_ticker_alone(on, monkeypatch):
    _seed()
    _vendor(monkeypatch, _answer())
    real = ds.screen

    def screen(sym, days):
        if sym == "MU":
            raise OSError("its ledger is unreadable")
        return real(sym, days)
    monkeypatch.setattr(ds, "screen", screen)
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert st["failed"] == 1 and _held("MU") == SWEEP["MU"]
    assert st["written"] == 1 and _held("KO")[4] == 16_611_206


def test_f10_the_hour_is_read_at_the_vendor_read_and_after_midnight_is_never_too_early(on, monkeypatch):
    _seed()
    early = NIGHT.replace(hour=bls.FINAL_FROM_MIN // 60, minute=bls.FINAL_FROM_MIN % 60 - 1)
    after_midnight = datetime(FRI.year, FRI.month, FRI.day + 1, 0, 30, tzinfo=ffseed.ET)
    # the tick began before the bar could be final; the store's read (minutes, on the worker) ends after it
    moment = [early]
    real = ds.stored_day

    def stored(ymd):
        out = real(ymd)
        moment[0] = after_midnight
        return out
    monkeypatch.setattr(ds, "stored_day", stored)
    asks = _vendor(monkeypatch, _answer())
    st = dfinal.before_build(FRI, lambda: moment[0])
    assert len(asks) == 1 and st["written"] == 2
    # ...and a clock that IS the next day is not read as before 20:00 of the as-of day
    assert dfinal._too_early(FRI, after_midnight) is False
    assert dfinal._too_early(FRI, early) is True


def test_f11_a_symbol_the_answer_cannot_mean_and_an_impossible_bar_are_left(on, monkeypatch):
    rows = {**SWEEP, "BTC": (40.0, 41.0, 39.0, 40.5, 1_000), "ODD": (20.0, 21.0, 19.0, 20.5, 500)}
    final = {**FINAL, "BTC": (40.1, 41.2, 39.5, 40.8, 9_999.0),          # the vendor's BTC fund, not Yahoo's coin
             "ODD": (20.0, 19.5, 19.0, 20.5, 600.0)}                      # a high under its open
    _seed(rows)
    _vendor(monkeypatch, _answer(final))
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert (st["unaskable"], st["impossible"]) == (1, 1)
    assert _held("BTC") == rows["BTC"] and _held("ODD") == rows["ODD"] and st["written"] == 2


def test_f12_a_row_another_writer_moved_after_the_read_is_never_overwritten(on, monkeypatch):
    _seed()
    _vendor(monkeypatch, _answer())
    real = dfinal.judge
    moved = (93.0, 93.4, 92.0, 92.9, 16_700_000)

    def judge(*a, **k):
        out = real(*a, **k)
        bs.put_bars("KO", "D", [dict(zip("ohlcv", moved), t=FRI.isoformat())], date_tf=True)   # bars-api's sweep
        return out
    monkeypatch.setattr(dfinal, "judge", judge)
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert (st["written"], st["raced"], st["landed"]) == (1, 1, 1)
    assert _held("KO") == moved and _held("MU")[2] == 781.66
    assert "1 changed since read" in dfinal.line(st)


def test_f13_every_write_is_logged_and_undo_puts_it_back_only_where_it_still_holds_it(on, monkeypatch):
    _seed()
    _vendor(monkeypatch, _answer())
    dfinal.before_build(FRI, AT_NIGHT)
    logged = bs._conn().execute("SELECT ticker, o, h, l, c, v, po, ph, pl, pc, pv FROM ffseed_dfinal_undo "
                                "ORDER BY ticker").fetchall()
    assert [r[0] for r in logged] == ["KO", "MU"]
    assert tuple(logged[0][1:6]) == SWEEP["KO"] and tuple(logged[0][6:11]) == _held("KO")
    moved = (803.49, 807.77, 781.66, 801.0, 30_100_000)
    bs.put_bars("MU", "D", [dict(zip("ohlcv", moved), t=FRI.isoformat())], date_tf=True)   # written again since
    assert dfinal.undo(YMD) == {"restored": 1, "kept": 1}
    assert _held("KO") == SWEEP["KO"] and _held("MU") == moved
    assert dfinal.undo(YMD) == {"restored": 0, "kept": 1}                          # an undone row is not undone twice


def test_f14_more_rows_than_one_transaction_are_all_written(on, monkeypatch):
    rows = {f"T{i}": (10.0 + i, 11.0 + i, 9.0 + i, 10.5 + i, 100) for i in range(5)}
    _seed(rows)
    _vendor(monkeypatch, _answer({s: r[:4] + (200.0,) for s, r in rows.items()}))
    monkeypatch.setattr(dfinal, "CHUNK", 2)
    rests: list = []
    st = dfinal.run(FRI, "on", clock=AT_NIGHT, sleep=rests.append)
    assert (st["written"], st["landed"]) == (5, 5) and len(rests) == 2
    assert all(_held(s)[4] == 200 for s in rows)


def test_f15_a_subpenny_row_is_left(on, monkeypatch):
    rows = {**SWEEP, "PNNY": (0.004, 0.005, 0.003, 0.004, 1_000_000)}
    _seed(rows)
    _vendor(monkeypatch, _answer({**FINAL, "PNNY": (0.004, 0.005, 0.003, 0.004, 2_000_000.0)}))
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert st["subpenny"] == 1 and _held("PNNY") == rows["PNNY"] and st["written"] == 2


def test_f16_the_real_held_tables_leave_their_rows(on, monkeypatch):
    from api.services import bars_d_basis_repair, bars_daily_holes
    rows = {**SWEEP, "HOLE": (5.0, 6.0, 4.0, 5.5, 10), "BASE": (7.0, 8.0, 6.0, 7.5, 10)}
    _seed(rows)
    c = bs._conn()
    c.execute(bars_daily_holes._DDL)
    c.execute("INSERT INTO daily_holes_log VALUES (1, 'HOLE', 'D', ?, 5, 6, 4, 5.5, 10, NULL)", (YMD,))
    c.execute(bars_d_basis_repair._UNDO_DDL)
    c.execute("INSERT INTO d_basis_undo (ticker, tf, at_ms, ts, reverted) VALUES ('BASE', 'D', 1, ?, NULL)", (YMD,))
    c.commit()
    _vendor(monkeypatch, _answer({**FINAL, "HOLE": (5.0, 6.0, 4.0, 5.5, 99.0), "BASE": (7.0, 8.0, 6.0, 7.5, 99.0)}))
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert st["held"] == 2 and _held("HOLE") == rows["HOLE"] and _held("BASE") == rows["BASE"]
    assert st["written"] == 2


def test_f17_the_revisions_move_as_the_stores_own_door_moves_them(on, monkeypatch):
    _seed()
    _vendor(monkeypatch, _answer())
    before = {s: bs.series_meta(s, "D") for s in ("KO", "MU", "SAME")}
    real = bs._history_keys
    monkeypatch.setattr(bs, "_history_keys", lambda c, tf, rows, **k: {**real(c, tf, rows, **k), ("KO", "D"): YMD})
    dfinal.before_build(FRI, AT_NIGHT)
    after = {s: bs.series_meta(s, "D") for s in ("KO", "MU", "SAME")}
    assert after["KO"]["rev"] > before["KO"]["rev"] and after["MU"]["rev"] > before["MU"]["rev"]
    assert after["SAME"]["rev"] == before["SAME"]["rev"]
    assert after["KO"]["history_rev"] > before["KO"]["history_rev"]          # a held row: the history revision too
    assert after["MU"]["history_rev"] == before["MU"]["history_rev"]


def test_f18_the_settle_and_this_pass_leave_a_row_by_one_composition(on, monkeypatch):
    _seed()
    _vendor(monkeypatch, _answer())
    asked: list = []
    real = ds.left

    def left(sym, days, **k):
        asked.append((sym, tuple(k.get("skip") or ())))
        return {d: "held" for d in days} if sym == "MU" else real(sym, days, **k)
    monkeypatch.setattr(ds, "left", left)
    st = dfinal.before_build(FRI, AT_NIGHT)
    assert st["held"] == 1 and _held("MU") == SWEEP["MU"] and ("MU", ("newest", "listing")) in asked
    assert dfinal.LEFT[:len(ds._LEFT) - 2] == tuple(k for k in ds._LEFT if k not in ("newest", "listing"))
    # the settle's own loop asks the same function (and still settles: its count was once named like it)
    asked.clear()
    thu = int(THU.strftime("%Y%m%d"))
    rec = ds.run(date(FRI.year, FRI.month, FRI.day + 4), "dry",
                 grouped=lambda d: {"KO": (93.0, 93.33, 92.135, 92.78, 7.0)} if d == thu else {},
                 stored=lambda d: ds.stored_day(d), pending=lambda: set(), plan=lambda sym, new: ({}, 0))
    assert ("KO", ()) in asked and rec["count"]["failed"] == 0
