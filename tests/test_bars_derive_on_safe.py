"""ON MODE NEVER CROWDS THE STORE (2026-12-17; bars_fetch block above `DERIVE_WRITE_ROWS`). bars-api's first windows with
BARS_DERIVE_FROM_BASE=1 (~09:35-09:50Z) wrote 70-90k rows each and queued 1.6-2.4 M 15m buckets; a live push waited
5.3 s on the store write lock. The cause: `_saved_base_derivation` wrote the vendor's WHOLE 15m answer over the stored
15m on every full-history 30m / 60m fetch (one transaction, 2.4-3.3 s) and queued the whole history; the rule rewrote it
and the next fetch undid it again. Each rail below is that incident's: the rule's own writes never queue again, the fetch
writes only what the store lacks, the rule writes in short slices, gives way to a live push, and keeps its rates.
A real bars.db; prices synthetic."""
import threading
import time

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_sqlite as bs, rth_write_budget as rth
from tests.test_bars_derive_from_base import ENV, X, as_row, assert_the_rule, late_print, made_of_5m, raw_set, sq  # noqa: F401
from tests.test_bars_night_fill import D0, D1, env, five, stored, ts  # noqa: F401 -- fixture


@pytest.fixture
def queued(sq, monkeypatch):
    """The derive fixture with the hook queued, as in production (the fixture pins it inline); no rate caps unless a
    test sets them."""
    monkeypatch.delenv("BARS_DERIVE_HOOK_INLINE", raising=False)
    monkeypatch.setenv("BARS_DERIVE_PLAN_RATE", "0")
    monkeypatch.setenv("BARS_DERIVE_WRITE_RATE", "0")
    bars_fetch._derive_queue_reset()
    yield sq
    bars_fetch.derive_drain(10)
    bars_fetch._derive_queue_reset()


def enqueues(monkeypatch):
    """Every `_derive_enqueue` call's {TICKER: sorted buckets}."""
    calls = []
    real = bars_fetch._derive_enqueue

    def enq(by):
        by = {s: sorted(int(k) for k in ks) for s, ks in by.items()}
        calls.append(by)
        return real(by)
    monkeypatch.setattr(bars_fetch, "_derive_enqueue", enq)
    return calls


# ---- no feedback loop ------------------------------------------------------------------------------------------------

def test_the_rule_s_own_writes_never_queue_again(queued, monkeypatch):
    """The rule writes 15m (a hook timeframe) from the queue's thread, under `derive_deferred`: those writes queue
    nothing. One member write, one enqueue, whatever the rule writes after it."""
    late_print()
    monkeypatch.setenv(ENV, "1")
    calls = enqueues(monkeypatch)
    wrote = []
    real_put = bs.put_bars

    def put(sym, tf, rows, *a, **k):
        if threading.current_thread().name.startswith("bars-derive-"):
            wrote.append(tf)
        return real_put(sym, tf, rows, *a, **k)
    monkeypatch.setattr(bs, "put_bars", put)
    bs.put_bars("AZO", "5", [{**five(D1)[19], "v": 5555}])
    assert bars_fetch.derive_drain(10)
    assert_the_rule()
    assert "15" in wrote, "the rule wrote 15m from the queue's thread (not vacuous)"
    assert calls == [{"AZO": [X]}], calls


# ---- the full-history fetch writes only what the store lacks ---------------------------------------------------------

def test_the_full_history_fetch_writes_only_the_15m_the_store_lacks(queued, monkeypatch):
    """The vendor's answer (a late print on every bucket) is never written over a stored 15m; the one bucket the
    store lacks is written, and only it is queued."""
    gone = X + 900
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='AZO' AND tf='15' AND ts=?", (gone,))
    bs._conn().commit()
    was = stored(queued, "AZO", "15")
    native = [{**b, "h": round(b["h"] + 3, 4)} for b in made_of_5m()["15"]]
    monkeypatch.setattr(bars_fetch, "fetch_with_validation", lambda *a, **k: [dict(b) for b in native])
    monkeypatch.setattr(bars_fetch, "_stale_fetch", lambda rows: False)
    monkeypatch.setenv(ENV, "1")
    calls = enqueues(monkeypatch)
    on = bars_fetch._fetch_intraday("AZO", "30", 100)
    assert on, "answered from the stored base"
    now15 = stored(queued, "AZO", "15")
    assert {t: r for t, r in now15.items() if t in was} == was, "no stored 15m was overwritten by the vendor's"
    assert gone in now15, "the bucket the store lacked was written"
    assert calls == [{"AZO": [gone]}], calls
    assert bars_fetch.derive_drain(10)
    assert_the_rule(tfs=("15",))


