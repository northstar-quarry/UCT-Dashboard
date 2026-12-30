"""`bars_sqlite.get_bars`: the store's reader notices a convoy and leaves it.

Measured on production 2026-11-13 (the web pod's own thread report, 60 samples in 25 s): on
average twelve threads were inside the row reader at once and four more queued to write. Each
gives the GIL up and takes it back once per row, so a member's `/api/bars` for a symbol not in
memory read its 5,000 rows in 1 to 7 s in those stretches. On a desk, beside eight busy
threads: 1,390 to 1,606 ms row by row, 65 ms in chunks.

Reading everything in one step was the cure for one lane and is the wrong default for all of
them: alone the row reader is fastest (4.8 ms against 18.8 ms), and eight background jobs
parsing one long string each made a bystander's small request wait 30 to 46 ms.

So the reader reads rows and watches them; a batch that comes slowly is a convoy, and the read
starts over in chunks. What this file holds it to:
  * the SAME rows whichever way they were read, at every size, bit for bit;
  * rows first (the fast way alone), chunks only once a batch has run over its budget;
  * the chunked read hands python one row per `_PACK_CHUNK_ROWS` bars, not one per bar and
    not one for the whole series;
  * the knobs, the stand-ins and the swapped-in reader keep working as they did;
  * in a process on one CPU (a bars-api follower) ONE slow batch is a pause, not a convoy: the few rows behind it are asked
    first. In every other process, and with BARS_READ_ONE_PAUSE=0, the rule is the one above, read for read.
"""
import math
import random
import sqlite3
import struct

import pytest

from api.services import bars_sqlite as b


@pytest.fixture()
def store(tmp_path, monkeypatch):
    """A real bars store on disk, with the store's own DDL, behind the module's connection."""
    path = str(tmp_path / "bars.db")
    monkeypatch.setattr(b, "_DB_PATH", path)
    monkeypatch.setattr(b, "_local", b.threading.local())
    monkeypatch.delenv("BARS_PACKED_READS", raising=False)
    monkeypatch.delenv("RS_PACKED_READS", raising=False)
    conn = sqlite3.connect(path)
    conn.execute(b.ohlcv_ddl())
    conn.commit()

    def put(ticker, tf, n, start=20000101):
        rows = [(ticker, tf, start + i, 1.0 + i / 3, 2.0 + i / 7, 0.5 + i * 0.1, (1.5 + i) * 0.1 * 3 / 7, i * 11) for i in range(n)]
        conn.executemany("INSERT OR REPLACE INTO ohlcv(ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)", rows)
        conn.commit()
    yield put
    conn.close()
    held = getattr(b._local, "conn", None)
    if held is not None:
        held.close()


def bits(rows):
    return [(r[0], *(None if x is None else struct.pack("<d", x) for x in r[1:5]), r[5]) for r in rows]


class Clock:
    """A clock a test moves by hand: `tick(seconds)` is how long the next timed batch 'took'."""

    def __init__(self, per_batch):
        self.now, self.per_batch, self.reads = 0.0, list(per_batch), 0

    def __call__(self):
        # called twice per batch (before, after): the second call lands after the batch's duration
        self.reads += 1
        if self.reads % 2 == 0:
            self.now += self.per_batch.pop(0) if self.per_batch else 0.0
        return self.now


# ── the same rows, whichever way ─────────────────────────────────────────────

@pytest.mark.parametrize("n", [0, 1, 2, 127, 128, 129, 511, 512, 513, 1300, 5000])
def test_the_reader_answers_exactly_what_the_row_reader_answers(store, n):
    store("NVDA", "D", n)
    want = b._get_bars_rows("NVDA", "D", 6000)
    assert len(want) == n
    assert bits(b.get_bars("NVDA", "D", 6000)) == bits(want)
    packed = b.get_bars_packed("NVDA", "D", 6000)
    assert packed is not None and bits(packed) == bits(want)
    # and a window smaller than the series: the newest max_bars, oldest first
    if n > 3:
        assert bits(b.get_bars("nvda", "D", n - 3)) == bits(want[3:])
        assert bits(b.get_bars_packed("nvda", "D", n - 3)) == bits(want[3:])


