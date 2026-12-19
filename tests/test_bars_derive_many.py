"""THE BATCH WRITE'S HOOK (2026-12-15; BARS_DERIVE_FROM_BASE 0 | dry | 1; bars_fetch.rederive_above_many).
`bars_sqlite.put_bars_many` (the live tier's batch write: the stream's 5m, the boundary bucket, a backfill's boundary
row) never called the derived-bar rule `put_bars` calls after its commit, so a 15m / 30m / 60m above a 5m the batch
rewrote stayed what it was. Now it runs the same rule (`_plan_from`, the base guard of #5276 included) with the same
writes (`_rederive`: compare-and-set, the tally), and ONE read for the whole batch (`_derive_read_many`), never one a
ticker. A real bars.db; prices synthetic."""
import json
import math
import time
import warnings

import pytest

from api.services import bars_fetch, bars_sqlite as bs, spike_repair
from tests.test_bars_derive_base_guard import aaon_15m
from tests.test_bars_derive_from_base import ENV, TFS, X, assert_the_rule, bucket, made_of_5m, raw_set, short_bar
from tests.test_bars_derive_from_base import sq  # noqa: F401 -- fixture
from tests.test_bars_night_fill import D0, D1, env, five, seed, stored, ts  # noqa: F401 -- fixture

PAIRS = (("AAA", "CCC"), ("BBB", "DDD"))          # (written in one batch, written one put_bars a ticker)


def _damaged(sq, syms):
    for s in syms:
        seed(sq, s, five(D0) + five(D1))
        short_bar(s)                               # a stored 15m / 30m / 60m short of what its 5m holds


def _everything(sq, sym):
    return {tf: stored(sq, sym, tf) for tf in ("5",) + TFS}


def _writes():
    """Each ticker's 5m write: the 11:05 5m (one row), or the 11:05 and the 12:10 5m (two buckets)."""
    r19, r32 = five(D1)[19], five(D1)[32]
    return [{**r19, "v": 5555}], [{**r19, "v": 5556}, {**r32, "v": 4444}]


def test_a_batch_5m_write_derives_what_the_single_write_derives(sq, monkeypatch):
    _damaged(sq, [s for p in PAIRS for s in p])
    monkeypatch.setenv(ENV, "1")
    one, two = _writes()
    revs = {tf: sq.series_meta("AAA", tf)["rev"] for tf in TFS}
    sq.put_bars_many("5", {"AAA": one, "BBB": two})
    sq.put_bars("CCC", "5", one)
    sq.put_bars("DDD", "5", two)
    for batch, single in PAIRS:
        assert _everything(sq, batch) == _everything(sq, single), (batch, single)   # field by field, every tier
        assert_the_rule(batch)
    for tf in TFS:
        want = next(b for b in made_of_5m("AAA")[tf] if b["t"] == bucket(tf))
        assert stored(sq, "AAA", tf)[bucket(tf)][1] == want["h"], "its base's again (the write moved it: not vacuous)"
        assert sq.series_meta("AAA", tf)["rev"] > revs[tf], "a held copy is told"


def test_a_batch_15m_write_is_its_5m_again_as_the_single_write_makes_it(sq, monkeypatch):
    _damaged(sq, ["AAA", "CCC"])
    native = {"t": X, **dict(zip("ohlcv", stored(sq, "AAA", "15")[X]))}
    native["v"] += 7                                       # the vendor's next read of the damaged 15m
    monkeypatch.setenv(ENV, "1")
    sq.put_bars_many("15", {"AAA": [native]})
    sq.put_bars("CCC", "15", [native])
    assert _everything(sq, "AAA") == _everything(sq, "CCC")
    assert_the_rule("AAA")


def test_a_batch_dry_plans_and_logs_and_writes_nothing(sq, monkeypatch):
    _damaged(sq, ["AAA", "BBB"])
    monkeypatch.setenv(ENV, "dry")
    was = {s: _everything(sq, s) for s in ("AAA", "BBB")}
    bars_fetch._derive_tally.clear()
    one, _two = _writes()
    sq.put_bars_many("5", {"AAA": one, "BBB": one})
    assert {s: {tf: v for tf, v in _everything(sq, s).items() if tf != "5"} for s in was} == {
        s: {tf: v for tf, v in w.items() if tf != "5"} for s, w in was.items()}, "dry: no derived row moves"
    t = bars_fetch.derive_tally()
    assert t["mode"] == "dry" and t["planned"] == {"15": 2, "30": 2, "60": 2}, t
    assert t["written"] == {"15": 0, "30": 0, "60": 0} and t["by"]["hook"]["calls"] == 2, t
    assert {(x["sym"], x["tf"], x["t"]) for x in t["top"]} == {(s, tf, bucket(tf)) for s in was for tf in TFS}


