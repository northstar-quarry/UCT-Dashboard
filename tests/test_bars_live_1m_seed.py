"""The 1m epoch PRE-COVER seed (2026-12-01): "slow on spots not looked at for a while".

An uncovered 1m ticker paid the provider read-through on the member's own request (1.2-2 s), because 1m is covered
only after a member's read asked for it and every new socket epoch uncovers everything. At each epoch start the leader
now queues a seed in member relevance order (the pushed member list, the hot set, recently covered, top volume),
BELOW member-urgent repairs and the re-covers, paced inside the vendor budget. All data synthetic.
"""
import json

import pytest

from api.services import bars_live_store as bls
from api.services import bars_m1_seed_push as push
from tests.test_bars_live_1m import E1, E2, FFB, M, _bar, _fake_fetch, _push, written  # noqa: F401


@pytest.fixture
def seeded(written, monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(bls, "SEED1_ENABLED", True)
    monkeypatch.setattr(bls, "_top_volume", lambda n: ["TOP1", "TOP2", "AAPL"][:n])
    from api.services import bars_boot_warm
    monkeypatch.setattr(bars_boot_warm, "hot_tickers", lambda n: (["HOT1", "AAPL"], "hotset"))
    return written


def test_the_seed_is_in_member_relevance_order_deduplicated_and_capped(seeded, monkeypatch, tmp_path):
    bls.set_member_seed(["wl1", "WL2", "AAPL", "", "bad sym!"], source="test")
    bls._cov_hist.update({"RCNT": 20261109, "OLD": 20261001})
    bls._seed1_meta["hist_loaded"] = True
    seed = bls.build_seed1()
    assert seed == ["WL1", "WL2", "AAPL", "HOT1", "RCNT", "TOP1", "TOP2"]   # members, hot, recent (5 sessions), top
    assert bls._seed1_meta["by_source"] == {"members": 3, "hot": 1, "recent": 1, "top_volume": 2}
    monkeypatch.setattr(bls, "SEED1_MAX", 4)
    assert bls.build_seed1() == ["WL1", "WL2", "AAPL", "HOT1"]
    assert json.load(open(tmp_path / "live_1m_seed_members.json"))["symbols"] == ["WL1", "WL2", "AAPL"]


def test_each_epoch_gets_its_seed_once_and_a_new_epoch_rebuilds_it(seeded):
    _push(m1=[], wm=M(10, 4) * 1000)
    bls._covered1.add("TOP1")                                  # covered already: never queued again
    out = bls.seed1_step()
    assert out["seeded"] == 4 and out["queued"] == 3 and bls._seed1 == ["HOT1", "AAPL", "TOP2"]
    assert bls.seed1_step() is None                            # same epoch: nothing rebuilt
    _push(m1=[], wm=M(10, 5) * 1000, epoch=E2, seq=1)           # a new socket uncovers everything
    out = bls.seed1_step()
    assert out is not None and bls._seed1_meta["epoch"] == E2
    assert set(bls._seed1) <= {"HOT1", "AAPL", "TOP1", "TOP2"} and len(bls._seed1) == len(set(bls._seed1))


def test_a_member_urgent_repair_always_goes_before_the_seed_and_the_seed_is_paced(seeded, monkeypatch):
    _push(m1=[], wm=M(10, 4) * 1000)
    bls.seed1_step()
    monkeypatch.setattr(bls, "SEED1_RATE_PER_MIN", 1.0)        # one seed a minute
    first = bls._next1()
    assert first == "HOT1"                                     # the seed's first, taken at once
    bls._repairing1.discard(first)
    assert bls._next1() is bls._SEED_WAIT                      # its next turn has not come
    with bls._lock:
        bls._queued1.add("MEMBER")
        bls._urgent1.append("MEMBER")
    assert bls._next1() == "MEMBER"                            # a member's read never waits behind the seed


def test_the_pass_covers_the_seed_and_records_the_covered_history(seeded, monkeypatch, tmp_path):
    _push(m1=[], wm=M(10, 4) * 1000)
    monkeypatch.setattr(bls, "SEED1_RATE_PER_MIN", 1e9)
    bls.seed1_step()
    _fake_fetch(monkeypatch, one=[_bar(M(10, 4)), _bar(M(10, 5))])
    assert bls._m1_pass() == 4
    assert {"HOT1", "AAPL", "TOP1", "TOP2"} <= bls._covered1
    assert bls.covered("AAPL", "1") is True
    bls.seed1_step()                                            # saves the covered history
    hist = json.load(open(tmp_path / "live_1m_cov_hist.json"))
    assert set(hist) >= {"HOT1", "AAPL", "TOP2"}


def test_the_share_of_the_member_list_covered_ten_minutes_after_the_epoch_is_measured(seeded, monkeypatch):
    bls.set_member_seed(["WL1", "WL2"])
    _push(m1=[], wm=M(10, 4) * 1000)
    bls.seed1_step()
    bls._covered1.add("WL1")
    bls._seed1_meta["built_at"] -= bls.SEED1_MEASURE_S + 1
    bls.seed1_step()
    assert bls._seed1_meta["members_covered_10m"] == 0.5
    assert bls.status()["m1"]["seed"]["members_covered_10m"] == 0.5


def test_the_kill_switch_seeds_nothing(seeded, monkeypatch):
    monkeypatch.setattr(bls, "SEED1_ENABLED", False)
    _push(m1=[], wm=M(10, 4) * 1000)
    assert bls.seed1_step() is None and bls._seed1 == []


def test_the_route_and_the_leader_handler_take_the_member_list(monkeypatch):
    import http.server
    import inspect
    import threading
    import urllib.request
    from api import bars_api_main
    from api.services import bars_api_roles
    assert '@app.post("/internal/live-1m/seed")' in inspect.getsource(bars_api_main)
    seen = []
    monkeypatch.setattr(bars_api_roles, "leader_token", lambda: "tok")
    monkeypatch.setattr(bls, "set_member_seed", lambda syms, source="web": (seen.append((syms, source)), {"ok": 1})[1])
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), bars_api_roles._LeaderHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{srv.server_address[1]}/internal/live-1m/seed",
                                     data=json.dumps({"symbols": ["A", "B"], "source": "prewarm"}).encode(),
                                     method="POST", headers={"X-Bars-Leader-Token": "tok"})
        with urllib.request.urlopen(req, timeout=20) as r:
            assert json.loads(r.read()) == {"ok": 1}
        assert seen == [(["A", "B"], "prewarm")]
    finally:
        srv.shutdown()