def test_rows_read_slowly_are_abandoned_for_the_chunked_read_and_the_answer_is_the_same(store, monkeypatch):
    store("NVDA", "D", 2000)
    want = b._get_bars_rows("NVDA", "D", 5000)
    real = b._rows_while_fast
    seen = {"watched": 0, "packed": 0}

    def slow(cur):
        seen["watched"] += 1
        return real(cur, clock=Clock([b._WATCH_BUDGET_S * 4]))      # the first timed batch runs four budgets long
    monkeypatch.setattr(b, "_rows_while_fast", slow)
    packed = b.get_bars_packed
    monkeypatch.setattr(b, "get_bars_packed", lambda *a: seen.__setitem__("packed", seen["packed"] + 1) or packed(*a))
    got = b.get_bars("NVDA", "D", 5000)
    assert seen == {"watched": 1, "packed": 1}
    assert bits(got) == bits(want) and len(got) == 2000, "no row twice, none missing: the read started over"


def test_rows_that_come_at_once_are_never_read_a_second_way(store, monkeypatch):
    store("NVDA", "D", 2000)
    monkeypatch.setattr(b, "get_bars_packed", lambda *a: pytest.fail("nobody was contending: the rows were enough"))
    assert len(b.get_bars("NVDA", "D", 5000)) == 2000


# ── the watch itself ─────────────────────────────────────────────────────────

class Cur:
    def __init__(self, n):
        self.rows, self.calls = [(i,) for i in range(n)], []

    def fetchmany(self, k):
        self.calls.append(k)
        out, self.rows = self.rows[:k], self.rows[k:]
        return out


def test_the_first_row_is_not_timed_and_every_fast_batch_is_kept():
    n = 1 + sum(b._WATCH_FIRST) + 3 * b._WATCH_ROWS + 5
    cur = Cur(n)
    out = b._rows_while_fast(cur, clock=Clock([0.0] * 8))
    assert out == [(i,) for i in range(n)]
    # the first row alone, the small watched batches in turn, then full ones (the last finds nothing)
    assert cur.calls == [1, *b._WATCH_FIRST, *([b._WATCH_ROWS] * 5)]


def test_a_convoy_is_noticed_within_the_first_eight_rows():
    """Measured on production 2026-11-14: one 600-row read took 739 ms, all of it the first
    watched batch of 128 rows arriving at 5 ms each. Eight rows at that pace is 44 ms."""
    assert b._WATCH_FIRST[0] <= 8 and list(b._WATCH_FIRST) == sorted(b._WATCH_FIRST) and b._WATCH_FIRST[-1] < b._WATCH_ROWS
    cur = Cur(5000)
    assert b._rows_while_fast(cur, clock=Clock([b._WATCH_BUDGET_S * 2])) is None
    assert cur.calls == [1, b._WATCH_FIRST[0]], "given up after the first small batch: nothing more was waited for"
    assert sum(cur.calls) <= 9


def test_a_convoy_that_starts_later_is_noticed_in_the_batch_it_starts_in():
    for slow_at in range(0, 5):
        clock = Clock([0.0] * slow_at + [b._WATCH_BUDGET_S * 3])
        cur = Cur(5000)
        assert b._rows_while_fast(cur, clock=clock) is None
        sizes = [*b._WATCH_FIRST, *([b._WATCH_ROWS] * 5)]
        assert cur.calls == [1, *sizes[:slow_at + 1]], slow_at


def test_a_full_batch_over_its_budget_ends_the_read_at_once():
    cur = Cur(10 * b._WATCH_ROWS)
    out = b._rows_while_fast(cur, clock=Clock([0.0, b._WATCH_BUDGET_S * 1.01]))
    assert out is None
    assert len(cur.calls) == 3, "the first row, one fast batch, the slow batch: nothing after it"
    assert cur.calls == [1, *b._WATCH_FIRST[:2]]


def test_a_batch_exactly_at_its_budget_is_not_a_convoy():
    cur = Cur(1 + sum(b._WATCH_FIRST) + 2 * b._WATCH_ROWS)
    assert b._rows_while_fast(cur, clock=Clock([b._WATCH_BUDGET_S] * 6)) is not None


