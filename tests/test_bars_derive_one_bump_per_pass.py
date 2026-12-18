"""ONE HISTORY STEP PER SERIES PER QUEUE PASS (2026-12-18; bars_fetch block above `_derive_flush`). bars-api's queue
planned a deep backlog DERIVE_HOOK_CHUNK 15m buckets at a time and bumped `history_rev` once per plan: WMT/30 took 21
deep bumps in 18 minutes, PRCH/30 37, TAK/60 24. The server describes only its newest history step, so a member's copy
that missed one of them dropped years of history to re-read it. Now a pass folds every write's step and bumps each
series once at its end, with the oldest key and the folded kind; a kill before that bump leaves a marker the leader
applies at boot. A real bars.db; prices synthetic."""
import pytest

from api.services import bars_fetch, bars_sqlite as bs, rth_write_budget as rth
from tests.test_bars_derive_from_base import ENV, TFS, assert_the_rule, bucket, late_print, sq  # noqa: F401 -- fixture
from tests.test_bars_night_fill import D0, D1, env, five, seed, stored, ts  # noqa: F401 -- fixture

D8 = (2026, 12, 8)                                   # a third session, so the backlog spans three whole ET days


@pytest.fixture
def backlog(sq, monkeypatch):
    """Three sessions of AZO, every tier made of its 5m, the hook queued as in production, one plan a day."""
    monkeypatch.delenv("BARS_DERIVE_HOOK_INLINE", raising=False)
    monkeypatch.setenv("BARS_DERIVE_PLAN_RATE", "0")
    monkeypatch.setenv("BARS_DERIVE_WRITE_RATE", "0")
    seed(sq, "AZO", five(D8) + five(D0) + five(D1))
    monkeypatch.setattr(bars_fetch, "DERIVE_HOOK_CHUNK", 30)        # 26 regular-session 15m a day: a plan a day
    bars_fetch._derive_queue_reset()
    bars_fetch._derive_tally.clear()
    yield sq
    bars_fetch.derive_drain(10)
    bars_fetch._derive_queue_reset()


def history_steps(monkeypatch):
    """[(tf, changed_from, kind)] of every history step AZO's series take."""
    steps = []
    real = bs.bump_series_revs

    def bump(c, keys, *a, history=(), changed_from=bs._UNSET, change_kind=None, **k):
        for t, tf in keys:
            if str(t).upper() == "AZO" and (history is True or (t, tf) in set(history or ())):
                steps.append((str(tf), bs._keyed(changed_from, "AZO", str(tf)), (change_kind or {}).get(("AZO", str(tf)))))
        return real(c, keys, *a, history=history, changed_from=changed_from, change_kind=change_kind, **k)
    monkeypatch.setattr(bs, "bump_series_revs", bump)
    return steps


def every_15m():
    return sorted(stored(bs, "AZO", "15"))


def run_pass(keys):
    bars_fetch._derive_enqueue({"AZO": keys})
    assert bars_fetch.derive_drain(20)


