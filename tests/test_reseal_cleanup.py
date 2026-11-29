"""The reseal cleanup (api/services/reseal_cleanup.py; incident 2026-11-29).

The bad pass read each 5m series from its unaligned seal; the vendor anchored the 5-minute buckets at that minute, and
the write door snapped each bar into its bucket INSERT OR IGNORE, filling only the EMPTY buckets with misanchored bars.
The cleanup reproduces that read, and a stored row is an artifact ONLY when it equals the snapped bar exactly; an
artifact is replaced by the aligned bar, or deleted where the aligned read has none. Genuine rows are never touched;
the derived 15m equals a fresh derivation; seals go back. A stubbed vendor that anchors at `from` like Massive.
"""
from __future__ import annotations

import pytest

from api.services import bars_fetch
from api.services import bars_live_store as bls
from api.services import reseal_backfill as rb
from api.services import reseal_cleanup as rc
from tests.test_bars_live_settle import _ts, env  # noqa: F401

D1, D2 = (2026, 11, 10), (2026, 11, 11)
SEAL = float(_ts(10, 1, day=D1)) + 39                     # 10:01:39 ET: off the 5m grid, like every real seal


def _minutes(day, thin=False):
    """The vendor's MINUTE trades for a day: a liquid name trades every minute; a thin one only in some minutes."""
    out = {}
    t, end, i = _ts(4, 0, day=day), _ts(20, 0, day=day), 0
    while t < end:
        quiet = day == D2 and _ts(12, 0, day=day) <= t < _ts(13, 0, day=day)      # an hour nothing traded
        if (not thin or i % 13 in (0, 1, 7)) and not quiet:
            p = 10.0 + (i % 17) * 0.01
            out[t] = {"o": p, "h": p + 0.05, "l": p - 0.05, "c": p + 0.01, "v": 100 + i}
        t += 60
        i += 1
    return out


def _agg(mins, start, end, step=300):
    """Aggregate minute trades into `step` buckets anchored at `start` (the vendor's rule)."""
    out = []
    t = start
    while t < end:
        ms = [mins[m] for m in range(t, t + step, 60) if m in mins]
        if ms:
            out.append({"t": t, "o": ms[0]["o"], "h": max(m["h"] for m in ms), "l": min(m["l"] for m in ms),
                        "c": ms[-1]["c"], "v": sum(m["v"] for m in ms)})
        t += step
    return out