def test_a_short_last_batch_is_not_judged_there_is_nothing_left_to_save():
    n = 1 + sum(b._WATCH_FIRST) + b._WATCH_ROWS + 7
    cur = Cur(n)
    out = b._rows_while_fast(cur, clock=Clock([0.0] * (len(b._WATCH_FIRST) + 1) + [99.0]))
    assert out is not None and len(out) == n
    # and a short SMALL batch is not judged either: a series of five rows read slowly is whole
    assert b._rows_while_fast(Cur(1 + 4), clock=Clock([99.0])) == [(i,) for i in range(5)]


def test_no_rows_is_an_empty_answer():
    assert b._rows_while_fast(Cur(0), clock=Clock([])) == []


def test_the_budget_is_far_from_both_the_normal_and_the_convoy_time():
    # 128 rows: about 0.15 ms alone, about 40 ms in a convoy (0.3 ms a row, measured). The budget sits between.
    assert 0.0005 <= b._WATCH_BUDGET_S <= 0.01
    assert 32 <= b._WATCH_ROWS <= 512


# ── on one CPU, one pause is not a convoy (2026-12-30) ───────────────────────

SLOW, ASK = b._WATCH_BUDGET_S * 2, b._WATCH_ASK_ROWS


@pytest.fixture()
def one_cpu(monkeypatch):
    """What `bars_cpu_pin.settle_role` leaves in a bars-api follower: every thread of the process on one CPU."""
    monkeypatch.delenv("BARS_READ_ONE_PAUSE", raising=False)
    monkeypatch.setitem(b._cpu_pin.STATE, "mode", "process")


def test_one_pause_is_not_a_convoy_wherever_it_falls(one_cpu):
    """Production 2026-12-30: the same 15m rows in 22 to 27 ms, or in 82 to 173 ms, two reads in three the slow way."""
    n = 1 + sum(b._WATCH_FIRST) + 6 * b._WATCH_ROWS + 5
    for slow_at in range(0, 8):
        cur = Cur(n)
        out = b._rows_while_fast(cur, clock=Clock([0.0] * slow_at + [0.050]))        # 50 ms once, then at once again
        assert out == [(i,) for i in range(n)], (slow_at, "every row once, in order")
        assert cur.calls.count(ASK) == 1, "asked about once"


def test_pauses_with_quick_rows_between_them_never_end_the_read(one_cpu):
    # (four readers taking turns on one CPU: every other batch meets somebody else's turn)
    n = 1 + sum(b._WATCH_FIRST) + 9 * b._WATCH_ROWS
    assert b._rows_while_fast(Cur(n), clock=Clock([SLOW, 0.0, 0.0] * 6)) == [(i,) for i in range(n)]


def test_a_convoy_is_still_noticed_right_behind_the_batch_it_starts_in(one_cpu):
    for slow_at in range(0, 5):
        cur = Cur(5000)
        assert b._rows_while_fast(cur, clock=Clock([0.0] * slow_at + [SLOW, SLOW])) is None
        sizes = [*b._WATCH_FIRST, *([b._WATCH_ROWS] * 5)]
        assert cur.calls == [1, *sizes[:slow_at + 1], ASK], slow_at
        assert slow_at or sum(cur.calls) <= 25, "a read that starts in a convoy waits for 25 rows of it, not for 128"


def test_two_slow_batches_in_a_row_are_a_convoy_though_the_few_rows_between_came_at_once(one_cpu):
    # (a convoy with gaps: 128 rows run over their budget each time, sixteen now and then do not)
    cur = Cur(5000)
    assert b._rows_while_fast(cur, clock=Clock([0.0, 0.0, SLOW, 0.0, SLOW])) is None
    assert cur.calls == [1, *b._WATCH_FIRST, b._WATCH_ROWS, ASK, b._WATCH_ROWS]


def test_the_question_has_its_own_budget(one_cpu):
    assert b._rows_while_fast(Cur(5000), clock=Clock([SLOW, b._WATCH_ASK_BUDGET_S * 1.01])) is None
    n = 1 + sum(b._WATCH_FIRST) + b._WATCH_ROWS
    assert len(b._rows_while_fast(Cur(n), clock=Clock([SLOW, b._WATCH_ASK_BUDGET_S * 0.99]))) == n
    # 16 rows: about 0.03 ms after a pause, 5 to 8 ms at a convoy's 0.3 to 0.5 ms a row
    assert 0.0002 <= b._WATCH_ASK_BUDGET_S <= 0.002 and 8 <= ASK <= 32


