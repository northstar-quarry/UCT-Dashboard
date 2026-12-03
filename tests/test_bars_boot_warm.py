"""bars-api boot warm-up (api/services/bars_boot_warm.py): runs in the background, hottest tickers x D/5 first, bounded,
always ends; and it NEVER gates `/api/health` (review of #3105, H1: bars-api has a volume, so Railway stops the old
container first and a not-ready healthcheck hard-downs every deploy)."""
import json
import threading

import pytest

from api import bars_api_main as bam
from api.services import bars_boot_warm as bw


@pytest.fixture(autouse=True)
def _fresh(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(bw, "WARM_ENABLED", True)
    bw._reset_for_tests(enabled=True)
    yield
    bw._reset_for_tests(enabled=False)


def _health_fn():
    app = bam._build_app()
    return next(r.endpoint for r in app.routes if getattr(r, "path", None) == "/api/health")


@pytest.fixture
def reads(monkeypatch):
    from api.services import bars_sqlite
    from api.routers import bars as bars_router
    got = {"bars": [], "meta": [], "serve": []}
    from api.services import bars_fetch
    monkeypatch.setattr(bars_fetch, "read_newest", lambda t, tf, n: got["bars"].append((t, tf, n)) or [(1,)] * 3)
    monkeypatch.setattr(bars_sqlite, "series_meta", lambda t, tf: got["meta"].append((t, tf)) or {})
    monkeypatch.setattr(bars_router, "serve_bars", lambda t, tf, n, warm=0: got["serve"].append((t, tf, warm)))
    return got


def test_health_is_200_while_warming_and_reports_the_warm_state(reads):
    health = _health_fn()
    cold = health()
    assert isinstance(cold, dict), "a gated /api/health hard-downs a volume service on every deploy (H1)"
    assert cold["alive"] is True and cold["warm"]["done"] is False
    bw.run(None)
    warm = health()
    assert isinstance(warm, dict) and warm["warm"]["done"] is True and warm["warm"]["pairs"] > 0
    ready = next(r.endpoint for r in bam._build_app().routes if getattr(r, "path", None) == "/api/ready")()
    assert ready["ready"] is True and ready["warm"]["done"] is True


def test_hottest_tickers_on_d_and_5_come_before_any_other_tf(reads):
    assert bw.persist_hotset(["AAA", "BBB"])
    bw.run(None)
    tfs = [tf for _, tf, _ in reads["bars"]]
    first_other = next(i for i, tf in enumerate(tfs) if tf not in ("D", "5"))
    assert set(tfs[:first_other]) == {"D", "5"}
    assert len(tfs[:first_other]) == 2 * len(bw.hot_tickers(bw.WARM_TICKERS)[0]), "every ticker's D/5 first"
    assert reads["bars"][0][0] == "AAA" and reads["serve"][0][0] == "AAA", "the hottest ticker first"


def test_the_pass_always_yields_between_tickers_longer_with_several_workers(monkeypatch, reads):
    from api.services import bars_api_roles
    slept = []
    monkeypatch.setattr(bw.time, "sleep", lambda s: slept.append(s))
    monkeypatch.setattr(bars_api_roles, "workers", lambda: 4)
    bw.run(None)
    assert slept == [bw.WARM_YIELD_S] * (2 * len(bw.DEFAULT_HOT))
    slept.clear()
    monkeypatch.setattr(bars_api_roles, "workers", lambda: 1)
    bw._reset_for_tests(enabled=True)
    bw.run(None)
    assert slept == [bw.WARM_YIELD_SOLO_S] * (2 * len(bw.DEFAULT_HOT)), "solo shares the GIL with requests: it yields"
    assert 0 < bw.WARM_YIELD_SOLO_S < bw.WARM_YIELD_S


def test_liveness_is_never_gated():
    internal = next(r.endpoint for r in bam._build_app().routes if getattr(r, "path", None) == "/internal/health")
    assert internal()["alive"] is True


def test_the_warm_up_reads_the_recorded_hot_set_on_every_first_paint_tf(reads):
    assert bw.persist_hotset(["zzz", "SPY", "abc"])
    st = bw.run(None)
    assert st["done"] and st["source"] == "hotset"
    assert reads["bars"][:2] == [("ZZZ", "D", 600), ("ZZZ", "5", 1199)]
    assert {(tf, n) for _, tf, n in reads["bars"]} == set(bw.WARM_TFS)
    assert {"ZZZ", "ABC", "SPY", "QQQ"} <= {t for t, _, _ in reads["bars"]}    # recorded first, then the liquid list
    assert len(reads["meta"]) == len(reads["bars"]) and st["rows"] == 3 * len(reads["bars"])
    assert reads["serve"] and all(w == 1 for _, _, w in reads["serve"]), "warm serves must be warm=1 (background)"


def test_no_recorded_hot_set_warms_the_liquid_list(reads, tmp_path):
    (tmp_path / ".bars-hotset.json").write_text("{not json")
    tickers, src = bw.hot_tickers(5)
    assert src == "default" and tickers == list(bw.DEFAULT_HOT[:5])


def test_a_failing_store_still_ends_ready(monkeypatch, reads):
    from api.services import bars_fetch

    def boom(*a, **k):
        raise RuntimeError("no such table")
    monkeypatch.setattr(bars_fetch, "read_newest", boom)
    st = bw.run(None)
    assert st["done"] is True and st["pairs"] == 0


def test_a_long_install_does_not_hold_ready(monkeypatch, reads):
    monkeypatch.setattr(bw, "WARM_WAIT_INSTALL_S", 0.05)
    release = threading.Event()
    install = threading.Thread(target=release.wait, daemon=True)
    install.start()
    try:
        st = bw.run(install)
    finally:
        release.set()
    assert st["done"] is True and "install still running" in st["skipped"] and reads["bars"] == []


def test_the_read_budget_stops_the_pass(monkeypatch, reads):
    now = [0.0]

    def clock():
        now[0] += 1.0
        return now[0]
    monkeypatch.setattr(bw, "WARM_BUDGET_S", 5.0)
    st = bw.run(None, clock=clock)
    assert st["done"] is True and "budget" in st["skipped"] and st["tickers"] < len(bw.DEFAULT_HOT)


def test_the_worst_case_warm_up_fits_far_inside_the_healthcheck_window():
    import pathlib
    cfg = json.loads((pathlib.Path(__file__).resolve().parents[1] / "railway.json").read_text())
    window = cfg["deploy"]["healthcheckTimeout"]
    worst = bw.WARM_WAIT_INSTALL_S + bw.WARM_BUDGET_S + 10      # install wait + reads + serve slack
    assert worst <= window / 4, (worst, window)


def test_disabled_is_ready_at_once(monkeypatch):
    bw._reset_for_tests(enabled=False)
    assert bw.ready()


# ── 2026-11-30: the page-cache pre-read is the LEADER's ───────────────────────────────────────────────────────────
def test_a_followers_pass_serves_its_own_memory_cache_and_reads_no_rows(reads):
    """Step 2 fills only the OS page cache, which every process on the volume shares: 13 followers repeating it were 13
    more copies of a 906k-row read in the same boot second, against a 3,000-IOPS volume."""
    bw.run(None, pre_read=False)
    assert reads["serve"], "step 1 (the process's own memory cache) still runs"
    assert reads["bars"] == [] and reads["meta"] == []
    assert bw.STATE["done"] is True and "leader" in bw.STATE["skipped"]


def test_the_leaders_pass_reads_the_whole_hot_set(reads):
    bw.run(None)
    assert reads["serve"] and reads["bars"] and reads["meta"]


def test_the_follower_start_passes_no_pre_read(monkeypatch):
    import inspect
    src = inspect.getsource(bam)
    assert "bars_boot_warm.start(None, pre_read=False)" in src
    assert src.count("bars_boot_warm.start(") == 2           # the follower's and the leader's (the leader's reads)
    started = []
    monkeypatch.setattr(bw.threading, "Thread", lambda target, args, daemon, name: started.append(args) or
                        type("T", (), {"start": lambda self: None})())
    bw.start(None, pre_read=False)
    assert started and started[0][2] is False


# ── the pre-read yields to the store's writer (2026-12-01) ─────────────────────────────
# Measured 2026-12-01 15:44Z: on the fresh pod the first live pushes held the store write lock 29-32 s (slow push
# 40.2 s, rows=4546 m1=14800) while the leader's pre-read ran (51 s, 1.54M rows); same-size pushes on the old pod held
# it 1.5-4 s; member reads' tail repairs waited up to 30.8 s behind it. Both share a volume capped at 3,000 IOPS.

def test_the_pre_read_pauses_while_the_store_writer_holds_its_lock(monkeypatch, reads):
    busy = iter([True, True, True])
    monkeypatch.setattr(bw, "_writer_busy", lambda: next(busy, False))
    slept = []
    monkeypatch.setattr(bw.time, "sleep", lambda s: slept.append(s))
    st = bw.run(None)
    assert slept.count(bw.WRITER_POLL_S) == 3, "the pass read on while the writer held the lock"
    assert st["writer_waits"] == 3
    assert st["tickers"] == len(bw.DEFAULT_HOT), "a writer pause must not cost the pass its tickers"


def test_a_writer_that_never_lets_go_still_ends_the_pass_at_its_budget(monkeypatch, reads):
    now = [0.0]

    def clock():
        now[0] += 1.0
        return now[0]
    monkeypatch.setattr(bw, "_writer_busy", lambda: True)
    polls = []

    def sleep(s):
        polls.append(s)
        assert len(polls) < 1000, "unbounded writer wait"
    monkeypatch.setattr(bw.time, "sleep", sleep)
    monkeypatch.setattr(bw, "WARM_BUDGET_S", 60.0)
    st = bw.run(None, clock=clock)
    assert st["done"] is True and str(st["skipped"]).startswith("budget"), st["skipped"]
    assert st["writer_waits"] > 0, "the pass never reached the writer wait: the rail proves nothing"


def test_the_writer_check_reads_the_stores_own_write_lock(monkeypatch):
    from api.services import bars_sqlite

    class L:
        def __init__(self, v): self.v = v
        def locked(self): return self.v
    monkeypatch.setattr(bars_sqlite, "_WRITE_LOCK", L(True))
    assert bw._writer_busy() is True
    monkeypatch.setattr(bars_sqlite, "_WRITE_LOCK", L(False))
    assert bw._writer_busy() is False
