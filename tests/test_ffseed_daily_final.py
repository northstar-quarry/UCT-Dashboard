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
  * F7 a failure here never stops the build.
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
    st = dfinal.before_build(FRI, NIGHT)
    assert asks == [(f"/v2/aggs/grouped/locale/us/market/stocks/{FRI.isoformat()}",
                     {"adjusted": "true", "include_otc": "true"})]
    assert _held("KO") == (93.0, 93.33, 92.135, 92.78, 16_611_206)          # whole shares, as bars-api stores it
    assert _held("MU") == (803.49, 807.77, 781.66, 800.0, 30_003_309)       # the print the vendor took back is gone
    assert _held("SAME") == SWEEP["SAME"] and _held("NEWW") is None          # never created
    assert (st["vol"], st["price"], st["same"], st["not_held"]) == (1, 1, 1, 1)
    assert (st["written"], st["landed"], st["refused"]) == (2, 2, 0)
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
    st = dfinal.before_build(FRI, NIGHT)
    assert len(asks) == dfinal.TRIES and "unproven" in st["skipped"]
    assert {s: _held(s) for s in SWEEP} == SWEEP
    assert "NOT DONE" in dfinal.line(st)


def test_f2b_an_answer_that_is_proven_on_a_later_try_is_written(on, monkeypatch):
    _seed()
    answers = [_answer(status="DELAYED"), _answer()]
    monkeypatch.setattr(massive_adapter, "get", lambda path, **k: _R(answers.pop(0)))
    st = dfinal.before_build(FRI, NIGHT)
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
    st = dfinal.before_build(FRI, NIGHT)
    assert {k: st[k] for k in dfinal.LEFT if st[k]} == {"basis": 1, "held": 1, "corrected": 1, "rebuilt": 1,
                                                        "split_pending": 1}
    assert {s: _held(s) for s in ("SPLT", "HELD", "FIXD", "REBL", "PEND")} == {
        s: rows[s] for s in ("SPLT", "HELD", "FIXD", "REBL", "PEND")}
    assert st["written"] == 2 and _held("KO")[4] == 16_611_206            # the others are still written


def test_f3b_an_unreadable_split_record_writes_nothing(on, monkeypatch):
    _seed()
    _vendor(monkeypatch, _answer())
    monkeypatch.setattr(ds, "_split_pending", lambda: None)
    st = dfinal.before_build(FRI, NIGHT)
    assert "split record" in st["skipped"] and {s: _held(s) for s in SWEEP} == SWEEP


def test_f4_dry_counts_and_writes_nothing_and_off_asks_nothing(on, monkeypatch):
    _seed()
    asks = _vendor(monkeypatch, _answer())
    monkeypatch.setenv(dfinal.ENV, "dry")
    st = dfinal.before_build(FRI, NIGHT)
    assert (st["vol"], st["price"], st["written"]) == (1, 1, 0) and {s: _held(s) for s in SWEEP} == SWEEP
    assert "dry as-of" in dfinal.line(st) and "MU" in dfinal.line(st)
    asks.clear()
    monkeypatch.setenv(dfinal.ENV, "0")
    assert dfinal.before_build(FRI, NIGHT) is None and asks == []
    monkeypatch.delenv(dfinal.ENV)
    assert dfinal.mode() == "on"                                             # the production default


def test_f5_never_before_the_sessions_daily_bar_can_be_final(on, monkeypatch):
    _seed()
    asks = _vendor(monkeypatch, _answer())
    early = NIGHT.replace(hour=bls.FINAL_FROM_MIN // 60, minute=bls.FINAL_FROM_MIN % 60 - 1)
    st = dfinal.before_build(FRI, early)
    assert "before" in st["skipped"] and asks == [] and _held("KO") == SWEEP["KO"]
    assert dfinal.before_build(FRI, early.replace(minute=bls.FINAL_FROM_MIN % 60))["written"] == 2


def test_f6_the_pass_is_the_last_step_before_the_packs_are_built(seq, monkeypatch):  # noqa: F811
    monkeypatch.setattr(ffseed_daily_catchup, "before_build", lambda asof: seq.append(("catchup", asof)))
    monkeypatch.setattr(ffseed_daily_quiet, "before_build", lambda asof: seq.append(("quiet", asof)))
    monkeypatch.setattr(dfinal, "before_build", lambda asof, now=None: seq.append(("final", asof)))
    ffseed.nightly(FRI)
    assert seq == [("1m", FRI), ("intraday", FRI), ("catchup", FRI), ("quiet", FRI), ("final", FRI), ("publish", FRI),
                   ("retention", FRI)]


def test_f7_a_failure_here_never_stops_the_build(on, monkeypatch):
    _seed()
    _vendor(monkeypatch, RuntimeError("vendor down"))
    assert dfinal.before_build(FRI, NIGHT) is None and {s: _held(s) for s in SWEEP} == SWEEP
    _vendor(monkeypatch, _answer())
    monkeypatch.setattr(bs, "put_bars_many", lambda *a, **k: (_ for _ in ()).throw(OSError("disk")))
    assert dfinal.before_build(FRI, NIGHT) is None


def test_bars_apis_own_pass_still_asks_unadjusted_under_the_same_proof(monkeypatch):
    """ONE proof, two bases: bars-api's post-close pass asks the unadjusted bar (the snapshot's basis)."""
    asks = _vendor(monkeypatch, _answer())
    rows, why = bls.final_grouped(FRI.isoformat(), 3)
    assert why is None and asks[0][1] == {"adjusted": "false", "include_otc": "true"}
    assert ("KO", YMD, 93.0, 93.33, 92.135, 92.78, 16_611_206) in rows
    assert bls.final_grouped(FRI.isoformat(), 6) == (None, "unproven (4 rows, 6 held)")      # under 80% of the rows held
