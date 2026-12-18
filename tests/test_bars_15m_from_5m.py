"""A settled 15m that is not its own 5m (2026-12-13; api/services/bars_15m_from_5m.py, BARS_15M_FROM_5M 0 | dry | 1 |
undo). AZO 2026-12-10 19:00 ET: the stored 15m held a high of 3162.05 (the 16:00 close) over its 5m highs of 3154.99,
and /api/bars served the extended 60m from that 15m. A real bars.db; prices synthetic but AZO-shaped."""
import inspect
import json
from datetime import datetime

import pytest

from api.services import bars_15m_from_5m as m15, bars_fetch, bars_live_store as bls, bars_vendor_check as vc
from tests.test_bars_night_fill import AT, D0, D1, NIGHT, env, five, seed, stored, ts  # noqa: F401 -- fixture

EVE = ts(19, 0, D1)


def evening(day=D1):
    """19:00-19:55 ET 5m bars, highs never above 3154.99."""
    out = []
    for i in range(12):
        p = round(3150.0 + (i % 5) * 0.5, 4)
        out.append({"t": ts(19, 0, day) + i * 300, "o": p, "h": round(p + 2.99, 4) if i == 1 else round(p + 1.0, 4),
                    "l": round(p - 1.0, 4), "c": round(p + 0.25, 4), "v": 40 + i})
    return out


def spoil(s, tf, t, sym="AZO", **px):
    o, h, l, c, v = stored(s, sym, tf)[t]
    s._conn().execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=?",
                      (*{**dict(zip("ohlcv", (o, h, l, c, v))), **px}.values(), sym, tf, t))
    s._conn().commit()


@pytest.fixture
def sq(env, monkeypatch):
    s, _v = env
    for k, v in (("BARS_NIGHT_FILL", "0"), ("BARS_SPLIT_AUTO", "0"), ("BARS_15M_FROM_5M", "1")):
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(vc, "PAUSE_S", 0.0)
    monkeypatch.setattr(vc, "REST", 0.0)
    seed(s, "AZO", five(D0) + five(D1) + evening())
    return s


def the_print(s):
    """What production held: the 16:00 close in the 19:00 15m, and in the 30m / 60m derived from it."""
    for tf in ("15", "30", "60"):
        t = bars_fetch._derived_bucket_start(tf, EVE)
        spoil(s, tf, t, h=3162.05)


def run(now=AT):
    return m15.run(NIGHT, clock=lambda: now)


def clean():
    """Every tier as its own 5m make it."""
    f15 = bars_fetch._resample_derived("15", five(D0) + five(D1) + evening())
    return {"15": f15, "30": bars_fetch._resample_derived("30", f15), "60": bars_fetch._resample_derived("60", f15)}


def test_the_azo_bar_becomes_its_own_5m_and_the_30m_and_60m_over_it(sq):
    the_print(sq)
    want = clean()
    hist = {tf: sq.series_meta("AZO", tf)["history_rev"] for tf in ("15", "30", "60")}
    out = run()
    assert out["ended"] == "done" and out["rows_15"] == 1 and out["rows_derived"] == 2 and out["written"] == 3
    for tf in ("15", "30", "60"):
        t = bars_fetch._derived_bucket_start(tf, EVE)
        got = stored(sq, "AZO", tf)[t]
        b = next(x for x in want[tf] if x["t"] == t)
        assert got == (b["o"], b["h"], b["l"], b["c"], b["v"]), tf
        assert got[1] < 3162.05, tf
        assert sq.series_meta("AZO", tf)["history_rev"] > hist[tf], "a held copy is replaced"
    assert run()["bars"] == 0, "the night is done: nothing again"


