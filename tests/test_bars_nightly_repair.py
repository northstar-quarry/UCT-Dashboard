"""The nightly repair of the stored intraday rows (2026-12-10, the ticker sweep). A real bars.db in a temp dir, a stubbed
vendor. Prices synthetic.

  A bucket the live feed lost stayed lost for every ticker the settle does not cover (2026-12-09, 10:20 ET), until a
  member opened it; and rows of another vendor (volume 0) sat in buckets Massive leaves empty."""
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_nightly_repair as nr

ET = ZoneInfo("America/New_York")
D0, D1 = (2026, 12, 9), (2026, 12, 10)              # the damaged session, and the one settled tonight
YMD = 20261210
NIGHT = datetime(2026, 12, 10, 22, 0, tzinfo=ET)


def ts(h, m, day=D1):
    return int(datetime(*day, h, m, tzinfo=ET).timestamp())


def five(day, skip=()):
    out = []
    for i in range(78):
        t = ts(9, 30, day) + i * 300
        if t not in skip:
            p = 78.0 + (i % 9) * 0.1
            out.append({"t": t, "o": p, "h": p + 0.2, "l": p - 0.2, "c": p + 0.1, "v": 1000 + i})
    return out


@pytest.fixture
def env(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    sq.bump_db_epoch()
    sq.init_db()
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "enabled", lambda: True)
    monkeypatch.setattr(bls, "SETTLE_ENABLED", True)
    monkeypatch.setattr(bls, "_settle_take", lambda: None)
    monkeypatch.setitem(bls._settle, "done_ymd", YMD)
    v = {"rows": {}, "calls": [], "fail": set()}

    def fetch(sym, mult, frm, to):
        v["calls"].append((sym, mult, frm, to))
        if sym in v["fail"]:
            raise RuntimeError("provider 503")
        return [dict(b) for b in v["rows"].get(sym, [])]
    monkeypatch.setattr(bls, "_fetch", fetch)
    yield sq, v
    bls._reset_for_tests()
    sq.bump_db_epoch()


def seed(sq, sym, rows):
    sq.put_bars(sym, "5", rows)
    f15 = bars_fetch._resample_derived("15", rows)
    sq.put_bars(sym, "15", f15)
    for tf in ("30", "60"):
        sq.put_bars(sym, tf, bars_fetch._resample_derived(tf, f15))


def stored(sq, sym, tf):
    return {int(r[0]): tuple(r[1:6]) for r in sq.get_bars_since(sym, tf, 0)}


def night(**kw):
    return nr.run_night(YMD, clock=lambda: NIGHT, **kw)


def zero(t, p=78.0):
    return {"t": t, "o": p, "h": p, "l": p, "c": p, "v": 0}


def test_a_bucket_the_feed_lost_is_filled_for_a_ticker_the_settle_never_covers(env):
    sq, v = env
    hole = ts(10, 20, D0)
    whole = five(D0) + five(D1)
    seed(sq, "XYZ", five(D0, skip={hole}) + five(D1))
    v["rows"]["XYZ"] = whole
    short60 = stored(sq, "XYZ", "60")[ts(9, 30, D0)]
    bls._settle["done_ymd"] = None
    bls.settle_pass(NIGHT)                                       # the settle: XYZ is not covered, so not read
    assert v["calls"] == [] and hole not in stored(sq, "XYZ", "5")
    bls._settle["done_ymd"] = YMD
    out = night()
    assert out["ended"] == "done" and out["rows_filled"] == 1 and out["rows_replaced"] == 0
    assert len(v["calls"]) == 1 and v["calls"][0][0] == "XYZ"    # one vendor read for the ticker, the sessions back
    want15 = bars_fetch._resample_derived("15", whole)
    for tf, want in (("5", whole), ("15", want15), ("60", bars_fetch._resample_derived("60", want15))):
        assert {t: r[4] for t, r in stored(sq, "XYZ", tf).items()} == {b["t"]: b["v"] for b in want}, tf
    assert stored(sq, "XYZ", "60")[ts(9, 30, D0)][4] > short60[4]


