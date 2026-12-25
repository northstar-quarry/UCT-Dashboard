"""ONE RULE FOR A DERIVED BAR, ON BOTH STORES (2026-12-14; BARS_DERIVE_FROM_BASE 0 | dry | 1; bars_fetch.rederive_above /
rederive_span / plan_rederive, bars_derive_backfill). pack_reconcile 2026-12-14 ~03:40Z: ext-universe 30m flagged
231,925 (196,832 on high / low), 60m 135,282, about 20 times their own 5m / 15m: the worker held the vendor's native
15m and derived 30m / 60m from it; bars-api derived its 30m / 60m out of step with its own stored 15m. With the switch
a 15m IS its stored 5m's resample and a 30m / 60m its stored 15m's, on every write path of both services.
A real bars.db; prices synthetic."""
import json
import logging
import time
import warnings
from datetime import date, datetime, timedelta

import pytest

from api.services import bars_derive_backfill as bf, bars_fetch, bars_live_store as bls, bars_sqlite as bs
from api.services import bars_vendor_check as vc, ffseed_intraday as intraday, pack_reconcile as pr, settle_share
from api.services import spike_repair
from tests.test_bars_night_fill import AT, D0, D1, NIGHT, ET, env, five, seed, stored, ts  # noqa: F401 -- fixture

ENV = bars_fetch.DERIVE_ENV
X = ts(11, 0)                                   # the damaged 15m of D1 (11:00-11:15 ET)
TFS = ("15", "30", "60")


def bucket(tf, t=X):
    return bars_fetch._derived_bucket_start(tf, t)


def raw_set(sym, tf, t, **px):
    """A stored row changed under the store (what an older writer left), no hook, no revision."""
    o, h, l, c, v = stored(bs, sym, tf)[t]
    new = {**dict(zip("ohlcv", (o, h, l, c, v))), **px}
    bs._conn().execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=?",
                       (new["o"], new["h"], new["l"], new["c"], new["v"], sym, tf, t))
    bs._conn().commit()


def late_print(sym="AZO", t=X, by=3.0):
    """The native 15m's late print, and the 30m / 60m derived from it (the defect)."""
    for tf in TFS:
        b = bucket(tf, t)
        raw_set(sym, tf, b, h=round(stored(bs, sym, tf)[b][1] + by, 4))


def short_bar(sym="AZO", t=X, by=0.05, dv=100):
    """A stored 15m / 30m / 60m SHORT of what its stored base holds (a high under its 5m's, `dv` shares fewer): the
    base explains it whole, so the rule rebuilds it (`tests/test_bars_derive_many.py`)."""
    for tf in TFS:
        b = bucket(tf, t)
        _o, h, _l, _c, v = stored(bs, sym, tf)[b]
        raw_set(sym, tf, b, h=round(h - by, 4), v=v - dv)