def test_a_batch_off_is_as_before(sq, monkeypatch):
    _damaged(sq, ["AAA"])
    was = _everything(sq, "AAA")
    monkeypatch.delenv(ENV, raising=False)
    bars_fetch._derive_tally.clear()
    one, _two = _writes()
    sq.put_bars_many("5", {"AAA": one})
    assert {tf: v for tf, v in _everything(sq, "AAA").items() if tf != "5"} == {
        tf: v for tf, v in was.items() if tf != "5"}
    assert bars_fetch._derive_tally == {}, "off computes nothing"


def test_a_batch_never_imports_a_bad_print(sq, monkeypatch):
    """#5276's guard on the batch path: AAON 15m 2026-05-07 07:15 ET [110, 120, 110, 120, 3718] over a 5m carrying a
    stray print at 143 stays whole; the same write without the guard imports it (not vacuous)."""
    q = aaon_15m()
    dirty = {"t": q + 300, **dict(zip("ohlcv", stored(sq, "AAON", "5")[q + 300]))}
    assert dirty["h"] == 143.0
    monkeypatch.setenv(ENV, "1")
    bars_fetch._derive_tally.clear()
    sq.put_bars_many("5", {"AAON": [{**dirty, "v": dirty["v"] + 1}]})
    assert stored(sq, "AAON", "15")[q] == (110.0, 120.0, 110.0, 120.0, 3718), "the guard keeps the stored row"
    assert bars_fetch.derive_tally()["skipped"]["15"]["spike_base"] == 1
    monkeypatch.setattr(bars_fetch, "_derive_guard", lambda tf, b0, made, *a, **k: made)
    sq.put_bars_many("5", {"AAON": [{**dirty, "v": dirty["v"] + 2}]})
    assert stored(sq, "AAON", "15")[q][1] == 143.0, "without the guard the print is imported (the rail can fail)"


# ---- the cost: ONE statement a batch -------------------------------------------------------------------------------

def _selects_in_hook(sq, monkeypatch, write):
    """The SELECTs run inside the batch hook while `write()` runs, and the hook's own wall time (ms)."""
    c = bs._conn()
    box = {"in": False, "n": 0, "ms": 0.0}
    real = bars_fetch.rederive_above_many

    def hook(*a, **k):
        box["in"] = True
        t0 = time.perf_counter()
        try:
            return real(*a, **k)
        finally:
            box["ms"] += (time.perf_counter() - t0) * 1000.0
            box["in"] = False
    monkeypatch.setattr(bars_fetch, "rederive_above_many", hook)
    c.set_trace_callback(lambda q: box.__setitem__("n", box["n"] + 1)
                         if box["in"] and q.lstrip().upper().startswith("SELECT") else None)
    try:
        write()
    finally:
        c.set_trace_callback(None)
        monkeypatch.setattr(bars_fetch, "rederive_above_many", real)
    return box["n"], box["ms"]


@pytest.mark.parametrize("how", ["dry", "1"])
def test_a_batch_reads_in_one_statement_whatever_its_tickers(sq, monkeypatch, how):
    syms = ["AZO", "AAA", "BBB", "CCC", "DDD", "EEE"]
    _damaged(sq, syms[1:])
    one, two = _writes()
    batch = {s: (two if i % 2 else one) + [five(D0)[(7 * i) % 78]] for i, s in enumerate(syms)}
    monkeypatch.setenv(ENV, how)
    if how == "1":                                   # the batch's own tiers already derived: the read is all it costs
        sq.put_bars_many("5", batch)
        # its 5m one share off under the store since (no hook), so the batch below rewrites every row of it (a row
        # that is the stored row itself goes to no hook: tests/test_bars_derive_unchanged_rows.py) and the plan finds
        # each tier already what the batch's 5m make
        c = bs._conn()
        c.executemany("UPDATE ohlcv SET v = v - 1 WHERE ticker=? AND tf='5' AND ts=?",
                      [(s, b["t"]) for s, rows in batch.items() for b in rows])
        c.commit()
    bars_fetch._derive_tally.clear()
    n, _ms = _selects_in_hook(sq, monkeypatch, lambda: sq.put_bars_many("5", batch))
    assert n == 1, f"one statement for a batch of {len(syms)} tickers, not {n}"
    assert bars_fetch.derive_tally()["by"]["hook"]["calls"] == len(syms)