# ---- short write holds -----------------------------------------------------------------------------------------------

def test_the_rule_writes_in_slices_with_one_history_bump_a_timeframe(sq, monkeypatch):
    monkeypatch.setattr(bars_fetch, "DERIVE_WRITE_ROWS", 2)
    for i in range(7):                                    # seven 15m with a late print each
        t = ts(10, 0) + 900 * i
        raw_set("AZO", "15", t, h=round(stored(sq, "AZO", "15")[t][1] + 3, 4))
    puts, bumps = [], []
    real_put, real_bump = bs.put_bars, bs.bump_history_once

    def put(sym, tf, rows, *a, **k):
        puts.append((tf, len(rows), k.get("history_acc")))
        return real_put(sym, tf, rows, *a, **k)

    def bump(acc, revs_out=None):
        bumps.append(acc.get("marker"))
        return real_bump(acc, revs_out=revs_out)
    monkeypatch.setattr(bs, "put_bars", put)
    monkeypatch.setattr(bs, "bump_history_once", bump)
    monkeypatch.setenv(ENV, "1")
    got = bars_fetch.rederive_span("AZO", ts(10, 0), ts(12, 0))
    assert got["written"]["15"] == 7
    fifteen = [p for p in puts if p[0] == "15"]
    assert len(fifteen) == 4 and all(n <= 2 for _tf, n, _a in fifteen), puts
    acc = fifteen[0][2]
    assert acc is not None and all(a is acc for _tf, _n, a in fifteen), "every slice folds into one history bump"
    assert ("AZO", "15") in bumps and bumps.count(("AZO", "15")) == 1, bumps
    assert_the_rule()


def test_the_compare_and_set_holds_across_the_slices_and_their_bump(sq, monkeypatch):
    """The history bump after the 15m slices moves the 15m rev (D0: held history, past the mutable window): the 30m /
    60m writes expect the bumped rev (no false conflict), and a base written by another writer between the last slice
    and the bump is caught (re-planned)."""
    monkeypatch.setattr(bars_fetch, "DERIVE_WRITE_ROWS", 2)
    real_bump, foreign, moved = bs.bump_history_once, {"on": False, "n": 0}, []

    def late(i):
        t = ts(10, 0, D0) + 900 * i
        raw_set("AZO", "15", t, h=round(stored(sq, "AZO", "15")[t][1] + 3, 4))
        for tf in ("30", "60"):
            b = bars_fetch._derived_bucket_start(tf, t)
            raw_set("AZO", tf, b, h=round(stored(sq, "AZO", tf)[b][1] + 3, 4))

    def bump(acc, revs_out=None):
        if foreign["on"] and acc.get("marker", ("", ""))[1] == "15" and not foreign["n"]:
            foreign["n"] = 1                                # another writer's 15m lands before the bump
            with bars_fetch.derive_deferred():
                bs.put_bars("AZO", "15", [{**made_of_5m()["15"][0], "v": made_of_5m()["15"][0]["v"] + 1}])
        out = real_bump(acc, revs_out=revs_out)
        moved.extend((k, v) for k, v in (revs_out or {}).items() if v[0] != v[1])
        return out
    monkeypatch.setattr(bs, "bump_history_once", bump)
    for i in range(3):
        late(i)
    monkeypatch.setenv(ENV, "1")
    got = bars_fetch.rederive_span("AZO", ts(10, 0, D0), ts(11, 0, D0))
    assert got["written"]["15"] == 3 and got["written"]["30"] >= 1 and got["written"]["60"] >= 1, got
    assert any(k == ("AZO", "15") for k, _v in moved), ("the bump moved the 15m rev (not vacuous)", moved)
    assert bars_fetch.derive_tally()["conflicts"] == 0, "the bumped rev is the one the next write expects"
    for i in range(3):
        late(i)
    foreign["on"] = True
    bars_fetch.rederive_span("AZO", ts(10, 0, D0), ts(11, 0, D0))
    assert foreign["n"] == 1 and bars_fetch.derive_tally()["conflicts"] == 1, bars_fetch.derive_tally()
    assert_the_rule(floor=True)


def test_a_write_of_one_slice_is_one_put_bars_as_before(sq, monkeypatch):
    late_print()
    puts, bumps = [], []
    real_put = bs.put_bars

    def put(sym, tf, rows, *a, **k):
        puts.append((tf, "history_acc" in k))
        return real_put(sym, tf, rows, *a, **k)
    monkeypatch.setattr(bs, "put_bars", put)
    monkeypatch.setattr(bs, "bump_history_once", lambda acc, revs_out=None: bumps.append(acc) or 0)
    monkeypatch.setenv(ENV, "1")
    bars_fetch.rederive_span("AZO", ts(10, 0), ts(12, 0))
    assert puts and all(not acc for _tf, acc in puts) and bumps == [], (puts, bumps)