def test_the_web_push_is_gated_throttled_and_sends_members_first(monkeypatch):
    push._reset_for_tests()
    sent = []
    monkeypatch.setattr(push, "_post", lambda syms: (sent.append(syms), push._busy.release()))
    monkeypatch.delenv("BARS_M1_SEED_PUSH", raising=False)
    monkeypatch.setenv("BARS_ORIGIN_URL", "http://bars.invalid")
    assert push.maybe_push(["WL1"], ["X"]) is False             # gated off by default
    monkeypatch.setenv("BARS_M1_SEED_PUSH", "1")
    import threading as _t
    monkeypatch.setattr(_t, "Thread", lambda target, args, **k: type("T", (), {"start": lambda self: target(*args)})())
    assert push.maybe_push(["wl1", "WL2"], ["X", "WL1"], now=1000.0) is True
    assert sent == [["WL1", "WL2", "X"]]
    assert push.maybe_push(["WL1"], now=1000.0 + push.PUSH_EVERY_S - 1) is False   # throttled
    assert push.maybe_push(["WL1"], now=1000.0 + push.PUSH_EVERY_S + 1) is True
    push._reset_for_tests()



def test_the_web_loop_starts_only_when_armed_and_pushes_the_members(monkeypatch):
    push._reset_for_tests()
    monkeypatch.delenv("BARS_M1_SEED_PUSH", raising=False)
    assert push.start_web_loop() is False
    from api.services import bars_prewarm
    monkeypatch.setattr(bars_prewarm, "_collect_watchlist_and_tag_tickers", lambda: {"WLB", "WLA"})
    got = []
    monkeypatch.setattr(push, "maybe_push", lambda first, rest=(), now=None: got.append(list(first)))
    monkeypatch.setattr(push.time, "sleep", lambda s: (_ for _ in ()).throw(SystemExit))
    import pytest as _pt
    with _pt.raises(SystemExit):
        push._web_loop()
    assert got == [["WLA", "WLB"]]
    import pathlib
    main_src = (pathlib.Path(__file__).resolve().parent.parent / "api" / "main.py").read_text(encoding="utf-8")
    assert "bars_m1_seed_push.start_web_loop()" in main_src          # the web tier starts it (its auth.db is live)
    assert 'jobs_split.leader_runs("m1_seed_push")' in main_src       # ... on the leader unless moved to the jobs process
    from api.services import jobs_split
    assert jobs_split.MOVABLE["m1_seed_push"][0] == "api.services.bars_m1_seed_push:start_web_loop"



