"""Runner batch 8l: no ledger reservation is left OPEN behind a finished (or failed) run, plus --ids and --k.

Root cause (12-07, two live runs): the product's post-reply chat-naming call (a FastAPI background task) of the LAST item
was still in flight when the bench set `should_exit` and the process exited under its daemon server thread, so the
call's reservation was never settled ("ledger not settled" STOP).
(a) drain: join the server thread and wait the model's in-flight count to 0, ALL bounded (never hangs);
(b) sweep (in cmd_run's finally): settle at worst case every still-reserved row of THIS run only, outcome abandoned_at_exit;
(c) guarded_call: a BaseException (KeyboardInterrupt / SystemExit) settles at worst case and is RE-RAISED.
Scratch ledgers in a temp dir only (pytest); no model, key, C:/UCT path or sealed root is touched.
"""
import json
import threading
import time
import types

import pytest

from tools import agent_bench as ab
from tools import agent_eval_ledger as L

RUN = "agent_bench-1111"
OTHER = "agent_bench-2222"


@pytest.fixture
def led(tmp_path, monkeypatch):
    path = str(tmp_path / "ledger.db")
    monkeypatch.setenv(L.LEDGER_ENV, path)
    (tmp_path / L.CAP_FILE_NAME).write_text(json.dumps({"cap_usd": 21.0}), encoding="utf-8")
    return L.Ledger(path)


KW = {"model": "claude-haiku-4-5", "max_tokens": 64, "system": "s", "messages": [{"role": "user", "content": "x"}]}
RESP = types.SimpleNamespace(content=[], usage=types.SimpleNamespace(input_tokens=10, output_tokens=5, cache_read_input_tokens=0,
                                                                      cache_creation_input_tokens=0, output_tokens_details=None))


def _rows(led, run):
    return [r for r in led.rows(1000) if r["run_id"] == run]


def _open(led, run):
    return [r for r in _rows(led, run) if r["status"] == "reserved"]


class _Srv:
    """A fake uvicorn server: its thread runs ONE metered call (the product's last background naming call) and exits
    once should_exit is set AND the call has returned, as uvicorn's graceful shutdown waits for running tasks."""

    def __init__(self, led, run_id, call_s):
        self.should_exit = False
        self.model = types.SimpleNamespace(inflight=0)

        def slow(**_k):
            time.sleep(call_s)
            return RESP

        def run():
            self.model.inflight += 1
            try:
                led.guarded_call(run_id, slow, KW, tool="agent_bench")
            except BaseException:  # noqa: BLE001
                pass
            finally:
                self.model.inflight -= 1
            while not self.should_exit:
                time.sleep(0.01)
        self.bench_thread = threading.Thread(target=run, daemon=True)
        self.bench_thread.start()
        deadline = time.monotonic() + 5
        while not _open(led, run_id) and time.monotonic() < deadline:     # the call has reserved: it is in flight
            time.sleep(0.01)


# ── (a) drain ────────────────────────────────────────────────────────────────────────────────────────────────
def test_drain_waits_for_the_last_call_so_it_settles_normally(led):
    srv = _Srv(led, RUN, call_s=0.4)
    assert len(_open(led, RUN)) == 1
    out = ab.drain(srv, srv.model, timeout_s=10)
    assert out["joined"] is True and out["inflight_left"] == 0
    rows = _rows(led, RUN)
    assert [r["status"] for r in rows] == ["settled"] and rows[0]["outcome"] != ab.ABANDONED    # its own settle, from usage
    assert ab.sweep_open(led, RUN) == []


def test_drain_is_bounded_and_never_hangs_then_the_sweep_settles_the_call(led):
    srv = _Srv(led, RUN, call_s=3.0)
    t0 = time.monotonic()
    out = ab.drain(srv, srv.model, timeout_s=0.3)
    assert time.monotonic() - t0 < 2.0 and out["joined"] is False and out["inflight_left"] == 1
    ids = ab.sweep_open(led, RUN)
    assert len(ids) == 1 and _open(led, RUN) == []
    row = _rows(led, RUN)[0]
    assert row["outcome"] == ab.ABANDONED and row["actual_usd"] == row["reserved_usd"]           # worst case, never less
    srv.bench_thread.join(5)                                                                    # the late return…
    assert _rows(led, RUN)[0]["outcome"] == ab.ABANDONED                                        # …does not re-settle it


def test_drain_waits_the_inflight_count_to_zero_after_the_join():
    model = types.SimpleNamespace(inflight=1)
    srv = types.SimpleNamespace(should_exit=False)                                              # no thread kept
    threading.Timer(0.3, lambda: setattr(model, "inflight", 0)).start()
    out = ab.drain(srv, model, timeout_s=5)
    assert srv.should_exit is True and out["inflight_left"] == 0 and out["seconds"] >= 0.25


def test_model_counts_a_call_in_flight_and_decrements_in_a_finally(tmp_path):
    m = ab.Model(types.SimpleNamespace(mode="replay", replay_file=str(_replay(tmp_path)), model="m", assume_committed=None), L)
    seen = []
    m._call = lambda **kw: seen.append(m.inflight) or (_ for _ in ()).throw(RuntimeError("boom"))
    with pytest.raises(RuntimeError):
        m(**KW)
    assert seen == [1] and m.inflight == 0