def test_a_forming_bucket_costs_no_statement(sq, monkeypatch):
    monkeypatch.setenv(ENV, "dry")
    c = bs._conn()
    box = {"n": 0}
    c.set_trace_callback(lambda q: box.__setitem__("n", box["n"] + 1))
    try:
        out = bars_fetch.rederive_above_many("5", {"AZO": [X + 300, X + 600], "AAA": [X]}, now=X + 899)
    finally:
        c.set_trace_callback(None)
    assert out == {} and box["n"] == 0, "the 11:00 15m is still forming: nothing to read"
    assert bars_fetch.rederive_above_many("5", {"AZO": [X + 300]}, now=X + 900)["AZO"]["counts"]["15"]["checked"] == 1


def test_the_batch_read_is_each_tickers_own_read(sq):
    """`_derive_read_many` answers for every ticker exactly what `_derive_read` answers for it alone: the values ride
    as `quote()` text inside the JSON (a REAL no 15-digit text round-trips), with and without the spike table."""
    _damaged(sq, ["AAA", "BBB"])
    raw_set("AAA", "5", ts(14, 5), h=78.90000000000001)
    c = bs._conn()
    keysets = {"AZO": [X], "AAA": [ts(14, 5), ts(9, 30, D0)], "BBB": [ts(4, 0, D0), X + 3600], "NONE": [X]}
    spans = {s: bars_fetch._plan_spans(ks)[3] for s, ks in keysets.items()}
    for _ in range(2):
        many = bars_fetch._derive_read_many(c, spans)
        assert many == {s: bars_fetch._derive_read(c, s, sp) for s, sp in spans.items()}
        assert many["AAA"]["rows"]["5"][ts(14, 5)][2] == 78.90000000000001
        spike_repair.record_keys("BBB", "15", [X + 3600], time.time())   # then with the spike repair's table
    assert X + 3600 in many["BBB"]["spiked"]
    for spike in (True, False):
        plan = [r[-1] for r in c.execute("EXPLAIN QUERY PLAN " + bars_fetch._DERIVE_MANY_SQL[spike],
                                         {"b": json.dumps([bars_fetch._derive_args("AZO", spans["AZO"])])})]
        reads = [p for p in plan if " ohlcv" in p or " o " in p or " k " in p or "series_meta" in p]
        assert reads and all(p.startswith("SEARCH") and "PRIMARY KEY" in p for p in reads), plan


def test_the_batch_hook_cost_on_a_universe_push(sq, monkeypatch):
    """A 15m boundary of the live tier: 2,000 tickers' just-closed 5m in one batch (each the last 5m of a whole 15m
    bucket the store holds). DERIVE_MANY_CHUNK tickers a statement; the hook's time is measured and printed."""
    syms = [f"U{i:04d}" for i in range(2000)]
    day = five(D1)
    rows = []
    f15 = bars_fetch._resample_derived("15", day)
    for s in syms:
        for tf, bars in (("5", day), ("15", f15), ("30", bars_fetch._resample_derived("30", f15)),
                         ("60", bars_fetch._resample_derived("60", f15))):
            rows += [(s, tf, b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in bars]
    c = bs._conn()
    c.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)", rows)
    c.commit()
    monkeypatch.setenv(ENV, "dry")
    bars_fetch._derive_tally.clear()
    last = day[20]                                       # 11:10, the last 5m of the 11:00 15m
    n, ms = _selects_in_hook(sq, monkeypatch, lambda: sq.put_bars_many(
        "5", {s: [{**last, "v": last["v"] + 1}] for s in syms}))
    t = bars_fetch.derive_tally()
    msg = (f"[derive-many-cost] {len(syms):,} tickers in one batch: {n} statements, hook {ms:.0f} ms "
           f"({ms / len(syms) * 1000:.0f} us a ticker), planned {t['planned']}")
    warnings.warn(msg)
    assert n == math.ceil(len(syms) / bars_fetch.DERIVE_MANY_CHUNK), msg
    assert t["by"]["hook"]["calls"] == len(syms) and t["planned"]["15"] == len(syms), msg
    assert ms < 20_000, msg