def test_a_backlog_over_three_plans_is_one_history_step_a_series(backlog, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    first, second = ts(11, 0, D8), ts(11, 0, D0)
    late_print(t=first)
    late_print(t=second)                             # two damaged days: two plans rewrite held history
    monkeypatch.setattr(bs, "DEEP_HISTORY_LOG_S", 5 * 86400)          # the fixture's sessions are days old, not 30
    steps = history_steps(monkeypatch)
    plans = []
    real = bars_fetch._plan_from
    monkeypatch.setattr(bars_fetch, "_plan_from", lambda *a, **k: plans.append(1) or real(*a, **k))
    run_pass(every_15m())
    assert len(plans) == 3, "one plan a day (not vacuous)"
    assert_the_rule()
    for tf in TFS:
        mine = [s for s in steps if s[0] == tf]
        assert mine == [(tf, bucket(tf, first), "rewrite")], (tf, mine)
        m = bs.series_meta("AZO", tf)
        assert m["history_changed_from"] == bucket(tf, first), "the oldest key over the pass"
    h = bars_fetch.derive_tally()["history"]
    assert h["passes"] == 1 and h["series"] == 3, h
    assert h["deep"] == 3 and h["deep_max"] == 3, h


def test_holes_filled_over_several_plans_are_one_additive_step(backlog, monkeypatch):
    """The production shape (the lines' `None -> ...` rows): 30m / 60m holes inside the stored span, filled by the
    rule plan after plan, are ONE step of kind "additive" (a holder merges, nothing it holds is dropped)."""
    monkeypatch.setenv(ENV, "1")
    gone = {tf: [bucket(tf, ts(11, 0, d)) for d in (D8, D0)] for tf in ("30", "60")}
    for tf, ks in gone.items():
        bs._conn().executemany("DELETE FROM ohlcv WHERE ticker='AZO' AND tf=? AND ts=?", [(tf, k) for k in ks])
    bs._conn().commit()
    steps = history_steps(monkeypatch)
    run_pass(every_15m())
    assert_the_rule()
    for tf, ks in gone.items():
        assert [s for s in steps if s[0] == tf] == [(tf, min(ks), "additive")], (tf, steps)
        assert bs.series_meta("AZO", tf)["history_change_kind"] == "additive"
    assert not [s for s in steps if s[0] == "15"], "the 15m did not change"


def test_the_pass_owes_its_bump_from_its_first_write_and_a_kill_keeps_it(backlog, monkeypatch):
    """Each series is marked as owing the bump before its first write of the pass (the oldest key), the marker goes
    with the bump; a bump that fails keeps the marker, and the leader's boot applies it as the bump."""
    monkeypatch.setenv(ENV, "1")
    first = ts(11, 0, D8)
    late_print(t=first)
    late_print(t=ts(11, 0, D0))
    seen = []
    real_put = bs.put_bars

    def put(sym, tf, rows, *a, **k):
        seen.append({(t, f): frm for t, f, frm in rth.pending_bumps()})
        return real_put(sym, tf, rows, *a, **k)
    monkeypatch.setattr(bs, "put_bars", put)
    real_bump = bs.bump_history_once
    monkeypatch.setattr(bs, "bump_history_once", lambda acc, revs_out=None: (_ for _ in ()).throw(OSError("killed")))
    run_pass(every_15m())
    assert seen and all(("AZO", "15") in s for s in seen), "owed before the first write"
    left = {(t, f): frm for t, f, frm in rth.pending_bumps()}
    assert {f: left.get(("AZO", f)) for f in TFS} == {tf: bucket(tf, first) for tf in TFS}, left
    monkeypatch.setattr(bs, "bump_history_once", real_bump)            # the next boot: the real bump
    monkeypatch.setattr(bs, "put_bars", real_put)
    before = {tf: bs.series_meta("AZO", tf)["history_rev"] for tf in TFS}
    assert rth.apply_pending_bumps() == 3
    assert rth.pending_bumps() == []
    for tf in TFS:
        m = bs.series_meta("AZO", tf)
        assert m["history_rev"] > before[tf] and m["history_changed_from"] == bucket(tf, first)


def test_a_pass_that_fails_half_way_still_tells_what_it_wrote(backlog, monkeypatch):
    """The second plan raises: the first plan's writes are bumped at the pass's end, and no marker is left."""
    monkeypatch.setenv(ENV, "1")
    first = ts(11, 0, D8)
    late_print(t=first)
    steps = history_steps(monkeypatch)
    calls = []
    real = bars_fetch._plan_from

    def plan(*a, **k):
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError("the second plan")
        return real(*a, **k)
    monkeypatch.setattr(bars_fetch, "_plan_from", plan)
    monkeypatch.setattr(bars_fetch, "_rederive", _raising_rederive(bars_fetch._rederive))
    run_pass(every_15m())
    assert stored(bs, "AZO", "15")[first][1] < 80, "the first plan's write stands"
    assert [s for s in steps if s[0] == "15"] == [("15", first, "rewrite")]
    assert rth.pending_bumps() == []


def _raising_rederive(real):
    """`_rederive` swallows a plan's failure (the write stands); here it propagates, so the pass itself ends early."""
    def rederive(*a, **k):
        out = real(*a, **k)
        if out is None:
            raise RuntimeError("the pass ends here")
        return out
    return rederive


def test_off_the_queue_each_call_still_bumps_its_own_step(sq, monkeypatch):
    """The inline hook, `rederive_span`, the backfill: one step a call, exactly as before."""
    monkeypatch.setenv(ENV, "1")
    late_print(t=ts(11, 0, D0))                                         # held history (a session back)
    steps = history_steps(monkeypatch)
    bs.put_bars("AZO", "5", [{**five(D0)[19], "v": 5555}])              # the fixture's hook runs inline
    assert_the_rule()
    assert sorted(s[0] for s in steps if s[0] in TFS) == sorted(TFS), "one step each, from the call itself"
    assert rth.pending_bumps() == []