def _replay(tmp_path):
    p = tmp_path / "rep.json"
    p.write_text("{}", encoding="utf-8")
    return p


# ── (b) the sweep: THIS run only, worst case, named ───────────────────────────────────────────────────────────
def test_the_sweep_settles_only_this_runs_open_rows(led):
    mine = [led.reserve(RUN, 0.01, tool="agent_bench"), led.reserve(RUN, 0.02, tool="agent_bench")]
    theirs = led.reserve(OTHER, 0.03, tool="agent_bench")
    done = led.reserve(RUN, 0.04, tool="agent_bench")
    led.settle(done, None, {"input": 1, "output": 1}, model="claude-haiku-4-5")
    assert ab.sweep_open(led, RUN) == sorted(mine)
    assert _open(led, RUN) == []
    assert [r["id"] for r in _open(led, OTHER)] == [theirs]                                     # another run's stays reserved
    by_id = {r["id"]: r for r in led.rows(100)}
    assert all(by_id[i]["outcome"] == ab.ABANDONED and by_id[i]["actual_usd"] == by_id[i]["reserved_usd"] for i in mine)
    assert by_id[done]["outcome"] != ab.ABANDONED


def test_the_sweep_with_no_ledger_or_run_does_nothing():
    assert ab.sweep_open(None, RUN) == [] and ab.sweep_open(types.SimpleNamespace(rows=lambda n: 1 / 0), "") == []


def test_cmd_runs_finally_sweeps_a_failed_live_run_and_names_the_ids(led, monkeypatch, capsys):
    rid = led.reserve(RUN, 0.01, tool="agent_bench")
    other = led.reserve(OTHER, 0.01, tool="agent_bench")

    def failing(a):
        ab._LIVE.update(led=led, run_id=RUN, swept=None)
        raise RuntimeError("the run failed after its last reservation")
    monkeypatch.setattr(ab, "_cmd_run", failing)
    with pytest.raises(RuntimeError):
        ab.cmd_run(types.SimpleNamespace())
    assert _open(led, RUN) == [] and [r["id"] for r in _open(led, OTHER)] == [other]
    assert f"abandoned at exit: 1 reservation(s) of {RUN} settled at worst case: ids [{rid}]" in capsys.readouterr().out
    assert ab._LIVE == {}


def test_finish_live_sweeps_once_and_returns_the_count_and_ids(led):
    rid = led.reserve(RUN, 0.01, tool="agent_bench")
    ab._LIVE.clear()
    ab._LIVE.update(led=led, run_id=RUN, swept=None)
    try:
        assert ab.finish_live({"joined": False}) == {"count": 1, "ids": [rid]}
        led.reserve(RUN, 0.01, tool="agent_bench")                                           # after the sweep: not swept again
        assert ab.finish_live() == {"count": 1, "ids": [rid]}
    finally:
        ab._LIVE.clear()
    assert ab.finish_live() is None                                                          # not a live run


def test_the_report_names_the_abandoned_count_and_ids_for_a_live_run():
    man = {"spent_usd": 0.1, "arm": {"mode": "live"}, "stopped": None, "notes": [], "abandoned_at_exit": {"count": 1, "ids": [623]}}
    line = "spent $0.1 (live); stopped: no; abandoned at exit: 1 reservation(s) settled at worst case (ids [623])"
    assert line in _render_lines(man)


def _render_lines(man):
    full = {"schema": "agent-bench/2", "set_sha256": "s", "visibility": "public", "items": [], "catalog_sha256": "c",
            "fixture_code_sha256": {}, "product_root": "p", "product_head": "h", "product_merges": [], "runner_commit": "r",
            "runner_sha256": "x", "test_sha256": "y", "model_guard": {}, "server_flags_read": {}, "node_modules": "junction",
            "server_flags_set": {}, "vendor_keys_popped": [], "vendor_key_control": {}, "data_store": None, "vitest_exit": 0,
            "seconds": 1, **man, "arm": {"planner": "v1", "model": "m", "effort": None, "flags": {}, "sampling_seen": [], "k": 1, **man["arm"]}}
    return ab.render(full, [], "s", False)


# ── (c) guarded_call: a BaseException settles at worst case and is re-raised ──────────────────────────────────
@pytest.mark.parametrize("exc", [KeyboardInterrupt, SystemExit])
def test_a_base_exception_in_the_call_settles_at_worst_case_and_is_re_raised(led, exc):
    def interrupted(**_k):
        raise exc()
    with pytest.raises(exc):
        led.guarded_call(RUN, interrupted, KW, tool="agent_bench")
    rows = _rows(led, RUN)
    assert [r["status"] for r in rows] == ["settled"] and rows[0]["outcome"] == "worst_case"
    assert rows[0]["actual_usd"] == rows[0]["reserved_usd"]


def test_an_ordinary_error_still_settles_at_worst_case_and_a_provider_error_still_releases(led, monkeypatch):
    def boom(**_k):
        raise RuntimeError("x")
    with pytest.raises(RuntimeError):
        led.guarded_call(RUN, boom, KW, tool="agent_bench")
    assert _rows(led, RUN)[0]["outcome"] == "worst_case"
    monkeypatch.setattr(L, "_is_provider_error_response", lambda e: True)
    with pytest.raises(RuntimeError):
        led.guarded_call(OTHER, boom, KW, tool="agent_bench")
    assert _rows(led, OTHER)[0]["status"] == "released"