def test_the_served_extended_hour_is_its_5m_after_it(sq):
    the_print(sq)
    rows = lambda: [{"t": t, "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]}           # noqa: E731
                    for t, r in sorted(stored(sq, "AZO", "15").items()) if t >= EVE]
    before = bars_fetch._session_resample_hourly(rows(), grid="eth")[0]
    assert before["h"] == 3162.05, "the AZO shape (not vacuous)"
    run()
    after = bars_fetch._session_resample_hourly(rows(), grid="eth")[0]
    assert after["h"] == max(b["h"] for b in evening()) and after["v"] == before["v"]


def test_dry_writes_nothing_and_logs_each_bar(sq, monkeypatch, caplog):
    monkeypatch.setenv("BARS_15M_FROM_5M", "dry")
    the_print(sq)
    was = {tf: stored(sq, "AZO", tf) for tf in ("15", "30", "60")}
    with caplog.at_level("WARNING", logger="api.services.bars_15m_from_5m"):
        out = run()
    assert out["bars"] == 3 and out["written"] == 0
    assert {tf: stored(sq, "AZO", tf) for tf in was} == was
    assert any("[15m-from-5m] (dry) AZO 15m 2026-12-10 19:00 ET" in r.getMessage() for r in caplog.records)


def test_off_by_default_and_once_a_night_in_quiet_hours(sq, monkeypatch, tmp_path):
    monkeypatch.delenv("BARS_15M_FROM_5M", raising=False)
    assert m15.mode() == "off" and m15.due(AT) is None
    monkeypatch.setenv("BARS_15M_FROM_5M", "1")
    assert m15.due(datetime(2026, 12, 11, 10, 0, tzinfo=AT.tzinfo)) is None, "never in the session"
    assert m15.due(AT) == NIGHT
    run()
    assert m15.due(AT) is None and json.loads((tmp_path / m15._FILE).read_text()) == [NIGHT, "on"]
    monkeypatch.setenv("BARS_15M_FROM_5M", "dry")
    assert m15.due(AT) == NIGHT, "another mode: once more"


def test_a_15m_with_a_5m_missing_is_left(sq):
    the_print(sq)
    sq._conn().execute("DELETE FROM ohlcv WHERE ticker='AZO' AND tf='5' AND ts=?", (EVE + 600,))
    sq._conn().commit()
    out = run()
    assert out["incomplete"] == 1 and out["bars"] == 0 and stored(sq, "AZO", "15")[EVE][1] == 3162.05


def test_another_basis_and_a_spike_repaired_bucket_are_left(sq):
    from api.services import spike_repair
    t2 = ts(19, 15, D1)
    o, h, l, c, v = stored(sq, "AZO", "15")[t2]
    spoil(sq, "15", t2, o=o * 1.25, h=h * 1.25, l=l * 1.25, c=c * 1.25)
    the_print(sq)
    spike_repair.record_keys("AZO", "15", [EVE], 1.0)
    out = run()
    assert out["basis"] == 1 and out["spike_repaired"] == 1 and out["rows_15"] == 0
    assert stored(sq, "AZO", "15")[EVE][1] == 3162.05


def test_undo_puts_back_once_what_it_wrote(sq, monkeypatch):
    the_print(sq)
    spoiled = {tf: stored(sq, "AZO", tf) for tf in ("15", "30", "60")}
    assert run()["written"] == 3
    monkeypatch.setenv("BARS_15M_FROM_5M", "undo")
    assert m15.run(NIGHT + 1, clock=lambda: AT)["written"] == 3
    assert {tf: stored(sq, "AZO", tf) for tf in spoiled} == spoiled
    assert m15.undo() == 0, "once"


def test_a_row_that_moved_since_it_was_read_is_never_overwritten(sq, monkeypatch):
    the_print(sq)
    real = m15.plan

    def plan_then_move(sym, lo, hi):
        got = real(sym, lo, hi)
        if got[0]:
            spoil(sq, "15", EVE, v=999_999)                     # another writer, between the read and the write
        return got
    monkeypatch.setattr(m15, "plan", plan_then_move)
    run()
    assert stored(sq, "AZO", "15")[EVE][4] == 999_999 and stored(sq, "AZO", "15")[EVE][1] == 3162.05


def test_the_settle_loop_runs_it_after_the_own_wicks_pass():
    src = inspect.getsource(bls._settle_loop)
    assert "bars_own_wicks" in src and "bars_15m_from_5m" in src
    assert src.index("bars_own_wicks") < src.index("bars_15m_from_5m")


# ---- a difference inside the 5m's own rounding is not a defect (2026-12-13, the first dry night) ---------------------
# The 5m are stored at PRICE_DP (4); a native 15m can carry a 5th decimal (ABAT 15m 12-09 12:00 ET: o 0.82675, its 5m
# 0.8268). Both rounded to 4 dp they differ, so the dry night planned 903 rewrites that mostly LOST precision. A price
# within half a PRICE_DP tick of the resample is the same price: it is never a reason to rewrite, and a rewrite keeps it.

HALF = 0.5 * 10 ** -bars_fetch.PRICE_DP


def test_a_fifth_decimal_inside_half_a_tick_is_not_rewritten(sq):
    t = bars_fetch._derived_bucket_start("15", EVE)
    o = stored(sq, "AZO", "15")[t][0]
    spoil(sq, "15", t, o=o - HALF)
    before = stored(sq, "AZO", "15")[t]
    out = run()
    assert out["rows_15"] == 0 and out["written"] == 0, out
    assert stored(sq, "AZO", "15")[t] == before


def test_a_real_defect_is_repaired_and_the_precise_price_beside_it_kept(sq):
    the_print(sq)
    t = bars_fetch._derived_bucket_start("15", EVE)
    o = stored(sq, "AZO", "15")[t][0]
    spoil(sq, "15", t, o=o - HALF)
    out = run()
    assert out["rows_15"] == 1, out
    got = stored(sq, "AZO", "15")[t]
    assert got[0] == o - HALF, "the stored, more precise open stays"
    assert got[1] < 3162.05, "the late print's high is repaired"


# ---- the base guard (2026-12-15): the same 5m -> 15m rule as BARS_DERIVE_FROM_BASE, so the same guard ----------------
# bars-api's first derive-backfill dry line imported stray prints of a stored 5m into thin pre-market 15m (AAON 15m
# 2026-05-07 07:15 ET: 120 -> 143). This pass applies the same rule to the last sessions, so it is guarded alike
# (`bars_fetch._derive_guard`): an isolated print of the base is never taken (`spike_base`), a thin bucket is never
# WIDENED by its base (`thin_widen`). Its narrowing (the AZO tests above) is its own and stays.

def _premarket(sym, h0, n, p, rng, v):
    return [{"t": ts(h0, 0, D1) + 300 * i, "o": p, "h": round(p + rng, 4), "l": round(p - rng, 4), "c": p, "v": v}
            for i in range(n)]


def _natives(s, sym, five_rows, clean):
    s.put_bars(sym, "5", five_rows)
    f15 = bars_fetch._resample_derived("15", clean)
    s.put_bars(sym, "15", f15)
    for tf in ("30", "60"):
        s.put_bars(sym, tf, bars_fetch._resample_derived(tf, f15))


def test_a_stray_print_of_the_base_is_never_taken_and_a_thin_bucket_never_widened(sq, monkeypatch):
    q = ts(7, 15, D1)
    clean = ([b for b in _premarket("AAON", 6, 12, 110.0, 0.3, 150) if b["t"] < q]
             + [{"t": q, "o": 110.0, "h": 112.0, "l": 110.0, "c": 111.0, "v": 1200},
                {"t": q + 300, "o": 111.0, "h": 118.0, "l": 111.0, "c": 117.0, "v": 1300},
                {"t": q + 600, "o": 117.0, "h": 120.0, "l": 116.0, "c": 120.0, "v": 1218}]
             + [{**b, "t": b["t"] + 5400} for b in _premarket("AAON", 6, 12, 120.0, 0.3, 200)])
    _natives(sq, "AAON", [{**b, "h": 143.0, "v": 107_056} if b["t"] == q + 300 else b for b in clean], clean)
    burst = _premarket("AAOI", 5, 36, 46.7, 0.1, 100)
    _natives(sq, "AAOI", [{**b, "h": {ts(6, 25, D1): 53.12, ts(6, 30, D1): 53.0}.get(b["t"], b["h"])} for b in burst],
             burst)
    was = {(s, tf): stored(sq, s, tf) for s in ("AAON", "AAOI") for tf in ("15", "30", "60")}
    out = run()
    assert (out["spike_base"], out["thin_widen"], out["written"]) == (1, 2, 0), out
    assert {(s, tf): stored(sq, s, tf) for s in ("AAON", "AAOI") for tf in ("15", "30", "60")} == was
    assert stored(sq, "AAON", "15")[q] == (110.0, 120.0, 110.0, 120.0, 3718)
    monkeypatch.setattr(bars_fetch, "_derive_eth", lambda b0: False)       # the pass as it was: it imports both
    monkeypatch.setenv("BARS_DERIVE_RTH_THIN_VOL", "0")                   # (and no regular-hours thin guard either)
    assert m15.run(NIGHT + 1, clock=lambda: AT)["written"] >= 4
    assert stored(sq, "AAON", "15")[q][1] == 143.0 and stored(sq, "AAOI", "60")[ts(6, 0, D1)][1] == 53.12