# ── review of #3578: S1 the seed yields to the settle and a reseal run; S2 one worker stays free for members ──────────
def test_S1_the_seed_waits_while_the_settle_or_a_reseal_run_reads_the_vendor(seeded, monkeypatch):
    _push(m1=[], wm=M(10, 4) * 1000)
    bls.seed1_step()
    monkeypatch.setattr(bls, "SEED1_RATE_PER_MIN", 1e9)
    bls._settle["running"] = True
    try:
        assert bls._next1() is bls._SEED_WAIT
        with bls._lock:
            bls._queued1.add("MEMBER")
            bls._urgent1.append("MEMBER")
        assert bls._next1() == "MEMBER"                        # a member's read is never paused
    finally:
        bls._settle["running"] = False
    from api.services import reseal_backfill
    monkeypatch.setattr(reseal_backfill, "running", lambda: True)
    assert bls._next1() is bls._SEED_WAIT
    monkeypatch.setattr(reseal_backfill, "running", lambda: False)
    assert bls._next1() == "HOT1"


def test_S2_a_worker_that_takes_no_seed_work_stays_free_for_a_member(seeded, monkeypatch):
    _push(m1=[], wm=M(10, 4) * 1000)
    bls.seed1_step()
    monkeypatch.setattr(bls, "SEED1_RATE_PER_MIN", 1e9)
    assert bls._next1(allow_seed=False) is bls._SEED_WAIT     # only seed work left: it waits, it does not exit
    with bls._lock:
        bls._queued1.add("MEMBER")
        bls._urgent1.append("MEMBER")
    assert bls._next1(allow_seed=False) == "MEMBER"


def test_S2_the_pass_still_covers_the_whole_seed_with_one_worker_reserved(seeded, monkeypatch):
    _push(m1=[], wm=M(10, 4) * 1000)
    monkeypatch.setattr(bls, "SEED1_RATE_PER_MIN", 1e9)
    monkeypatch.setattr(bls, "REPAIR1_WORKERS", 2)
    bls.seed1_step()
    taken_by = []
    real = bls._repair1_one
    import threading as _th
    monkeypatch.setattr(bls, "_repair1_one", lambda sym, ep: (taken_by.append(_th.current_thread().name), real(sym, ep))[1])
    _fake_fetch(monkeypatch, one=[_bar(M(10, 4))])
    assert bls._m1_pass() == 4
    assert set(taken_by) == {"bars-live-1m-1"}                 # worker 0 took none of the seed


def test_5m_the_members_list_goes_first_in_the_epochs_repair_pass(seeded, monkeypatch):
    bls.set_member_seed(["WLX", "AAA"])                        # WLX is outside the universe
    _push(m1=[], wm=M(10, 4) * 1000)
    monkeypatch.setattr(bls, "_universe", lambda: ["AAA", "BBB", "CCC"])
    monkeypatch.setattr(bls, "BACKFILL_WORKERS", 1)
    order = []
    monkeypatch.setattr(bls, "_backfill_one", lambda sym, epoch, ffb: (order.append(sym), True)[1])
    bls._backfill_pass()
    assert order[:2] == ["WLX", "AAA"] and set(order) == {"WLX", "AAA", "BBB", "CCC"}
    assert bls._state["backfill_members"] == 2



def test_H1_a_handed_back_seed_push_restarts_on_the_leader():
    """(review of #3580, H1) a jobs process that dies hands its tasks back: the leader must restart the push too."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parent.parent / "api" / "main.py").read_text(encoding="utf-8")
    assert '_js.on_handback("m1_seed_push", _js_m1s.start_web_loop)' in src
    i, j = src.index('_js.on_handback("m1_seed_push"'), src.index("_js.start_handback_watch()")
    assert i < j                                               # registered BEFORE the watch can fire a hand-back
