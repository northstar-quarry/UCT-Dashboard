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