@pytest.fixture
def world(env, monkeypatch):
    """A store as the bad pass left it: the aligned 5m (with holes on the thin name), the misanchored artifacts
    snapped into the holes, the 15m derived, the seal advanced, the backfill state recorded."""
    sq, vendor = env
    rc._reset_for_tests()
    monkeypatch.setattr(rb, "_take", lambda: None)
    mins = {}
    for day in (D1, D2):
        mins.update(_minutes(day, thin=True))
    lo, hi = int(SEAL) - int(SEAL) % 300, int(rc.BAD_RUN_END)
    monkeypatch.setattr(rc, "BAD_RUN_END", _ts(20, 0, day=D2))
    monkeypatch.setattr(rc, "BAD_RUN_FROM", _ts(4, 0, day=D1))
    hi = int(rc.BAD_RUN_END)
    aligned = _agg(mins, _ts(4, 0, day=D1), hi)
    sq.put_bars("THIN", "5", [b for b in aligned])          # the genuine rows (holes where nothing traded)
    genuine = {b["t"]: b for b in aligned}
    # the bad read: anchored at the seal's minute, snapped into EMPTY buckets only (INSERT OR IGNORE)
    anchor = int(SEAL) // 60 * 60
    bad = [b for b in _agg(mins, anchor, hi) if b["t"] % 300]
    snapped = {b["t"] - b["t"] % 300 for b in bad}
    # a genuine stream row the vendor lacks, in a bucket no bad bar reaches: never an artifact
    t_so = next(t for t in range(_ts(12, 0, day=D2), _ts(16, 0, day=D2), 300) if t not in genuine and t not in snapped)
    stream_only = {"t": t_so, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}
    sq.put_bars("THIN", "5", [stream_only])
    sq.put_bars("THIN", "5", bad)                            # the write door snaps them add-only
    sq.put_bars("THIN", "15", bars_fetch._resample_derived("15", [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3],
                                                                      "c": r[4], "v": r[5]}
                                                                     for r in sq.get_bars("THIN", "5", 10 ** 6)]))
    for tf in ("5", "15"):
        sq.record_sealed("THIN", tf, float(hi), SEAL - 3600, SEAL + 60)   # the bad pass "sealed" over them
    sq.flush_meta()
    with bls._lock:
        bls._covered5.add("THIN")
    rb._record("THIN", "5", "stream-only", SEAL, None, "the bad pass")

    def raw(sym, frm_ms, to_ms):
        f = int(frm_ms) // 1000 // 60 * 60
        return [b for b in _agg(mins, f, int(to_ms) // 1000 + 1)]
    monkeypatch.setattr(rc, "_raw_range", raw)
    yield sq, mins, genuine, stream_only, lo, hi
    rc._reset_for_tests()


def _rows(sq, tf="5"):
    return {int(r[0]): tuple(r[1:6]) for r in sq.get_bars("THIN", tf, 10 ** 6)}


def test_the_world_has_artifacts(world):
    sq, mins, genuine, _so, lo, hi = world
    extra = set(_rows(sq)) - set(genuine)
    assert len(extra) > 5                                    # the holes the bad pass filled


def test_plan_is_read_only_and_finds_exactly_the_artifacts(world):
    sq, mins, genuine, stream_only, lo, hi = world
    before = _rows(sq)
    p = rc.plan()
    assert _rows(sq) == before
    a = rc.analyze("THIN", SEAL)
    want = {t for t in set(before) - set(genuine) if t != stream_only["t"]}
    assert set(a["artifacts"]) == want                       # every filled hole, and nothing else
    assert p["totals"]["delete"] + p["totals"]["replace"] == len(want) and p["provider_calls"] == 5
    assert p["sample"] and p["sample"][0]["sym"] == "THIN"


def test_run_restores_the_genuine_rows_exactly_and_never_touches_a_stream_row(world):
    sq, mins, genuine, stream_only, lo, hi = world
    out = rc.run()
    assert out["cleaned"] == 1
    got = _rows(sq)
    want = {t: (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"])) for t, b in genuine.items()}
    want[stream_only["t"]] = (1.0, 1.0, 1.0, 1.0, 1)
    assert got == want


def test_the_derived_15m_equals_a_fresh_derivation_of_the_cleaned_5m(world):
    sq, *_ = world
    rc.run()
    five = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in sq.get_bars("THIN", "5", 10 ** 6)]
    fresh = {int(b["t"]): (b["o"], b["h"], b["l"], b["c"], b["v"]) for b in bars_fetch._resample_derived("15", five)}
    got = _rows(sq, "15")
    assert {t: v for t, v in got.items() if t in fresh} == {t: tuple(map(type(0.0), v[:4])) + (int(v[4]),)
                                                          for t, v in fresh.items()}


def test_seals_go_back(world):
    sq, *_ = world
    rc.run()
    m5, m15 = sq.series_meta("THIN", "5")["sealed_through"], sq.series_meta("THIN", "15")["sealed_through"]
    assert m5 is None or m5 <= SEAL                          # a delete unseals; else back to the pre-run seal
    assert m15 is None or m15 <= SEAL


def test_a_second_run_finds_nothing(world):
    sq, *_ = world
    rc.run()
    before = _rows(sq)
    assert rc.run()["total"] == 0 and _rows(sq) == before


def test_a_row_that_differs_from_the_snapped_bar_is_never_an_artifact(world):
    """A stored row in an artifact bucket that is NOT exactly the snapped bar (one share off) is left alone."""
    sq, mins, genuine, stream_only, lo, hi = world
    a = rc.analyze("THIN", SEAL)
    k = sorted(a["artifacts"])[0]
    r = _rows(sq)[k]
    c = sq._conn()
    c.execute("UPDATE ohlcv SET v=? WHERE ticker='THIN' AND tf='5' AND ts=?", (r[4] + 1, k))
    c.commit()
    assert k not in rc.analyze("THIN", SEAL)["artifacts"]
    rc.run()
    assert _rows(sq)[k][4] == r[4] + 1


def test_never_in_a_follower_nor_during_the_settle(world, monkeypatch):
    from api.services import bars_api_roles
    monkeypatch.setitem(bls._settle, "running", True)
    assert rc.run().get("refused")
    monkeypatch.setitem(bls._settle, "running", False)
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    with pytest.raises(bars_api_roles.LeaderOnly):
        rc.run()



def test_a_series_read_twice_from_two_seals_is_cleaned_of_both(world):
    # The canary read a partial series from its old seal, the full run re-read it from the new one (another anchor),
    # and reseal_backfill_state kept only the last seal: both anchors' artifacts are found (every offset is read).
    sq, mins, genuine, stream_only, lo, hi = world
    anchor2 = (int(SEAL) // 60 * 60) + 120                     # a second bad read, two minutes later
    bad2 = [b for b in _agg(mins, anchor2, hi) if b["t"] % 300]
    sq.put_bars("THIN", "5", bad2)                             # snapped into whatever holes are still empty
    rc.run()
    want = {t: (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"])) for t, b in genuine.items()}
    want[stream_only["t"]] = (1.0, 1.0, 1.0, 1.0, 1)
    assert _rows(sq) == want