def test_a_series_that_ends_within_the_question_is_whole(one_cpu):
    for more in range(0, ASK):
        n = 1 + b._WATCH_FIRST[0] + more
        assert b._rows_while_fast(Cur(n), clock=Clock([SLOW, 99.0])) == [(i,) for i in range(n)], more


def test_one_pause_reads_the_store_once_and_the_rows_are_the_same(store, one_cpu, monkeypatch):
    store("NVDA", "15", 2404)
    want = b._get_bars_rows("NVDA", "15", 2404)
    real = b._rows_while_fast
    monkeypatch.setattr(b, "get_bars_packed", lambda *a: pytest.fail("one pause sent the read back to its start"))
    for slow_at in (0, 1, 2, 9, 19):
        monkeypatch.setattr(b, "_rows_while_fast", lambda cur: real(cur, clock=Clock([0.0] * slow_at + [0.004])))
        assert bits(b.get_bars("NVDA", "15", 2404)) == bits(want)


def rule_of_before(cur, clock):
    """The watch as it stood until 2026-12-30, word for word: every process that is not on one CPU, and the knob."""
    out = cur.fetchmany(1)
    if not out:
        return out
    step = 0
    while True:
        size = b._WATCH_FIRST[step] if step < len(b._WATCH_FIRST) else b._WATCH_ROWS
        step += 1
        t0 = clock()
        batch = cur.fetchmany(size)
        if not batch:
            return out
        out.extend(batch)
        if len(batch) == size and clock() - t0 > b._WATCH_BUDGET_S:
            return None


def any_read(rnd):
    """A series of any length and how long its batches take: quick, at the budgets' edges, slow, very slow."""
    took = (0.0, 0.0, b._WATCH_ASK_BUDGET_S * 0.99, b._WATCH_ASK_BUDGET_S * 1.01, b._WATCH_BUDGET_S, b._WATCH_BUDGET_S * 1.01, 0.05)
    return rnd.choice([0, 1, 8, 9, 10, 25, 41, 57, 168, 169, 600, 1152, 2404, rnd.randrange(3000)]), [rnd.choice(took) for _ in range(60)]


@pytest.mark.parametrize("mode,knob", [(None, None), (None, "1"), ("thread", None), ("thread", "1"), ("process", "0"), (None, "0")])
def test_on_many_cpus_and_with_the_knob_off_the_rule_is_the_one_before_read_for_read(monkeypatch, mode, knob):
    monkeypatch.setitem(b._cpu_pin.STATE, "mode", mode)
    monkeypatch.delenv("BARS_READ_ONE_PAUSE", raising=False)
    if knob is not None:
        monkeypatch.setenv("BARS_READ_ONE_PAUSE", knob)
    rnd, left = random.Random(1230), 0
    for _ in range(300):
        n, times = any_read(rnd)
        cur, clock, cur0, clock0 = Cur(n), Clock(times), Cur(n), Clock(times)
        got, want = b._rows_while_fast(cur, clock=clock), rule_of_before(cur0, clock0)
        assert got == want and cur.calls == cur0.calls and clock.reads == clock0.reads, (n, times)
        left += got is None
    assert 50 < left < 290, "both ends of the rule were met"


def test_whatever_the_pauses_the_read_is_whole_or_left(one_cpu):
    rnd, left = random.Random(2911), 0
    for _ in range(600):
        n, times = any_read(rnd)
        got = b._rows_while_fast(Cur(n), clock=Clock(times))
        assert got is None or got == [(i,) for i in range(n)], (n, times)
        left += got is None
    assert 60 < left < 590, "both ends of the rule were met"


def test_a_follower_asks_and_a_promoted_one_does_not(monkeypatch):
    """The role decides, through `bars_cpu_pin.settle_role` itself (its thread moves stood in: they need Linux)."""
    pin = b._cpu_pin
    monkeypatch.delenv("BARS_READ_ONE_PAUSE", raising=False)
    monkeypatch.setattr(pin, "STATE", {**pin.STATE, "cpu": 3, "allowed": [0, 1, 2, 3, 4, 5], "mode": None, "role": None, "background": None})
    monkeypatch.setattr(pin, "PIN_MODE", "auto")
    monkeypatch.setattr(pin, "_pin_every_thread", lambda cpu: 1)
    monkeypatch.setattr(pin, "_remask_non_serving", lambda cpus: 1)

    def asks():
        cur = Cur(5000)
        b._rows_while_fast(cur, clock=Clock([SLOW]))
        return ASK in cur.calls
    assert asks() is False, "no role yet"
    pin.settle_role("follower")
    assert asks() is True
    pin.settle_role("leader")
    assert asks() is False, "promoted: its background threads are on the other CPUs again"