def test_a_covered_tickers_earlier_day_is_repaired_too(env):
    sq, v = env
    hole = ts(10, 20, D0)
    seed(sq, "SPYX", five(D0, skip={hole}) + five(D1))
    with bls._lock:
        bls._covered5.add("SPYX")
    v["rows"]["SPYX"] = five(D0) + five(D1)
    night()
    assert hole in stored(sq, "SPYX", "5")


def test_rows_that_no_share_traded_in_go_and_rows_with_volume_stay(env):
    sq, v = env
    real = [b for b in five(D0) + five(D1) if b["t"] in (ts(11, 5, D0), ts(13, 0, D1))]
    mine = [zero(ts(9, 45, D0)), zero(ts(9, 45, D1)), dict(zero(ts(14, 0, D1)), v=30)]
    sq.put_bars("TIZE", "5", real + mine)
    for tf, t in (("15", ts(9, 45, D0)), ("30", ts(9, 30, D0)), ("60", ts(9, 30, D0))):
        sq.put_bars("TIZE", tf, [zero(t)] + bars_fetch._resample_derived(tf, real))
    v["rows"]["TIZE"] = real
    out = night()
    assert set(stored(sq, "TIZE", "5")) == {b["t"] for b in real} | {ts(14, 0, D1)}
    assert all(r[4] > 0 for tf in ("5", "15", "30", "60") for r in stored(sq, "TIZE", tf).values())
    assert out["rows_lacking_with_volume"] == 1 and out["rows_dropped"] == 5
    logged = sq._conn().execute("SELECT COUNT(*) FROM reseal_changes WHERE reason='night-volume-0'").fetchone()[0]
    assert logged == out["rows_dropped"], "every deleted row can be restored"


@pytest.mark.parametrize("how", ["silent", "fails"])
def test_a_vendor_that_says_nothing_changes_nothing(env, how):
    sq, v = env
    seed(sq, "TIZE", [zero(ts(9, 45, D0)), zero(ts(9, 45, D1))])
    if how == "fails":
        v["fail"].add("TIZE")
    before = {tf: stored(sq, "TIZE", tf) for tf in ("5", "15", "30", "60")}
    out = night()
    assert {tf: stored(sq, "TIZE", tf) for tf in before} == before and len(before["5"]) == 2
    assert out["silent" if how == "silent" else "failed"] == 1


def test_a_bar_the_vendor_holds_is_never_dropped_whatever_its_volume(env):
    sq, v = env
    rows = [zero(ts(9, 45, D1)), *five(D1)[10:12]]
    seed(sq, "AAA", rows)
    v["rows"]["AAA"] = rows
    night()
    assert ts(9, 45, D1) in stored(sq, "AAA", "5") and ts(9, 30, D1) in stored(sq, "AAA", "60")


def test_old_rows_of_another_vendor_widen_the_one_read_of_an_uncovered_ticker(env):
    sq, v = env
    old = ts(9, 45, (2026, 10, 21))
    seed(sq, "TIZE", five(D1)[:2])
    sq.put_bars("TIZE", "15", [zero(old)])
    v["rows"]["TIZE"] = [dict(five(D1)[0], t=ts(12, 45, (2026, 10, 20)))] + five(D1)[:2]
    night()
    assert old not in stored(sq, "TIZE", "15")
    assert v["calls"][0][2] <= old * 1000