def made_of_5m(sym="AZO"):
    """Every tier as the stored 5m makes it."""
    f5 = [{"t": t, "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]} for t, r in sorted(stored(bs, sym, "5").items())]
    f15 = bars_fetch._resample_derived("15", f5)
    return {"15": f15, "30": bars_fetch._resample_derived("30", f15), "60": bars_fetch._resample_derived("60", f15)}


def as_row(b):
    return (b["o"], b["h"], b["l"], b["c"], b["v"])


def _halfday_afternoon(tf, t):
    """The bucket meets 13:00-16:00 ET of a half day: never derived (2026-12-18, `bars_fetch._derive_halfday`)."""
    from api.services.nyse_calendar import NYSE_EARLY_CLOSES_YYYYMMDD
    d = datetime.fromtimestamp(t, ET)
    if int(d.strftime("%Y%m%d")) not in NYSE_EARLY_CLOSES_YYYYMMDD:
        return False
    lo, hi = (int(datetime(d.year, d.month, d.day, h, 0, tzinfo=ET).timestamp()) for h in (13, 16))
    return t < hi and bars_fetch._bucket_end(tf, t, int(tf) * 60) > lo


def assert_the_rule(sym="AZO", tfs=TFS, floor=False):
    """Every tier as its stored 5m makes it (but a half day's afternoon, never derived). `floor`: a stored volume over
    the made one inside the rounding stays (a derive never lowers a stored volume, `bars_fetch._derive_volume`): the
    prices exact, the shares in [made, made + DERIVE_VOL_TOL_PER_MIN a minute]."""
    want = made_of_5m(sym)
    for tf in tfs:
        held = stored(bs, sym, tf)
        for b in want[tf]:
            if _halfday_afternoon(tf, b["t"]):
                continue
            where = (tf, datetime.fromtimestamp(b["t"], ET))
            if not floor:
                assert held[b["t"]] == as_row(b), where
                continue
            assert held[b["t"]][:4] == as_row(b)[:4], where
            assert b["v"] <= held[b["t"]][4] <= b["v"] + bars_fetch.DERIVE_VOL_TOL_PER_MIN * int(tf), where


@pytest.fixture
def sq(env, monkeypatch):
    s, _v = env
    for k, v in (("BARS_NIGHT_FILL", "0"), ("BARS_SPLIT_AUTO", "0")):
        monkeypatch.setenv(k, v)
    monkeypatch.delenv(ENV, raising=False)
    # the hook planned on the writer's thread, so a write's own assertions read its result (the queue itself:
    # tests/test_bars_derive_hook_queue.py)
    monkeypatch.setenv("BARS_DERIVE_HOOK_INLINE", "1")
    # the rule's mechanics over a synthetic regular session of ~1,000 shares a 5m, which the regular-hours thin guard
    # (2026-12-18) would keep whole: that guard's own cases are tests/test_bars_derive_hardening.py
    monkeypatch.setenv("BARS_DERIVE_RTH_THIN_VOL", "0")
    bars_fetch._derive_queue_reset()
    monkeypatch.setattr(vc, "PAUSE_S", 0.0)
    monkeypatch.setattr(vc, "REST", 0.0)
    bars_fetch._derive_tally.clear()
    monkeypatch.setitem(bars_fetch._derive_read_state, "spike", None)    # this store's own spike table (or none)
    seed(s, "AZO", five(D0) + five(D1))          # every tier made of the 5m (the switch is off here)
    bars_fetch._derive_batched_ok(bs._conn())    # the once-a-process probe, before anything counts statements
    yield s
    bars_fetch._derive_tally.clear()
    bars_fetch._derive_queue_reset()


# ---- off: nothing moves ------------------------------------------------------------------------------------------

def test_off_by_default_every_path_is_as_before(sq, monkeypatch):
    late_print()
    was = {tf: stored(sq, "AZO", tf) for tf in TFS}
    revs = {tf: sq.series_meta("AZO", tf)["rev"] for tf in TFS}
    assert bars_fetch.derive_mode() == "off" and bf.mode() == "off"
    sq.put_bars("AZO", "5", [{**five(D1)[18], "v": 9999}])
    assert {tf: stored(sq, "AZO", tf) for tf in TFS} == was, "the write's own tier only"
    assert {tf: sq.series_meta("AZO", tf)["rev"] for tf in TFS} == revs
    assert bars_fetch.rederive_above("AZO", "5", [X]) is None and bars_fetch.rederive_span("AZO", X, X + 900) is None
    assert intraday.tf_roles() == (("5", "15"), ("30", "60"), "15")
    assert bf.due(AT) is None and bf.run(NIGHT, clock=lambda: AT) == {"refused": "BARS_DERIVE_FROM_BASE is off"}
    assert bars_fetch._derive_tally == {}, "off computes nothing"
    for v in ("0", "", "no", "off"):
        monkeypatch.setenv(ENV, v)
        assert bars_fetch.derive_mode() == "off"


# ---- the write's own hook ----------------------------------------------------------------------------------------

def test_a_5m_write_rebuilds_the_15m_and_the_30m_60m_above_it(sq, monkeypatch):
    late_print()
    monkeypatch.setenv(ENV, "1")
    revs = {tf: sq.series_meta("AZO", tf)["rev"] for tf in TFS}
    sq.put_bars("AZO", "5", [{**five(D1)[19], "v": 5555}])          # the 11:05 5m, a late-reported volume
    assert_the_rule()
    for tf in TFS:
        assert stored(sq, "AZO", tf)[bucket(tf)][1] < 80, "the late print is gone"
        assert sq.series_meta("AZO", tf)["rev"] > revs[tf], "a held copy is told"


def test_a_native_15m_write_is_its_5m_again(sq, monkeypatch):
    native = dict(next(b for b in made_of_5m()["15"] if b["t"] == X))
    native.update(h=round(native["h"] + 3.0, 4), v=native["v"] + 10)  # a late print its own 5m never had (its shares
    sq.put_bars("AZO", "15", [native])                                   # within the rounding: `_derive_volume`)
    assert stored(sq, "AZO", "15")[X] == as_row(native), "off: the vendor's 15m stands (not vacuous)"
    monkeypatch.setenv(ENV, "1")
    sq.put_bars("AZO", "15", [{**native, "v": native["v"] + 1}])      # the next read of it
    assert_the_rule(floor=True)
    assert stored(sq, "AZO", "15")[X][4] == native["v"] + 1, "the print gone, the stored shares kept (never lowered)"


def test_a_native_15m_holding_shares_its_5m_lacks_stays(sq, monkeypatch):
    """(2026-12-17) A derive never LOSES prints: a native 15m with 50 shares its own 5m never had (past the rounding,
    one share a minute) stays whole (`base_short`), and the 30m / 60m above are built from it as it stands."""
    native = dict(next(b for b in made_of_5m()["15"] if b["t"] == X))
    native.update(h=round(native["h"] + 3.0, 4), v=native["v"] + 50)
    monkeypatch.setenv(ENV, "1")
    bars_fetch._derive_tally.clear()
    sq.put_bars("AZO", "15", [native])
    assert stored(sq, "AZO", "15")[X] == as_row(native)
    assert bars_fetch.derive_tally()["skipped"]["15"]["base_short"] == 1, "planned from its 5m, and left"
    for tf in ("30", "60"):
        assert stored(sq, "AZO", tf)[bucket(tf)][1] == native["h"], "the 30m / 60m are their stored 15m's"


def test_a_15m_with_no_5m_under_it_stays_and_the_30m_60m_follow_it(sq, monkeypatch):
    old = (2026, 12, 8)
    deep = bars_fetch._resample_derived("15", five(old))                # a deep 15m: no 5m stored for that day
    sq.put_bars("DEEP", "15", deep)
    for tf in ("30", "60"):
        sq.put_bars("DEEP", tf, [{**b, "h": round(b["h"] + 2, 4)} for b in bars_fetch._resample_derived(tf, deep)])
    lone = ts(17, 0, old)
    sq.put_bars("DEEP", "30", [{"t": lone, "o": 80.0, "h": 80.5, "l": 79.5, "c": 80.0, "v": 10}])  # nothing under it
    # every stored 15m one share off under the store, so the read below changes each row (a row that is the stored row
    # itself goes to no hook: tests/test_bars_derive_unchanged_rows.py)
    bs._conn().execute("UPDATE ohlcv SET v = v - 1 WHERE ticker='DEEP' AND tf='15'")
    bs._conn().commit()
    monkeypatch.setenv(ENV, "1")
    sq.put_bars("DEEP", "15", deep)                                       # a read of that 15m (as it was)
    assert stored(sq, "DEEP", "15") == {b["t"]: as_row(b) for b in deep}, "no 5m: the 15m stays the vendor's"
    for tf in ("30", "60"):
        held = stored(sq, "DEEP", tf)
        for b in bars_fetch._resample_derived(tf, deep):
            assert held[b["t"]] == as_row(b), tf
    assert stored(sq, "DEEP", "30")[lone] == (80.0, 80.5, 79.5, 80.0, 10), "never deleted"


def test_dry_plans_and_logs_and_writes_nothing(sq, monkeypatch, caplog):
    late_print()
    monkeypatch.setenv(ENV, "dry")
    was = {tf: stored(sq, "AZO", tf) for tf in TFS}
    sq.put_bars("AZO", "5", [{**five(D1)[19], "v": 5555}])
    sq.put_bars("AZO", "5", [{**five(D1)[19], "v": 5556}])            # planned twice: counted once
    assert {tf: stored(sq, "AZO", tf) for tf in TFS} == was
    with caplog.at_level(logging.WARNING, logger="api.services.bars_fetch"):
        out = bars_fetch.derive_tally(log=True)
    assert out["planned"] == {"15": 1, "30": 1, "60": 1} and out["written"] == {"15": 0, "30": 0, "60": 0}
    assert out["calls"] == 2 and {(x["tf"], x["t"]) for x in out["top"]} == {(tf, bucket(tf)) for tf in TFS}
    assert any(r.getMessage().startswith("[derive-from-base] (dry) {") for r in caplog.records)
    assert bars_fetch.derive_tally()["calls"] == 0, "a new window after the line"


def test_the_guards_leave_what_they_name(sq, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    basis, spiked, gone = ts(10, 0), ts(12, 0), ts(13, 0)
    raw_set("AZO", "15", basis, o=160.0, c=160.2, h=160.5)              # another split basis than its 5m
    raw_set("AZO", "15", spiked, h=99.0)                                  # a 15m the spike repair changed itself
    spike_repair.record_keys("AZO", "15", [spiked], time.time())
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='AZO' AND tf='15' AND ts=?", (gone,))
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='AZO' AND tf='5' AND ts=?", (ts(9, 30, D0),))   # the 5m starts at 9:35
    bs._conn().commit()
    lo, hi = ts(4, 0, D0), ts(20, 0)
    changes, counts = bars_fetch.plan_rederive("AZO", lo=lo, hi=hi, now=ts(15, 50))
    c15 = counts["15"]
    assert (c15["basis"], c15["spike"], c15["head"]) == (1, 1, 1)
    assert c15["forming"] == 1, "15:45-16:00 is still forming at 15:50"
    assert [t for t, old, _n in changes["15"]] == [gone], "the hole inside the series is the only 15m planned"
    _c, kept = bars_fetch.plan_rederive("AZO", lo=lo, hi=hi, insert=False)
    assert kept["15"]["outside"] == 1, "nothing is inserted where the caller says so"
    tail = ts(16, 0)                                                      # past the stored 15m's tail
    sq.put_bars("AZO", "5", [{"t": tail, "o": 78.0, "h": 78.2, "l": 77.8, "c": 78.1, "v": 5}])
    assert tail not in stored(sq, "AZO", "15"), "a series' tail is never extended by the rule"
    bars_fetch.rederive_span("AZO", lo, hi)
    held = stored(sq, "AZO", "15")
    assert held[basis][0] == 160.0 and held[spiked][1] == 99.0 and gone in held


def made15(t=X):
    return next(b for b in made_of_5m()["15"] if b["t"] == t)


def test_a_change_keeps_every_stored_price_that_is_the_same_price(sq):
    o5 = round(stored(sq, "AZO", "15")[X][0] + 0.00004, 6)                # a 5th decimal (the vendor's own rounding)
    raw_set("AZO", "15", X, o=o5, v=1)
    changes, _c = bars_fetch.plan_rederive("AZO", fifteen=[X])
    (t, old, new), = changes["15"]
    assert old[0] == o5 and new["o"] == o5 and new["v"] == made15()["v"], "only the volume moves"


# ---- the callers that gated it -------------------------------------------------------------------------------------

def test_the_settle_rederive_has_no_material_gate(sq, monkeypatch):
    lo, hi = ts(4, 0), ts(20, 0)
    raw_set("AZO", "15", X, v=stored(sq, "AZO", "15")[X][4] - 50)       # under the settle's 100-share floor (short:
    bls._settle_rederive("AZO", lo, hi, time.time())                     # 50 more would be `base_short`)
    assert stored(sq, "AZO", "15")[X][4] == made15()["v"] - 50, "off: the settle's floor keeps it (not vacuous)"
    monkeypatch.setenv(ENV, "1")
    n, held, clean = bls._settle_rederive("AZO", lo, hi, time.time())
    assert n >= 1 and held == ["15", "30", "60"] and clean == ["15", "30", "60"]
    assert_the_rule()


def _vendor(monkeypatch, rows, now):
    from zoneinfo import ZoneInfo

    class _Utc(datetime):
        @classmethod
        def utcnow(cls):
            return now.astimezone(ZoneInfo("UTC")).replace(tzinfo=None)
    monkeypatch.setattr(bars_fetch._time, "time", lambda: now.timestamp())
    monkeypatch.setattr(bars_fetch, "datetime", _Utc)
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: type("C", (), {"_api_key": "k"})())
    monkeypatch.setattr(bars_fetch, "_is_intraday_stale", lambda rows_: False)
    monkeypatch.setattr(bars_fetch, "_paginate_massive_aggs", lambda client, url: [{**b, "t": b["t"] * 1000} for b in rows])


@pytest.mark.parametrize("tf", ["30", "60"])
def test_the_delta_heal_rebuilds_its_whole_window_not_the_heal_floor(sq, monkeypatch, tf):
    early = ts(10, 0, D0)                                                # a day back: below the 8-hour heal floor
    late_print(t=early)
    native = [{**b, "h": round(b["h"] + 7, 4), "v": b["v"] + 10} for b in made_of_5m()["15"]]   # the vendor's own 15m
    monkeypatch.setenv(ENV, "1")
    _vendor(monkeypatch, native, AT)
    bars_fetch._delta_intraday("AZO", tf, bs.get_last_ts("AZO", tf))
    assert_the_rule(floor=True)                                          # the vendor's +10 shares are never lowered


def test_the_full_history_fetch_saves_its_15m_and_answers_from_the_stored_base(sq, monkeypatch):
    native = [{**b, "h": round(b["h"] + 3, 4)} for b in made_of_5m()["15"]]
    monkeypatch.setattr(bars_fetch, "fetch_with_validation", lambda *a, **k: [dict(b) for b in native])
    monkeypatch.setattr(bars_fetch, "_stale_fetch", lambda rows: False)
    off = bars_fetch._fetch_intraday("AZO", "30", 100)
    assert max(b["h"] for b in off) == max(b["h"] for b in native), "off: the answer resampled in memory"
    monkeypatch.setenv(ENV, "1")
    on = bars_fetch._fetch_intraday("AZO", "30", 100)
    assert [as_row(b) for b in on] == [as_row(b) for b in made_of_5m()["30"]]
    assert_the_rule(tfs=("15",))


def test_the_settle_share_apply_ends_with_the_rule(sq, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    b = five(D1)[19]
    obj = {"ymd": int(D1[0] * 10000 + D1[1] * 100 + D1[2]),
           "tickers": {"AZO": {"at": time.time(), "rows": {"5": [[b["t"], b["o"], b["h"] + 0.3, b["l"], b["c"], 7777]]}}}}
    st = settle_share.apply_day(obj, write=True)
    assert st["rows"] == 1 and st.get("derived", 0) >= 3
    assert_the_rule()
    assert stored(sq, "AZO", "15")[X][1] == round(b["h"] + 0.3, 4)


# ---- the worker's pass ---------------------------------------------------------------------------------------------

def test_the_worker_builds_its_15m_from_its_5m(sq, monkeypatch):
    from tests.test_ffseed_intraday import AFTER, FRI, FakeStore, provider
    monkeypatch.setenv(ENV, "1")
    assert intraday.tf_roles() == (("5",), ("15", "30", "60"), "5")
    st, calls = FakeStore(), []

    def derive(sym, tf, from_ts):
        fb = bars_fetch._derived_bucket_start(tf, from_ts)
        base = [r for t, r in sorted(st.rows.get((sym, bars_fetch.derive_base_of(tf)), {}).items()) if t > fb - 1]
        return [r for r in bars_fetch._resample_derived(tf, base) if r["t"] >= fb]
    kw = st.kw(provider(calls))
    kw["derive"] = derive
    stats = intraday.complete_session(FRI, ["NEW"], reread=(), **kw)
    assert {c[1] for c in calls} == {"5"}, "the vendor's 15m is never read"
    assert all(stats["tfs"][tf]["done"] == 1 for tf in ("5", "15", "30", "60")), stats["tfs"]
    f5 = [b for _t, b in sorted(st.rows[("NEW", "5")].items())]
    f15 = bars_fetch._resample_derived("15", f5)
    assert [b for _t, b in sorted(st.rows[("NEW", "15")].items())] == f15
    assert [b for _t, b in sorted(st.rows[("NEW", "60")].items())] == bars_fetch._resample_derived("60", f15)
    assert AFTER > ts(20, 0, (2026, 11, 20)) - 1
    # and the real pass's own derivation reads the stored 5m
    late_print()
    got = intraday._derive("AZO", "15", ts(4, 0, D1))
    assert [as_row(b) for b in got] == [as_row(b) for b in made_of_5m()["15"] if b["t"] >= ts(4, 0, D1)]


# ---- the arbiter ---------------------------------------------------------------------------------------------------

def test_the_reconcile_arbitrates_on_the_5m_made_family(sq, monkeypatch):
    f5 = five(D1)
    native = [{**b, "h": round(b["h"] + 3, 4)} for b in bars_fetch._resample_derived("15", f5)]
    off = pr._vendor_series(f5, native)
    assert off["15"][X]["h"] == native[[b["t"] for b in native].index(X)]["h"], "off: the native 15m, as before"
    monkeypatch.setenv(ENV, "1")
    on = pr._vendor_series(f5, native)
    for tf, d in (("15", "15d"), ("30", "30d"), ("60", "60d"), ("eth60", "eth60d")):
        assert on[tf] == on[d], tf
    asked = []
    monkeypatch.setattr(pr, "_arb_take", lambda: None)
    monkeypatch.setattr(bls, "_fetch", lambda sym, tf, lo, hi: asked.append(tf) or [])
    pr._vendor_day("AZO", NIGHT)
    assert asked == [5], "no store holds a native 15m: it is never read"


# ---- the one-off sweep of what is stored ---------------------------------------------------------------------------

def _sweep(monkeypatch, how, **kw):
    monkeypatch.setenv(ENV, how)
    return bf.run(NIGHT, clock=lambda: AT, now_ts=AT.timestamp(), **kw)


def test_the_backfill_dry_counts_per_tf_and_the_largest_and_writes_nothing(sq, monkeypatch, caplog):
    late_print()
    was = {tf: stored(sq, "AZO", tf) for tf in TFS}
    with caplog.at_level(logging.WARNING, logger="api.services.bars_derive_backfill"):
        out = _sweep(monkeypatch, "dry")
    assert out["per_tf"] == {"15": 1, "30": 1, "60": 1} and out["total"]["written"] == 0 and out["done"]
    assert out["top"][0]["sym"] == "AZO" and {x["tf"] for x in out["top"]} == set(TFS)
    assert {tf: stored(sq, "AZO", tf) for tf in TFS} == was
    assert any(r.getMessage().startswith("[derive-backfill] (dry) {") for r in caplog.records)


def test_the_backfill_writes_logs_first_and_undo_puts_it_back(sq, monkeypatch, tmp_path):
    late_print()
    was = {tf: stored(sq, "AZO", tf) for tf in TFS}
    out = _sweep(monkeypatch, "1")
    assert out["total"]["written"] == 3 and out["done"]
    assert_the_rule()
    logged = [json.loads(x) for x in (tmp_path / bf.LOG_FILE).read_text().splitlines()]
    assert {(r[0], r[1], r[2]) for r in logged} == {("AZO", tf, bucket(tf)) for tf in TFS}
    assert bf.due(AT) is None and _sweep(monkeypatch, "1")["tonight"]["rows"] == 0, "done: once"
    assert _sweep(monkeypatch, "undo")["total"]["written"] == 3
    assert {tf: stored(sq, "AZO", tf) for tf in TFS} == was


def test_the_backfill_resumes_from_its_cursor_under_its_nightly_cap(sq, monkeypatch):
    seed(sq, "BZO", five(D0) + five(D1))
    late_print("AZO")
    late_print("BZO")
    monkeypatch.setenv("BARS_DERIVE_BACKFILL_MAX_ROWS", "2")
    first = _sweep(monkeypatch, "1", symbols=["AZO", "BZO"])
    assert first["ended"] == "tonight's rows are spent" and first["cursor"] == "AZO" and not first["done"]
    second = bf.run(NIGHT + 1, clock=lambda: AT, now_ts=AT.timestamp(), symbols=["AZO", "BZO"])
    assert second["cursor"] == "BZO" and second["total"]["written"] == 6
    assert_the_rule("AZO")
    assert_the_rule("BZO")
    assert bf.max_rows() == 2
    monkeypatch.delenv("BARS_DERIVE_BACKFILL_MAX_ROWS")
    assert bf.max_rows() == 200_000, "raised from the 15m-from-5m pass's 20,000"


def test_the_backfill_runs_in_quiet_hours_only(sq, monkeypatch):
    monkeypatch.setenv(ENV, "dry")
    assert bf.due(datetime(*D1, 10, 0, tzinfo=ET)) is None, "never in the session"
    assert bf.before_build(date(*D1), now=datetime(*D1, 15, 0, tzinfo=ET)) is None
    assert bf.due(AT) == NIGHT


# ---- the cost of the write path ------------------------------------------------------------------------------------

def _sessions(n, end=date(2026, 12, 10)):
    out, d = [], end
    while len(out) < n:
        if bars_fetch._is_trading_day_ymd(d):
            out.append(d)
        d -= timedelta(days=1)
    return sorted(out)


def _extended(d, k):
    t0 = int(datetime(d.year, d.month, d.day, 4, 0, tzinfo=ET).timestamp())
    out = []
    for i in range(192):                                                   # 04:00-20:00 ET
        p = round(50.0 + ((i + k) % 13) * 0.05, 4)
        out.append({"t": t0 + i * 300, "o": p, "h": round(p + 0.1, 4), "l": round(p - 0.1, 4), "c": round(p + 0.03, 4),
                    "v": 100 + i})
    return out


def test_the_write_path_cost_is_batched_whatever_the_series(sq, monkeypatch):
    """A constant number of reads per write (never a SELECT a row) and the hook's own time, on a large series: 120
    extended sessions (23,040 5m rows, 7,680 15m, 3,840 30m, 2,040 60m) rewritten at once, beside a one-row write."""
    rows = [b for k, d in enumerate(_sessions(120)) for b in _extended(d, k)]
    seed(sq, "BIG", rows)
    monkeypatch.setenv(ENV, "1")
    c = bs._conn()
    phase, sel = {"at": None}, {"plan": 0, "hook": 0}
    real_plan, real_rederive = bars_fetch.plan_rederive, bars_fetch._rederive

    def plan(*a, **k):
        prev, phase["at"] = phase["at"], "plan"
        try:
            return real_plan(*a, **k)
        finally:
            phase["at"] = prev

    def rederive(*a, **k):
        phase["at"] = "hook"
        try:
            return real_rederive(*a, **k)
        finally:
            phase["at"] = None
    monkeypatch.setattr(bars_fetch, "plan_rederive", plan)
    monkeypatch.setattr(bars_fetch, "_rederive", rederive)

    def measured(write):
        sel.update(plan=0, hook=0)
        bars_fetch._derive_tally.clear()
        c.set_trace_callback(lambda q: sel.__setitem__(phase["at"], sel[phase["at"]] + 1)
                             if phase["at"] and q.lstrip().upper().startswith("SELECT") else None)
        try:
            t0 = time.perf_counter()
            write()
            wall = (time.perf_counter() - t0) * 1000.0
        finally:
            c.set_trace_callback(None)
        t = bars_fetch.derive_tally()
        return dict(sel), t["ms"], wall, sum(t["written"].values())
    big = measured(lambda: sq.put_bars("BIG", "5", [{**b, "v": b["v"] + 1} for b in rows]))
    one = measured(lambda: sq.put_bars("BIG", "5", [{**rows[-40], "v": 5000}]))   # fewer: `base_short` (no write)
    assert_the_rule("BIG")
    msg = (f"[derive-cost] {len(rows):,}-row 5m write: planner {big[0]['plan']} SELECTs, its writes "
           f"{big[0]['hook']} more for {big[3]:,} derived rows, hook {big[1]:.0f} ms (the whole write {big[2]:.0f} ms); "
           f"1-row write: planner {one[0]['plan']} SELECTs, writes {one[0]['hook']} more for {one[3]} rows, "
           f"hook {one[1]:.1f} ms (the whole write {one[2]:.1f} ms)")
    warnings.warn(msg)
    # every bucket but the 2026-11-27 half day's 13:00-16:00 (12 15m, 6 30m, 3 60m: never derived, 2026-12-18)
    assert big[3] == 7680 + 3840 + 2040 - 21 and one[3] == 3, msg
    assert big[0]["plan"] == one[0]["plan"] == 1, "one statement a plan, whatever the write: " + msg
    assert big[0]["hook"] < big[3] / 50, msg            # the derived writes read in batches, never a row at a time
    assert big[1] < 20_000 and one[1] < 500, msg


# ---- the hook's cost in production terms (2026-12-14, bars-api dry log: up to 998 ms a call, 164 ms on average) ----
# bars-api serves from many threads, so the hook's thread waits for the GIL after every point where it gives it up.
# Python's sqlite3 gives it up around EVERY sqlite3_step: once per statement and once per row fetched. A planner that
# reads row by row therefore pays one GIL hand-off (up to `sys.getswitchinterval()`, 5 ms) per row and per statement as
# soon as one other thread is busy: ~30 hand-offs for a 1-row write, hundreds for a day's span. The store below is a
# realistic size (many tickers, months of extended sessions, the spike repair's keys table); the cost is measured
# three ways: the GIL hand-offs per call (statements + rows stepped), the time alone, and the time beside a busy thread.

class _Steps:
    """A connection that counts the sqlite3_step calls made through it (each one releases the GIL)."""

    def __init__(self, c, box):
        self._c, self._box = c, box

    def execute(self, *a):
        cur = self._c.execute(*a)
        self._box["steps"] += 1                       # the execute's own first step
        return _StepCursor(cur, self._box)

    def __getattr__(self, k):
        return getattr(self._c, k)


class _StepCursor:
    def __init__(self, cur, box):
        self._cur, self._box = cur, box

    def fetchall(self):
        rows = self._cur.fetchall()
        self._box["steps"] += len(rows)
        return rows

    def fetchone(self):
        r = self._cur.fetchone()
        self._box["steps"] += 1
        return r

    def __iter__(self):
        for r in self._cur:
            self._box["steps"] += 1
            yield r

    def __getattr__(self, k):
        return getattr(self._cur, k)


def _bulk_store(syms, days):
    """Many tickers' 5m and the 15m / 30m / 60m made of it, written straight into the table (a store's own size)."""
    rows = []
    for k, sym in enumerate(syms):
        f5 = [b for j, d in enumerate(days) for b in _extended(d, j + k)]
        f15 = bars_fetch._resample_derived("15", f5)
        for tf, bars in (("5", f5), ("15", f15), ("30", bars_fetch._resample_derived("30", f15)),
                         ("60", bars_fetch._resample_derived("60", f15))):
            rows += [(sym, tf, b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in bars]
    c = bs._conn()
    c.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)", rows)
    c.commit()
    return len(rows)


def test_the_hook_costs_its_touched_buckets_not_the_store(sq, monkeypatch):
    import statistics
    import sys
    import threading
    days = _sessions(30)
    n_store = _bulk_store([f"T{i:02d}" for i in range(40)], days)            # 40 tickers x 30 extended sessions
    big = [b for k, d in enumerate(_sessions(120)) for b in _extended(d, k)]
    seed(sq, "BIG", big)                                                     # the written ticker: 120 sessions
    spike_repair.record_keys("T07", "15", [int(b["t"]) for b in big[:3]], time.time())
    monkeypatch.setenv(ENV, "dry")
    box = {"steps": 0}
    real_plan = bars_fetch.plan_rederive

    def counted(*a, **k):
        k.setdefault("conn", _Steps(bs._conn(), box))
        return real_plan(*a, **k)
    monkeypatch.setattr(bars_fetch, "plan_rederive", counted)
    bump = {"v": 0}

    def write(rows):
        bump["v"] += 1                                       # a new volume each time: the write is never a no-op
        box["steps"] = 0
        bars_fetch._derive_tally.clear()
        sq.put_bars("BIG", "5", [{**b, "v": b["v"] + bump["v"]} for b in rows])
        t = bars_fetch.derive_tally()
        assert t["calls"] == 1, t
        return t["ms"], box["steps"]

    one, five_hundred = big[-100:-99], big[-700:-200]       # a finished 5m bucket; 500 rows over three sessions
    write(one)                                               # warm (statement cache, the one-off checks)
    alone_1 = [write(one) for _ in range(15)]
    alone_500 = [write(five_hundred) for _ in range(5)]
    stop, was = threading.Event(), sys.getswitchinterval()

    def busy():                                              # another serving thread with work to do
        x = 0
        while not stop.is_set():
            for _ in range(2000):
                x += 1
    sys.setswitchinterval(0.005)
    th = threading.Thread(target=busy, daemon=True)
    th.start()
    try:
        busy_1 = [write(one) for _ in range(5)]
        busy_500 = [write(five_hundred)]
    finally:
        stop.set()
        th.join()
        sys.setswitchinterval(was)
    # THE WORKER'S INGEST (production, worker dry 2026-12-14 21:37-21:42Z: 2,194 calls, 72 ms on average, up to 2.9 s,
    # 53% of the window): ticker after ticker, a whole extended session of 5m in ONE put_bars, over buckets whose
    # 15m / 30m / 60m the store never had (planned as inserts, old None, inside the series' span)
    c = bs._conn()

    def ingest(sym, d, busy_thread=False):
        rows = _extended(d, days.index(d) + int(sym[1:]))
        lo, hi = rows[0]["t"], rows[-1]["t"] + 300
        c.execute("DELETE FROM ohlcv WHERE ticker=? AND ts>=? AND ts<?", (sym, lo - 1800, hi + 1800))
        c.commit()                                             # the day the worker never had, at every timeframe
        box["steps"] = 0
        bars_fetch._derive_tally.clear()
        sq.put_bars(sym, "5", rows)
        t = bars_fetch.derive_tally()
        # 64 15m a session; a half day's 13:00-16:00 is never planned (`halfday`, 2026-12-18)
        assert t["calls"] == 1 and t["planned"]["15"] + t["skipped"]["15"]["halfday"] >= 64, t
        assert {x["old"] is None for x in t["top"]} == {True}, "new buckets, never held"
        return t["ms"], box["steps"]

    def busy_run(fn, n):
        stop.clear()
        th = threading.Thread(target=busy, daemon=True)
        sys.setswitchinterval(0.005)
        th.start()
        try:
            return [fn(i) for i in range(n)]
        finally:
            stop.set()
            th.join()
            sys.setswitchinterval(was)
    syms = [f"T{i:02d}" for i in range(40)]
    ing = [ingest(sym, days[15]) for sym in syms]
    ing_busy = busy_run(lambda i: ingest(syms[i], days[20]), 10)
    monkeypatch.setattr(bars_fetch, "_DERIVE_READ", "rows")          # the row-by-row read, beside it
    ing_rows = [ingest(sym, days[10]) for sym in syms[:10]]
    ing_rows_busy = busy_run(lambda i: ingest(syms[i], days[5]), 2)
    monkeypatch.setattr(bars_fetch, "_DERIVE_READ", "auto")
    med = lambda xs: statistics.median(m for m, _s in xs)    # noqa: E731
    msg = (f"[derive-cost] store {n_store + 4 * len(big):,} rows, 41 tickers. 1-row write: {alone_1[0][1]} GIL "
           f"hand-offs, {med(alone_1):.2f} ms alone, {med(busy_1):.1f} ms beside a busy thread; 500-row write: "
           f"{alone_500[0][1]} hand-offs, {med(alone_500):.1f} ms alone, {med(busy_500):.1f} ms beside a busy thread; "
           f"worker ingest (a 192-row session a ticker, new 15m / 30m / 60m): {ing[0][1]} hand-offs, "
           f"{med(ing):.1f} ms alone (max {max(m for m, _s in ing):.1f}), {med(ing_busy):.1f} ms beside a busy thread "
           f"(row by row: {ing_rows[0][1]} hand-offs, {med(ing_rows):.1f} ms alone, {med(ing_rows_busy):.1f} ms busy)")
    warnings.warn(msg)
    assert alone_1[0][1] <= 4 and alone_500[0][1] <= 4, "a constant number of steps whatever the write: " + msg
    assert max(s for _m, s in ing + ing_busy) <= 4, msg
    assert med(alone_1) <= 5.0 and med(alone_500) <= 50.0 and med(ing) <= 20.0, msg
    assert med(busy_1) <= 60.0 and med(busy_500) <= 150.0 and med(ing_busy) <= 80.0, msg


def test_the_hook_reads_one_row_and_only_indexed_ranges(sq):
    """The one statement a plan makes is a primary-key SEARCH on every table it reads (never a SCAN) and the store's
    REALs come back from it exactly (`quote()`, probed once a process)."""
    assert bars_fetch._derive_batched_ok(bs._conn()) is True
    spike_repair.record_keys("AZO", "15", [X], time.time())
    args = {"s": "AZO", **{f"i{tf}": "[[1, 2], [5, 9]]" for tf in ("5", "15", "30", "60")},
            **{f"{e}{tf}": 1 for tf in ("5", "15", "30", "60") for e in ("lo", "hi")}}
    for spike in (True, False):
        plan = [r[-1] for r in bs._conn().execute("EXPLAIN QUERY PLAN " + bars_fetch._DERIVE_SQL[spike],
                                                   args).fetchall()]
        reads = [p for p in plan if " ohlcv" in p or " o " in p or " k " in p or "series_meta" in p]
        assert reads and all(p.startswith("SEARCH") and "PRIMARY KEY" in p for p in reads), plan
        assert not [p for p in plan if p.startswith("SCAN") and "VIRTUAL TABLE" not in p and "CONSTANT" not in p
                    and "sqlite_master" not in p], plan


def _plans(keysets, spans):
    out = []
    for ks in keysets:
        out.append((bars_fetch.plan_rederive("AZO", fifteen=ks, now=ts(15, 50)), None))
    for lo, hi, ins in spans:
        out.append((bars_fetch.plan_rederive("AZO", lo=lo, hi=hi, insert=ins, now=ts(15, 50)), None))
    return out


def test_the_one_row_read_plans_what_the_row_by_row_read_plans(sq, monkeypatch):
    """Every guard of the rule read through the one-row read and through the row-by-row read (statement by statement,
    the fallback): the same plans, key sets scattered over days included; a TEXT price takes the row-by-row read."""
    late_print()
    basis, spiked, gone = ts(10, 0), ts(12, 0), ts(13, 0)
    raw_set("AZO", "15", basis, o=160.0, c=160.2, h=160.5)
    raw_set("AZO", "15", spiked, h=99.0)
    raw_set("AZO", "5", ts(14, 5), h=78.90000000000001)                 # a REAL no 15-digit text round-trips
    spike_repair.record_keys("AZO", "15", [spiked], time.time())
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='AZO' AND tf='15' AND ts=?", (gone,))
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='AZO' AND tf='5' AND ts=?", (ts(9, 30, D0),))
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='AZO' AND tf='30' AND ts=?", (ts(14, 0),))
    bs._conn().commit()
    keysets = [[X], [ts(9, 30, D0)], [ts(9, 35, D0), ts(15, 45)], [basis, spiked, gone, ts(14, 5)],
               [ts(9, 30, D0) + 900 * i for i in range(0, 26, 3)] + [X, gone], [ts(15, 45), ts(15, 50)]]
    spans = [(ts(4, 0, D0), ts(20, 0), True), (ts(4, 0, D0), ts(20, 0), False), (X - 17, X + 3600 + 7, True),
             (ts(9, 30, D0), ts(9, 30, D0) + 900, True)]
    one = _plans(keysets, spans)
    monkeypatch.setattr(bars_fetch, "_DERIVE_READ", "rows")
    rows = _plans(keysets, spans)
    assert one == rows
    assert sum(len(p[0][0]["15"]) for p in one) >= 6 and sum(p[0][1]["15"]["spike"] for p in one) >= 2, one
    assert sum(p[0][1]["15"]["head"] for p in one) >= 2 and sum(p[0][1]["15"]["basis"] for p in one) >= 2, one
    # scattered keys: what a set of buckets plans is what each plans alone
    monkeypatch.setattr(bars_fetch, "_DERIVE_READ", "auto")
    far = [ts(10, 15, D0), ts(13, 30)]
    together, _c = bars_fetch.plan_rederive("AZO", fifteen=far)
    alone = [bars_fetch.plan_rederive("AZO", fifteen=[k])[0] for k in far]
    assert {tf: sorted(together[tf]) for tf in TFS} == {tf: sorted(alone[0][tf] + alone[1][tf]) for tf in TFS}
    # a value the one row cannot carry exactly (a TEXT or BLOB: a quote in the block) is read row by row
    with pytest.raises(bars_fetch._NotPlain):
        bars_fetch._sql_rows("1,'7',1.0,1.0,1.0,5")
    assert bars_fetch._sql_rows("2,1.5,NULL,1.0e+16,7,5;1,0.1,2.0,1.0,1.0,-3") == {
        1: (1, 0.1, 2.0, 1.0, 1.0, -3), 2: (2, 1.5, None, 1e16, 7, 5)}
    rows_read = []
    real_rows = bars_fetch._derive_read_rows

    def not_plain(*a):
        raise bars_fetch._NotPlain
    monkeypatch.setattr(bars_fetch, "_derive_read_one", not_plain)
    monkeypatch.setattr(bars_fetch, "_derive_read_rows", lambda *a: rows_read.append(1) or real_rows(*a))
    assert bars_fetch.plan_rederive("AZO", fifteen=[X], now=ts(15, 50)) == rows[0][0] and rows_read == [1]


def test_a_base_written_between_the_plan_and_its_write_is_planned_again(sq, monkeypatch):
    """The plan is read outside the write lock, so the 5m can move before the plan is written: the write is a
    compare-and-set on the base series' revs, and a moved base is planned again (never written from the old plan)."""
    late_print()
    monkeypatch.setenv(ENV, "1")
    real_plan, moved = bars_fetch.plan_rederive, {"n": 0}

    def plan(*a, **k):
        out = real_plan(*a, **k)
        if not moved["n"]:
            moved["n"] = 1                                # another writer's 5m lands after this plan was read
            with bars_fetch.derive_deferred():
                sq.put_bars("AZO", "5", [{**five(D1)[20], "v": 4321, "h": round(five(D1)[20]["h"] + 0.3, 4)}])
        return out
    monkeypatch.setattr(bars_fetch, "plan_rederive", plan)
    sq.put_bars("AZO", "5", [{**five(D1)[19], "v": 5555}])
    assert_the_rule()
    assert bars_fetch.derive_tally()["conflicts"] == 1


def test_the_tally_names_the_hook_and_the_span_calls_apart(sq, monkeypatch):
    monkeypatch.setenv(ENV, "dry")
    sq.put_bars("AZO", "5", [{**five(D1)[19], "v": 5555}])
    bars_fetch.rederive_span("AZO", ts(4, 0), ts(20, 0))
    t = bars_fetch.derive_tally()
    assert t["by"]["hook"]["calls"] == 1 and t["by"]["span"]["calls"] == 1 and t["calls"] == 2
    # The plan is timed inside the call, so it is never the longer of the two (0.2: both are rounded). How close they are
    # is the machine's business: one pause between the two clocks read 14.6 vs 16.2 ms on a runner (2026-12-23) and
    # failed a required check of every release.
    assert 0 < t["plan_ms"] <= t["ms"] + 0.2, "dry: the time is the plan's"
