"""The fallback vendor's odd-lot bars removed (2026-12-19): BARS_JUNK_REMOVE 0 | dry | 1, on bars-api and the worker.
A row is removed ONLY where Massive (proven complete) holds no bar in its bucket, it is keyed before #4511's cutoff,
and its volume is 0 / 1, or the day's tape shows no price-setting print in its bucket, or a price that never traded
that day. A failed or unclear read changes nothing; dry writes nothing; every removal is undo-logged and `undo` puts it
back; deletes go in bounded batches; the leader only. A real bars.db, a stubbed vendor. Prices synthetic (the shape of
the 12-19 finding: LLDR 60m 10-05 12:30 c 40.45 v 1 from odd lots; BRAZ 5m 09-16 09:45 c 32.3851, never traded)."""
import inspect
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_api_roles, bars_live_store as bls, bars_night_fill as nf, bars_sqlite as bs
from api.services import bars_junk_remove as jr, bars_vendor_check as vc, ffseed
from api.services.vendor_minutes import RepairUnproven
from tests.test_bars_night_fill import AT, NIGHT, env, everything  # noqa: F401 -- fixture

ET = ZoneInfo("America/New_York")
DAY = (2026, 10, 5)                            # a Monday inside the span, before the cutoff
POST = (2026, 12, 11)                          # after #4511 (2026-12-10 05:19Z): never judged


def ts(h, m, day=DAY, s=0):
    return int(datetime(*day, h, m, s, tzinfo=ET).timestamp())


HELD = {ts(9, 30): (40.0, 40.2, 39.9, 40.1, 500), ts(9, 35): (40.1, 40.6, 40.0, 40.5, 300)}   # Massive holds these
VOL = (ts(10, 30), (40.59, 40.59, 40.59, 40.59, 0))          # volume 0: removed without the tape
ODD = (ts(10, 35), (40.2, 40.2, 40.2, 40.2, 4))              # only odd lots printed in its bucket
OFF = (ts(10, 40), (41.5, 41.5, 41.5, 41.5, 100))            # 41.5 never traded that day (39.9-40.6)
KEPT = (ts(10, 45), (40.1, 40.1, 40.1, 40.1, 150))           # a price-setting print in its bucket, in range: kept
LATE = (ts(10, 30, POST), (40.0, 40.0, 40.0, 40.0, 0))       # post-#4511: kept whatever it is
H60_HELD = (ts(9, 30), (40.0, 40.6, 39.9, 40.5, 800))        # the 60m Massive's 5m make (09:30-10:30)
H60_JUNK = (ts(11, 30), (40.45, 40.45, 40.45, 40.45, 1))     # no 5m of Massive's in 11:30-12:30
TAPE = [(ts(9, 30, s=1), 39.9, True), (ts(9, 36), 40.6, True), (ts(10, 36), 40.2, False), (ts(10, 41), 40.3, True),
        (ts(10, 46), 40.1, True)]


def raw(sym, tf, rows):
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
                      [(sym, tf, t, *r) for t, r in rows.items()])
        lo = min(rows)
        bs.bump_series_revs(c, [(sym, tf)], history={(sym, tf): lo}, changed_from={(sym, tf): lo})
        c.commit()
        bs._committed(c)


def held(sym, tf):
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf))}