def test_a_split_basis_is_left_to_the_split_repair(env):
    sq, v = env
    rows = five(D0) + five(D1)
    seed(sq, "SPL", rows)
    v["rows"]["SPL"] = [dict(b, o=b["o"] * 2, h=b["h"] * 2, l=b["l"] * 2, c=b["c"] * 2, v=b["v"] // 2) for b in rows]
    before = stored(sq, "SPL", "5")
    assert night()["split_basis"] == 1 and stored(sq, "SPL", "5") == before


def test_a_repaired_spike_is_not_undone(env, monkeypatch):
    sq, v = env
    from api.services import spike_repair
    seed(sq, "AAA", five(D0) + five(D1))
    t = ts(11, 0, D0)
    v["rows"]["AAA"] = [dict(b, h=b["h"] + 9) if b["t"] == t else b for b in five(D0) + five(D1)]
    monkeypatch.setattr(spike_repair, "repaired_keys", lambda *a: {t})
    night()
    assert stored(sq, "AAA", "5")[t][1] < 80


# ---- when it runs ------------------------------------------------------------------------------------------------

def test_it_is_due_once_after_the_settle_and_never_in_the_session(env, monkeypatch):
    at = lambda h, m, day=D1: datetime(*day, h, m, tzinfo=ET)
    assert nr.due(at(22, 0)) == YMD
    assert nr.due(at(3, 0, (2026, 12, 11))) == YMD
    assert nr.due(at(9, 45, (2026, 12, 11))) is None and nr.due(at(4, 0, (2026, 12, 11))) is None
    monkeypatch.setitem(bls._settle, "running", True)
    assert nr.due(at(22, 0)) is None
    monkeypatch.setitem(bls._settle, "running", False)
    monkeypatch.setitem(bls._settle, "done_ymd", None)
    assert nr.due(at(22, 0)) is None                            # not settled yet
    monkeypatch.setitem(bls._settle, "done_ymd", YMD)
    monkeypatch.setenv("BARS_NIGHTLY_REPAIR_ENABLED", "0")
    assert nr.due(at(22, 0)) is None
    monkeypatch.delenv("BARS_NIGHTLY_REPAIR_ENABLED")
    night()
    assert nr.due(at(22, 0)) is None                            # done for that day


def test_a_night_cut_short_resumes_where_it_stopped(env):
    sq, v = env
    for s in ("AAA", "BBB", "CCC"):
        seed(sq, s, five(D1)[:3])
        v["rows"][s] = five(D1)[:3]
    left = [3]

    def clock():                                                # the next session opens after the first ticker
        left[0] -= 1
        return NIGHT if left[0] > 0 else datetime(2026, 12, 11, 4, 1, tzinfo=ET)
    nr.WORKERS, was = 1, nr.WORKERS
    try:
        first = nr.run_night(YMD, clock=clock)
        done = [c[0] for c in v["calls"]]
        assert first["ended"] == "stopped" and 0 < len(done) < 3
        assert nr.due(NIGHT) == YMD
        v["calls"].clear()
        assert night()["ended"] == "done"
        assert sorted(done + [c[0] for c in v["calls"]]) == ["AAA", "BBB", "CCC"]
    finally:
        nr.WORKERS = was


# ---- the packs (the worker's own nightly pass) -------------------------------------------------------------------

def test_the_pack_pass_drops_the_same_rows_before_its_proof(monkeypatch):
    from tests import test_ffseed_intraday as tf
    st, calls = tf.FakeStore(), []
    for k, rows in tf.forming(tf.FRI, 10, 16).items():
        st.put("THIN", k, rows)
    seen = []

    def drop(sym, tfs, lo, hi, rows):
        seen.append((sym, tfs, lo, hi, len(rows) > 0))
        st.put(sym, tfs[0], [])                                  # a delete moves the series' revision
        return {tfs[0]: 1}
    monkeypatch.setattr(tf.intraday, "save_ledger", lambda led: None)
    stats = tf.intraday.complete_session(tf.FRI, ["THIN"], **st.kw(tf.provider(calls), drop=drop))
    lo, hi = tf.intraday.day_bounds(tf.FRI)
    assert seen == [("THIN", ("5",), lo, hi, True), ("THIN", ("15", "30", "60"), lo, hi, True)]
    assert stats["tfs"]["5"]["foreign"] == 1 and stats["tfs"]["15"]["foreign"] == 1
    assert stats["tfs"]["5"]["done"] == 1 and stats["tfs"]["60"]["done"] == 1


def test_the_pack_pass_proof_still_holds_after_the_drop(tmp_path, monkeypatch):
    from tests import test_ffseed_intraday as tf
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    st = tf.FakeStore()

    def drop(sym, tfs, lo, hi, rows):
        st.put(sym, tfs[0], [])
        return {}
    tf.intraday.complete_session(tf.FRI, ["THIN"], **st.kw(tf.provider([]), drop=drop))
    proven = tf.intraday.known_complete(tf.FRI, rev=st.rev)
    assert all(proven("THIN", t) for t in tf.ffseed.GATED_TFS)