# ---- a live push first -----------------------------------------------------------------------------------------------

class _Polls:
    """`rth_write_budget`'s clock here: a wait between two looks at the push moves it, nothing else does. All else is the
    real `time`."""

    def __init__(self):
        self.now = 1_000.0

    def monotonic(self):
        return self.now

    def sleep(self, s):
        self.now += s

    def __getattr__(self, name):
        return getattr(time, name)


def test_a_derive_write_gives_way_to_a_live_push_in_flight(queued, monkeypatch):
    """The order of events, never how long this machine took: the push is over only at the rule's 31st look, and the
    rule's first write comes after it. (It measured the wait: a derive thread that began 240 ms late on a slow runner
    had waited 161 ms, not the 300 the test wanted. #6634, 2026-12-28.)"""
    late_print()
    monkeypatch.setenv(ENV, "1")
    monkeypatch.setattr(rth, "time", _Polls())
    looks, wrote_at = [], []                             # what the rule's thread saw; how many looks before each write

    def on_the_rules_thread():
        return threading.current_thread().name.startswith("bars-derive-")

    def in_flight():
        if not on_the_rules_thread():
            return False
        looks.append(len(looks) < 30)
        return looks[-1]
    monkeypatch.setattr(bls, "push_in_flight", in_flight)
    real_put = bs.put_bars

    def put(sym, tf, rows, *a, **k):
        if on_the_rules_thread():
            wrote_at.append(len(looks))
        return real_put(sym, tf, rows, *a, **k)
    monkeypatch.setattr(bs, "put_bars", put)
    was = bars_fetch.derive_queue_state()["yielded_ms"]
    bs.put_bars("AZO", "5", [{**five(D1)[19], "v": 5555}])
    assert bars_fetch.derive_drain(60)
    assert wrote_at, "the rule wrote (not vacuous)"
    assert wrote_at[0] > 30 and looks[:31] == [True] * 30 + [False], "the rule wrote while a push was being applied"
    waited = bars_fetch.derive_queue_state()["yielded_ms"] - was
    assert waited == pytest.approx(29 * rth.PUSH_YIELD_POLL_S * 1000), "one poll after each look but the first, which only asks"
    assert_the_rule()


def test_push_in_flight_reads_the_pushes_being_applied():
    assert bls.push_in_flight() is False
    with bls._lock:
        bls._applying.add(("e", 1))
    try:
        assert bls.push_in_flight() is True
    finally:
        with bls._lock:
            bls._applying.discard(("e", 1))


# ---- bounded work a minute -------------------------------------------------------------------------------------------

def test_a_rate_waits_out_its_debt_and_0_is_no_cap(monkeypatch):
    clock, slept = [100.0], []
    r = bars_fetch._Rate("BARS_DERIVE_TEST_RATE", 600, clock=lambda: clock[0], sleep=slept.append)   # 10 / s
    assert r.take(100) == 0.0, "a burst of 10 s"
    assert r.take(50) == pytest.approx(5.0) and slept == [pytest.approx(5.0)]
    clock[0] += 5.0
    assert r.take(10) == pytest.approx(1.0)
    monkeypatch.setenv("BARS_DERIVE_TEST_RATE", "0")
    assert r.take(10 ** 9) == 0.0


def test_the_queue_plans_and_writes_within_its_rates(queued, monkeypatch):
    """The queue's thread takes plan tokens before each plan and write tokens before each write (never a writer's
    thread); the waits are counted in the line."""
    late_print()
    monkeypatch.setenv(ENV, "1")
    took = {"plan": [], "write": []}
    for name, key in (("_plan_rate", "plan"), ("_write_rate", "write")):
        monkeypatch.setattr(getattr(bars_fetch, name), "take",
                            lambda n, _k=key: took[_k].append((n, threading.current_thread().name)) or 0.25)
    bs.put_bars("AZO", "5", [{**five(D1)[19], "v": 5555}])
    assert bars_fetch.derive_drain(10)
    assert took["plan"] and took["write"], took
    assert all(t.startswith("bars-derive-") for _n, t in took["plan"] + took["write"]), took
    assert sum(n for n, _t in took["write"]) >= 3, "every derived row (15m, 30m, 60m) paid for"
    assert bars_fetch.derive_queue_state()["throttled_ms"] >= 250 * (len(took["plan"]) + len(took["write"])) - 1
    assert_the_rule()