def vbar(t, r):
    return {"t": t, "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]}


@pytest.fixture
def junk(env, monkeypatch):
    """THN: two bars Massive holds, four it does not (VOL, ODD, OFF, KEPT), one after the cutoff; its 60m: one held
    hour and one junk hour."""
    for k, val in (("BARS_NIGHT_FILL", "0"), ("BARS_SPLIT_AUTO", "0"), ("BARS_VENDOR_CHECK", "0"),
                   ("BARS_OWN_WICKS", "0"), ("BARS_REGRAIN", "0"), (jr.ENV, "1")):
        monkeypatch.setenv(k, val)
    monkeypatch.setattr(vc, "REST", 0.0)
    monkeypatch.setattr(jr, "PAUSE_S", 0.0)
    v = {"5": {}, "1": {}, "calls": [], "fail": set(), "tape": {}, "tapes": []}

    def read(sym, lo, hi, minutes=5, take=None):
        if take is not None:
            take()
        v["calls"].append((sym, minutes))
        if sym in v["fail"]:
            raise RepairUnproven(f"{sym}: status 'ERROR'")
        return [dict(b) for b in v[str(minutes)].get(sym, []) if lo <= b["t"] < hi]

    def tape(sym, lo, hi, take):
        take()
        v["tapes"].append((sym, lo))
        got = v["tape"].get(sym)
        if isinstance(got, Exception):
            raise got
        return [x for x in (got or []) if lo <= x[0] < hi]
    monkeypatch.setattr(nf, "read_proven", read)
    raw("THN", "5", {**HELD, **dict([VOL, ODD, OFF, KEPT, LATE])})
    raw("THN", "60", dict([H60_HELD, H60_JUNK]))
    v["5"]["THN"] = [vbar(t, r) for t, r in HELD.items()]
    v["tape"]["THN"] = TAPE
    v["tapefn"] = tape
    return v


def run(v, night=NIGHT, **kw):
    return jr.run(night, clock=lambda: AT, tape=v["tapefn"], splits=kw.pop("splits", set()), **kw)


# ── 1. what it removes, and what it leaves ──────────────────────────────────────────────────────────────────────────

def test_it_removes_only_the_bars_massive_never_printed_before_the_cutoff(junk):
    out = run(junk)
    five = held("THN", "5")
    assert set(five) == {*HELD, KEPT[0], LATE[0]}, "removed: VOL, ODD, OFF; kept: Massive's, the printed one, the late"
    assert {t: five[t] for t in HELD} == HELD, "a bar Massive holds is never touched"
    assert held("THN", "60") == dict([H60_HELD]), "the junk hour goes, the hour Massive's 5m make stays"
    t = out["tonight"]
    assert (t["vol"], t["unprinted"], t["off_range"], t["printed"], t["removed"]) == (2, 1, 1, 1, 4)
    assert junk["tapes"] == [("THN", ts(4, 0))], "the tape is read once, for the day a row needed it"


def test_the_undo_puts_back_exactly_what_was_removed(junk):
    before = everything(bs)
    rev = bs.series_meta("THN", "5")["history_rev"]
    run(junk)
    assert everything(bs) != before and bs.series_meta("THN", "5")["history_rev"] > rev
    got = jr.undo(NIGHT)
    assert got == {"restored": 4, "kept": 0} and everything(bs) == before
    assert jr.undo(NIGHT) == {"restored": 0, "kept": 0}, "once"


def test_the_undo_keeps_a_bar_written_there_since(junk):
    run(junk)
    raw("THN", "5", {VOL[0]: (40.6, 40.7, 40.5, 40.6, 900)})
    assert jr.undo(None, ("THN",)) == {"restored": 3, "kept": 1}
    assert held("THN", "5")[VOL[0]] == (40.6, 40.7, 40.5, 40.6, 900)


def test_dry_reads_and_counts_and_writes_nothing(junk, monkeypatch):
    monkeypatch.setenv(jr.ENV, "dry")
    before = everything(bs)
    out = run(junk)
    assert everything(bs) == before and junk["calls"]
    assert out["tonight"]["rows"] == 4 and out["tonight"]["removed"] == 0
    assert jr.undo(None) == {"restored": 0, "kept": 0}, "nothing logged"


# ── 2. nothing is concluded from a read that proves nothing ─────────────────────────────────────────────────────────

def test_a_failed_vendor_read_changes_nothing(junk):
    junk["fail"].add("THN")
    before = everything(bs)
    out = run(junk)
    assert everything(bs) == before and out["tonight"]["failed"] == 1 and out["ended"].startswith("failed tickers")


def test_a_failed_tape_read_leaves_the_whole_ticker_even_its_zero_volume_bars(junk):
    junk["tape"]["THN"] = jr.Unclear("THN: trades status 'ERROR'")
    before = everything(bs)
    out = run(junk)
    assert everything(bs) == before and out["tonight"]["failed"] == 1


def test_an_empty_vendor_answer_proves_no_bucket_empty(junk):
    junk["5"]["THN"] = []
    before = everything(bs)
    out = run(junk)
    assert everything(bs) == before and out["tonight"]["no_answer"] == 1 and junk["tapes"] == []


def test_an_empty_tape_day_is_unclear_and_keeps_every_row_it_would_judge(junk):
    junk["tape"]["THN"] = []
    out = run(junk)
    assert set(held("THN", "5")) == {*HELD, ODD[0], OFF[0], KEPT[0], LATE[0]}, "only volume 0 / 1 went"
    assert out["tonight"]["tape_empty"] == 3


def test_the_tape_classifies_an_odd_lot_as_setting_no_price():
    from api.services.trade_conditions import classify3
    got = jr.tape_rows([{"sip_timestamp": ts(10, 36) * 10**9, "price": 40.2, "conditions": [37]},
                        {"sip_timestamp": ts(10, 41) * 10**9, "price": 40.3},
                        {"sip_timestamp": ts(10, 42) * 10**9, "price": 40.3, "conditions": [14, 41]}], classify3)
    assert [p for _t, _px, p in got] == [False, True, True]


def test_a_split_ticker_and_a_ticker_that_is_not_thin_are_never_read(junk):
    raw("BIG", "60", {ts(9, 30): (100.0, 101.0, 99.0, 100.5, 50000)})
    raw("BIG", "5", {ts(9, 30): (100.0, 100.5, 99.5, 100.2, 9000), VOL[0]: (100.1, 100.1, 100.1, 100.1, 0)})
    junk["5"]["BIG"] = [vbar(ts(9, 30), (100.0, 100.5, 99.5, 100.2, 9000))]
    assert jr.thin("BIG", *jr._span()) is False and jr.thin("THN", *jr._span()) is True
    out = run(junk, splits={"THN"})
    assert out["tonight"]["split"] == 1 and out["tonight"]["not_thin"] == 1 and junk["calls"] == []
    assert VOL[0] in held("BIG", "5") and VOL[0] in held("THN", "5")


# ── 3. bounded, resumable, leader-only ──────────────────────────────────────────────────────────────────────────────

def test_deletes_go_in_bounded_batches(junk, monkeypatch):
    monkeypatch.setattr(jr, "BATCH", 1)
    sizes = []
    real = bs.delete_rows_if_unchanged

    def spy(sym, tf, snap, before_commit=None):
        sizes.append(len(snap))
        return real(sym, tf, snap, before_commit=before_commit)
    monkeypatch.setattr(bs, "delete_rows_if_unchanged", spy)
    run(junk)
    assert sizes == [1, 1, 1, 1]


def test_the_nights_vendor_calls_are_capped_and_the_pass_resumes(junk, monkeypatch):
    raw("ZZZ", "5", {**HELD, VOL[0]: VOL[1]})
    junk["5"]["ZZZ"] = [vbar(t, r) for t, r in HELD.items()]
    monkeypatch.setenv(f"{jr.ENV}_MAX_CALLS", "2")
    out = run(junk)
    assert out["ended"] == "tonight's vendor calls are spent" and VOL[0] in held("ZZZ", "5")
    out = run(junk, night=NIGHT + 1)
    assert VOL[0] not in held("ZZZ", "5") and out["done"]


def test_a_follower_never_runs_it(junk, monkeypatch):
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    before = everything(bs)
    with pytest.raises(bars_api_roles.LeaderOnly):
        run(junk)
    assert junk["calls"] == [] and everything(bs) == before


def test_off_makes_no_vendor_call(junk, monkeypatch):
    monkeypatch.setenv(jr.ENV, "0")
    assert jr.due(AT) is None
    assert jr.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT) is None
    assert run(junk) == {"refused": f"{jr.ENV} is off"} and junk["calls"] == []


