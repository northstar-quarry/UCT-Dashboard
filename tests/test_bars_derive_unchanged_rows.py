"""THE DERIVE HOOK IS HANDED ONLY ROWS THAT CHANGED (2026-12-19, the worker's derive queue).
The worker's deep re-reads (`_put_bars_bounded_now` outside market hours, `_heal_intraday_tail`, `ffseed_onemin._store`)
re-put whole windows the store already holds row for row. `put_bars` rewrote every identical row (`_restates` says an
identical row is no restatement) and `put_bars_many` filtered nothing, so every key went to the derived-bar hook:
100k-470k 15m buckets queued every 5 minutes, the plan throttle busy ~270 s of every 300 s, the 200k pending cap full,
up to 1.25M buckets dropped a window. Now a row that is the stored row itself is not written (no byte a reader sees
changes), moves no revision and is handed to no hook, on both put paths; a changed row and a new row are as before.
A real bars.db; prices synthetic."""
import pytest

from api.services import bars_fetch
from tests.test_bars_derive_from_base import ENV, TFS, short_bar
from tests.test_bars_derive_from_base import sq  # noqa: F401 -- fixture
from tests.test_bars_night_fill import D0, D1, env, five, seed, stored, ts  # noqa: F401 -- fixture

SYM = "AAA"
KEYS = (ts(11, 0), ts(11, 5), ts(11, 10))          # the three 5m of the 11:00 15m bucket (X)


def put_one(sq, rows):
    return sq.put_bars(SYM, "5", rows)


def put_many(sq, rows):
    return sq.put_bars_many("5", {SYM: rows})


PUTS = pytest.mark.parametrize("put", (put_one, put_many), ids=("put_bars", "put_bars_many"))


def _as_stored(sq, keys=KEYS):
    held = stored(sq, SYM, "5")
    return [{"t": t, **dict(zip("ohlcv", held[t]))} for t in keys]


@pytest.fixture
def hooked(sq, monkeypatch):
    """Derive on; every key either put path hands its hook, recorded ({ticker: sorted keys}), nothing derived."""
    seed(sq, SYM, five(D0) + five(D1))
    monkeypatch.setenv(ENV, "1")
    got: dict = {}

    def one(ticker, tf, keys):
        got.setdefault(str(ticker).upper(), []).extend(int(k) for k in keys)

    def many(tf, keys_by_ticker, **_kw):
        for t, keys in (keys_by_ticker or {}).items():
            one(t, tf, keys)

    monkeypatch.setattr(bars_fetch, "rederive_above", one)
    monkeypatch.setattr(bars_fetch, "rederive_above_many", many)
    return got


@PUTS
def test_an_identical_re_put_writes_nothing_and_plans_nothing(sq, hooked, put):
    rows = _as_stored(sq)
    rev = sq.series_meta(SYM, "5")["rev"]
    was = stored(sq, SYM, "5")
    assert put(sq, rows) == len(rows), "every row accepted, as before"
    assert hooked == {}, "the hook was handed rows the store already held"
    assert sq.series_meta(SYM, "5")["rev"] == rev, "nothing changed: no revision moves"
    assert stored(sq, SYM, "5") == was


@PUTS
def test_a_changed_row_still_plans_its_bucket_and_only_its_own(sq, hooked, put):
    rows = _as_stored(sq)
    rows[1] = {**rows[1], "v": rows[1]["v"] + 1}   # one whole share: a real change
    rev = sq.series_meta(SYM, "5")["rev"]
    assert put(sq, rows) == len(rows)
    assert hooked == {SYM: [KEYS[1]]}, "the changed key, and not its unchanged neighbours"
    assert sq.series_meta(SYM, "5")["rev"] > rev
    assert stored(sq, SYM, "5")[KEYS[1]][4] == rows[1]["v"]


@PUTS
def test_a_new_row_still_plans(sq, monkeypatch, put):
    got: dict = {}
    seed(sq, SYM, five(D0) + five(D1, skip=(KEYS[1],)))
    monkeypatch.setenv(ENV, "1")
    monkeypatch.setattr(bars_fetch, "rederive_above", lambda t, tf, keys: got.setdefault(t, []).extend(keys))
    monkeypatch.setattr(bars_fetch, "rederive_above_many",
                        lambda tf, kbt, **_kw: [got.setdefault(t, []).extend(k) for t, k in kbt.items()])
    new = next(b for b in five(D1) if b["t"] == KEYS[1])
    rows = _as_stored(sq, (KEYS[0],)) + [new] + _as_stored(sq, (KEYS[2],))
    assert put(sq, rows) == len(rows)
    assert {t: sorted(int(k) for k in ks) for t, ks in got.items()} == {SYM: [KEYS[1]]}
    assert KEYS[1] in stored(sq, SYM, "5")


@PUTS
def test_a_key_named_twice_is_written_as_the_last_of_them(sq, hooked, put):
    """The store keeps the LAST row of a key named twice: a changed row followed by the stored row again leaves the
    stored row, as before (dropping the second as 'already stored' would leave the first)."""
    same = _as_stored(sq, (KEYS[0],))[0]
    other = {**same, "v": same["v"] + 9}
    put(sq, [other, same])
    assert stored(sq, SYM, "5")[KEYS[0]][4] == same["v"]


@PUTS
def test_the_real_plan_sees_no_bucket_for_an_identical_re_put(sq, monkeypatch, put):
    """The planner itself (inline, dry): a damaged 15m / 30m / 60m above X. An identical re-put of X's 5m plans none of
    them; one share more on one of them plans each tier's bucket once."""
    seed(sq, SYM, five(D0) + five(D1))
    short_bar(SYM)
    monkeypatch.setenv(ENV, "dry")
    bars_fetch._derive_tally.clear()
    put(sq, _as_stored(sq))
    t = bars_fetch.derive_tally()
    assert t["planned"] == {"15": 0, "30": 0, "60": 0} and t["by"].get("hook", {}).get("calls", 0) == 0, t
    rows = _as_stored(sq)
    rows[2] = {**rows[2], "v": rows[2]["v"] + 1}
    put(sq, rows)
    t = bars_fetch.derive_tally()
    assert t["planned"] == dict.fromkeys(TFS, 1) and t["by"]["hook"]["calls"] == 1, t


def test_the_batch_judgement_is_one_key_seek_a_row(sq):
    """`put_bars_many` judges its rows inside the write lock (the live tier's universe batch): the read must seek each
    row by its primary key, never scan the store."""
    plan = [r[-1] for r in sq._conn().execute("EXPLAIN QUERY PLAN " + sq._SAME_MANY_SQL, ('[["AAA", 1]]', "5"))]
    reads = [p for p in plan if p.split()[1:2] == ["b"]]                 # the store (`ohlcv AS b`), j = the keys
    assert reads and all(p.startswith("SEARCH") and "PRIMARY KEY" in p and "ts=?" in p for p in reads), plan