# ── the chunked read: a few rows for python, not one and not thousands ───────

@pytest.mark.parametrize("n", [1, 511, 512, 513, 2500])
def test_python_takes_one_result_row_per_chunk(store, n):
    store("SPY", "D", n)
    out = b._conn().execute(b._PACKED_SQL, (b._PACK_CHUNK_ROWS, "SPY", "D", 5000)).fetchall()
    assert len(out) == math.ceil(n / b._PACK_CHUNK_ROWS)
    assert sum(r[2] for r in out) == n and max(r[2] for r in out) <= b._PACK_CHUNK_ROWS


def test_a_chunk_that_cannot_be_exact_refuses_the_whole_read(store):
    store("SPY", "D", 1500)
    conn = sqlite3.connect(b._DB_PATH)
    conn.execute("UPDATE ohlcv SET v = 1.5 WHERE ticker='SPY' AND ts = ?", (20000101 + 700,))   # one fractional volume, mid-series
    conn.commit()
    conn.close()
    assert b.get_bars_packed("SPY", "D", 5000) is None
    assert len(b.get_bars("SPY", "D", 5000)) == 1500, "the reader still answers, row by row"


def test_the_proof_crosses_chunk_edges(store):
    assert b._PROOF_CHUNK_ROWS < len(b._proof_values()) // 8
    assert b._packed_self_test() is True


# ── knobs, stand-ins, a swapped-in reader ────────────────────────────────────

def test_the_knob_reads_row_by_row_always(store, monkeypatch):
    store("SPY", "D", 600)
    monkeypatch.setenv("BARS_PACKED_READS", "0")
    monkeypatch.setattr(b, "_rows_while_fast", lambda *a, **k: pytest.fail("the watch is off with the knob"))
    monkeypatch.setattr(b, "get_bars_packed", lambda *a: pytest.fail("and so is the chunked read"))
    assert len(b.get_bars("SPY", "D", 5000)) == 600
    monkeypatch.setenv("BARS_PACKED_READS", "1")
    monkeypatch.undo()


def test_a_stand_in_connection_without_fetchmany_serves_its_rows_its_own_way(store, monkeypatch):
    class OnlyFetchall:
        def fetchall(self):
            return [(1, 1.0, 1.0, 1.0, 1.0, 1)]

    class Conn:
        def execute(self, sql, params=()):
            return OnlyFetchall()
    monkeypatch.setattr(b, "_conn", lambda: Conn())
    assert b.get_bars("X", "D", 10) == [(1, 1.0, 1.0, 1.0, 1.0, 1)]


def test_when_the_chunked_read_refuses_the_rows_are_read_the_old_way(store, monkeypatch):
    store("SPY", "D", 900)
    monkeypatch.setattr(b, "_rows_while_fast", lambda cur: None)
    monkeypatch.setattr(b, "get_bars_packed", lambda *a: None)
    assert len(b.get_bars("SPY", "D", 5000)) == 900


def test_the_stores_reader_is_named_by_identity_and_a_swapped_one_serves_every_row(store, monkeypatch):
    assert b.ROW_READER is b.get_bars
    store("SPY", "D", 50)
    monkeypatch.setattr(b, "get_bars", lambda t, tf, n: [("swapped",)])
    monkeypatch.setattr(b, "get_bars_packed", lambda *a: pytest.fail("a swapped reader is never gone around"))
    assert b.get_bars_fast("SPY", "D", 10) == [("swapped",)]


def test_the_explicit_fast_reader_keeps_its_own_knob(store, monkeypatch):
    store("SPY", "D", 50)
    want = b._get_bars_rows("SPY", "D", 100)
    monkeypatch.setenv("RS_PACKED_READS", "0")
    monkeypatch.setattr(b, "get_bars_packed", lambda *a: pytest.fail("RS_PACKED_READS=0 reads row by row"))
    assert bits(b.get_bars_fast("SPY", "D", 100)) == bits(want)