def test_it_waits_for_the_vendor_check_and_runs_once_a_night(junk, monkeypatch):
    assert jr.due(AT) == NIGHT
    monkeypatch.setattr(vc, "due", lambda now: NIGHT)
    assert jr.due(AT) is None
    monkeypatch.setattr(vc, "due", lambda now: None)
    run(junk)
    assert jr.due(AT) is None, "once a night"


# ── 4. where it runs: both stores, one code path ────────────────────────────────────────────────────────────────────

def test_bars_api_runs_it_after_the_vendor_check():
    src = inspect.getsource(bls._settle_loop)
    assert src.index("_vcheck.run(") < src.index("_junk.due(") < src.index("_junk.run(")


def test_the_worker_runs_it_before_its_packs_are_built(junk, monkeypatch):
    src = inspect.getsource(ffseed._nightly)
    assert (src.index("intraday_precision_heal.before_build(asof)") < src.index("bars_junk_remove.before_build(asof)")
            < src.index("build_and_publish("))
    monkeypatch.setattr(jr, "read_tape", junk["tapefn"])
    monkeypatch.setattr(nf, "split_names", lambda first: set())
    out = jr.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT)
    assert out["tier"] == "worker" and out["tonight"]["removed"] == 4
    assert jr.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT) is None, "once a night"
