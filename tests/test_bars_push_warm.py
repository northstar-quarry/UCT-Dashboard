"""After a fresh start, the live writes' pages read back in the background, rate-limited (2026-12-18).

bars-api 2026-12-18: two deploys in the regular session, and for ~20 minutes after each the live pushes read their pages
from a cold volume inside the store write lock (slow-push p50 15.2 s / 17.6 s; a warm whole session the day before:
1.2 s). These pin what the warm reads (the push's own prefetch pages, for the checkpointed live universe), that it is
paced (a read-rate cap, giving way to a push), and that it runs once per process start and never otherwise.
All data synthetic.
"""
from __future__ import annotations

import pytest

from api.services import bars_live_store as bls
from api.services import bars_push_warm as pw
from api.services import bars_sqlite as bs


@pytest.fixture(autouse=True)
def _fresh():
    pw._reset_for_tests()
    yield
    pw._reset_for_tests()


class _Clock:
    def __init__(self):
        self.t = 0.0
        self.slept = []

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.slept.append(s)
        self.t += s


RESTORED = {"covered": ["bbb", "AAA"], "covered1": ["AAA", "CCC"]}


def test_the_universe_is_the_checkpointed_coverage():
    assert pw.plan(RESTORED) == [("5", ["AAA", "BBB"]), ("1", ["AAA", "CCC"]), ("D", ["AAA", "BBB", "CCC"])]
    assert pw.plan(None) == [] and pw.plan({"covered": []}) == []


def test_it_reads_the_pushs_own_pages_for_every_series_in_slices(monkeypatch):
    calls = []
    monkeypatch.setattr(bs, "_prefetch_slice", lambda tf, part, newest=None: calls.append((tf, list(part), newest)) or 2 * len(part))
    monkeypatch.setattr(pw, "CHUNK", 2)
    restored = {"covered": [f"T{i}" for i in range(5)], "covered1": []}
    ck = _Clock()
    st = pw.run(restored, clock=ck, sleep=ck.sleep, read_bytes=lambda: None, busy=lambda: False)
    assert [(tf, p) for tf, p, _n in calls] == [("5", ["T0", "T1"]), ("5", ["T2", "T3"]), ("5", ["T4"]),
                                               ("D", ["T0", "T1"]), ("D", ["T2", "T3"]), ("D", ["T4"])]
    # a key past every stored tail: the prefetch also reads the leaves a split of the tail rebalances with
    assert all(n == {t: pw._PAST_TAIL[tf] for t in p} for tf, p, n in calls)
    assert st["series"] == {"5": 5, "D": 5} and st["rows"] == 20 and st["done"]


def test_it_reads_no_faster_than_its_rate(monkeypatch):
    monkeypatch.setattr(bs, "_prefetch_slice", lambda tf, part, newest=None: len(part))
    monkeypatch.setattr(pw, "CHUNK", 1)
    monkeypatch.setattr(pw, "READ_MB_S", 10.0)
    reads = iter(range(0, 10 ** 9, 5_000_000))          # each slice pulls 5 MB from storage, in no time
    ck = _Clock()
    st = pw.run({"covered": ["A", "B", "C", "D"]}, clock=ck, sleep=ck.sleep,
                read_bytes=lambda: next(reads), busy=lambda: False)
    assert st["read_bytes"] == 8 * 5_000_000             # 4 series x (5m, D)
    assert st["seconds"] >= st["read_bytes"] / 10e6 * 0.99    # 40 MB at 10 MB/s: 4 s at least


def test_it_gives_way_to_a_live_push_but_always_ends(monkeypatch):
    monkeypatch.setattr(bs, "_prefetch_slice", lambda tf, part, newest=None: len(part))
    ck = _Clock()
    pushes = iter([True, True, True] + [False] * 100)
    st = pw.run({"covered": ["A"]}, clock=ck, sleep=ck.sleep, read_bytes=lambda: None, busy=lambda: next(pushes))
    assert st["yields"] == 1 and st["series"] == {"5": 1, "D": 1}
    ck2 = _Clock()
    pw._reset_for_tests()
    st = pw.run({"covered": ["A"]}, clock=ck2, sleep=ck2.sleep, read_bytes=lambda: None, busy=lambda: True)
    assert st["series"] == {"5": 1, "D": 1}             # a push that never ends still lets it finish
    assert st["yield_s"] <= 2 * (pw.YIELD_MAX_S + 2 * pw.YIELD_POLL_S)


def test_it_runs_once_per_process_and_never_without_a_universe(monkeypatch):
    from api.services import bars_boot_warm
    monkeypatch.setattr(bars_boot_warm, "WARM_ENABLED", True)
    started = []
    monkeypatch.setattr(pw.threading, "Thread", lambda **k: type("T", (), {"start": lambda s: started.append(k["name"])})())
    assert pw.start(None) is False and pw.start({"covered": []}) is False
    monkeypatch.setattr(pw, "ENABLED", False)
    assert pw.start(RESTORED) is False
    monkeypatch.setattr(pw, "ENABLED", True)
    assert pw.start(RESTORED) is True and pw.start(RESTORED) is False
    assert started == ["bars-push-warm"]
    pw._reset_for_tests()
    monkeypatch.setattr(bars_boot_warm, "WARM_ENABLED", False)          # the suite's setting: never a read thread
    assert pw.start(RESTORED) is False and started == ["bars-push-warm"]


def test_the_live_store_starts_it_with_its_checkpoint(monkeypatch):
    seen = []
    monkeypatch.setattr(pw, "start", lambda restored: seen.append(restored) or True)
    monkeypatch.setattr(bls, "_restored", {"covered": ["AAA"]})
    bls._start_push_warm()
    assert seen == [{"covered": ["AAA"]}]
    import inspect
    assert "_start_push_warm()" in inspect.getsource(bls.start)    # at the process start, after the checkpoint read


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    bs.bump_db_epoch()
    bs.init_db()
    bs.reset_meta_state_for_tests()
    yield tmp_path
    bs.reset_meta_state_for_tests()
    bs.bump_db_epoch()


def test_on_a_real_store_it_reads_every_series_tail_and_meta(store):
    bs.put_bars_many("5", {f"T{i:03d}": [{"t": 1_800_000_000 + 300 * j, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.5,
                                          "v": 100} for j in range(3)] for i in range(40)})
    ck = _Clock()
    st = pw.run({"covered": [f"T{i:03d}" for i in range(40)]}, clock=ck, sleep=ck.sleep, busy=lambda: False)
    assert st["stopped"] is None
    assert st["series"] == {"5": 40, "D": 40}
    assert st["rows"] >= 80                              # 5m: each series' tail + its series_meta row (D has none)
    assert not bs._conn().in_transaction                 # reads only
