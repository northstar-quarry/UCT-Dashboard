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

    def __init__(self, led, run_id, call_s, counted=True):
        self.should_exit = False
        self.model = types.SimpleNamespace(inflight=0)

        def slow(**_k):
            time.sleep(call_s)
            return RESP

        def run():
            if counted:
                self.model.inflight += 1
            try:
                led.guarded_call(run_id, slow, KW, tool="agent_bench")
            except BaseException:  # noqa: BLE001
                pass
            finally:
                if counted:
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


def test_drain_joins_the_server_thread_for_work_the_inflight_count_does_not_see(led):
    """The server's own background work (a task that is not a counted model call) is waited for only by the JOIN:
    without it the row is still open when the drain returns."""
    srv = _Srv(led, RUN, call_s=0.5, counted=False)
    out = ab.drain(srv, srv.model, timeout_s=10)
    assert out["joined"] is True
    rows = _rows(led, RUN)
    assert [r["status"] for r in rows] == ["settled"] and rows[0]["outcome"] != ab.ABANDONED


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


def test_root_cause_reproduced_a_late_background_call_at_exit_leaves_a_row_open_before_the_fix_and_none_after(led):
    """The 12-07 failure, reproduced: the last item's post-reply naming call is still running when the panel finishes.
    BEFORE (the old teardown: should_exit only, then the process ends under the daemon thread): the row is open.
    AFTER (drain, then the sweep): no open row for the run."""
    before = _Srv(led, RUN, call_s=1.5)
    before.should_exit = True                                    # the old teardown: nothing waits
    assert len(_open(led, RUN)) == 1                             # ← what was left behind at exit
    after = _Srv(led, OTHER, call_s=1.5)
    ab.drain(after, after.model, timeout_s=ab.DRAIN_TIMEOUT_S)
    ab.sweep_open(led, OTHER)
    assert _open(led, OTHER) == []
    before.bench_thread.join(5)


def test_the_drain_timeout_is_a_named_constant():
    assert ab.DRAIN_TIMEOUT_S == 90.0
    src = open(ab.SELF, encoding="utf-8").read()
    assert "drained = drain(srv, model, DRAIN_TIMEOUT_S)" in src and "timeout DRAIN_TIMEOUT_S" in src


@pytest.mark.parametrize("exc", [KeyboardInterrupt, SystemExit])
def test_the_finally_sweeps_after_a_keyboard_interrupt_or_system_exit_too(led, monkeypatch, exc):
    led.reserve(RUN, 0.01, tool="agent_bench")
    other = led.reserve(OTHER, 0.01, tool="agent_bench")

    def interrupted(a):
        ab._LIVE.update(led=led, run_id=RUN, swept=None)
        raise exc()
    monkeypatch.setattr(ab, "cmd_run", interrupted)
    with pytest.raises(exc):
        ab.run_and_sweep(types.SimpleNamespace())
    assert _open(led, RUN) == [] and [r["id"] for r in _open(led, OTHER)] == [other]


def test_the_sweep_is_a_logged_no_op_when_nothing_is_open(led, capsys):
    ab._LIVE.clear()
    ab._LIVE.update(led=led, run_id=RUN, swept=None)
    try:
        assert ab.finish_live() == {"count": 0, "ids": []}
    finally:
        ab._LIVE.clear()
    assert f"abandoned at exit: none open for {RUN} (sweep: nothing to settle)" in capsys.readouterr().out
    assert led.rows(10) == []


def test_main_runs_through_the_sweeping_wrapper(monkeypatch):
    seen = []
    monkeypatch.setattr(ab, "cmd_run", lambda a: seen.append("cmd_run") or 0)
    real = ab.run_and_sweep
    monkeypatch.setattr(ab, "run_and_sweep", lambda a: seen.append("run_and_sweep") or real(a))
    assert ab.main(["run", "--set", "s.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", "o"]) == 0
    assert seen == ["run_and_sweep", "cmd_run"]


def test_the_sweep_with_no_ledger_or_run_does_nothing():
    assert ab.sweep_open(None, RUN) == [] and ab.sweep_open(types.SimpleNamespace(rows=lambda n: 1 / 0), "") == []


def test_cmd_runs_finally_sweeps_a_failed_live_run_and_names_the_ids(led, monkeypatch, capsys):
    rid = led.reserve(RUN, 0.01, tool="agent_bench")
    other = led.reserve(OTHER, 0.01, tool="agent_bench")

    def failing(a):
        ab._LIVE.update(led=led, run_id=RUN, swept=None)
        raise RuntimeError("the run failed after its last reservation")
    monkeypatch.setattr(ab, "cmd_run", failing)
    with pytest.raises(RuntimeError):
        ab.run_and_sweep(types.SimpleNamespace())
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


# ── --ids ────────────────────────────────────────────────────────────────────────────────────────────────────
DOC = {"items": [{"id": "a1"}, {"id": "b2"}, {"id": "c3"}]}


def test_ids_select_existing_ids_in_the_given_order():
    assert ab.select_ids(None, DOC) is None
    assert ab.select_ids("c3, a1", DOC) == ["c3", "a1"]


@pytest.mark.parametrize("spec,why", [("a1,zz", "not in the set"), ("a1,a1", "repeats"), ("a1,,b2", "no empty entry"), ("", "no empty entry")])
def test_ids_refuse_a_bad_id_a_duplicate_or_an_empty_entry(spec, why):
    with pytest.raises(ab.Refused, match=why):
        ab.select_ids(spec, DOC)


# ── --k: the budget covers every sample up front ─────────────────────────────────────────────────────────────
def test_the_run_cap_is_k_times_the_per_sample_cap():
    assert ab.run_cap_usd(2.0, 3) == 6.0 and ab.run_cap_usd(2.0, 1) == 2.0


def _live(tmp_path, k, max_usd, cap_usd):
    return types.SimpleNamespace(
        mode="live", max_usd=max_usd, cap_usd=cap_usd, k=k, data_through=None, data_store=None, product_root=None,
        replay_file=None, replay_sha256=None, runner_sha256=ab.sha256_file(ab.SELF), test_sha256=ab.sha256_file(__file__),
        catalog="c.json", catalog_sha256="0" * 64, set="s.json", set_sha256="0" * 64, out=str(tmp_path / "out"))


def _no_paid_path(monkeypatch, committed=(0.0, 0.0)):
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": [{"id": "x", "turns": []}]}, "0" * 64))
    monkeypatch.setattr(ab, "arm_kinds", lambda *_a: [])
    monkeypatch.setattr(L, "Ledger", lambda *a, **k: types.SimpleNamespace(committed=lambda: committed, cap=lambda: 50.0))

    def boom(*_a, **_k):
        raise AssertionError("a paid path was reached")
    monkeypatch.setattr(L, "preflight", boom)
    monkeypatch.setattr(L, "eval_key", boom)


def test_k3_is_refused_up_front_when_k_samples_exceed_the_total_cap(tmp_path, monkeypatch):
    _no_paid_path(monkeypatch)
    with pytest.raises(ab.Refused, match=r"live needs 0 < --max-usd <= --cap-usd <= 50 \(--max-usd x k = \$6.00\)"):
        ab.cmd_run(_live(tmp_path, 3, 2.0, 5.0))                  # 3 x $2 = $6 > the $5 total cap: nothing sent
    assert not (tmp_path / "out").exists()


def test_the_console_bound_checks_all_k_samples(tmp_path, monkeypatch):
    _no_paid_path(monkeypatch, committed=(0.0, 30.01))
    a = _live(tmp_path, 3, 5.0, 20.0)
    # batch 8n follow-up re-pin: the AUTH's per-turn cap and a PASSED launch gate (joint cap policy), so the Console bound
    # stays the check under test
    gate = tmp_path / "gate.json"
    gate.write_text(json.dumps({"ok": True, "set_sha256": "0" * 64, "guard_usd": 5.0, "margin": 2.0,     # 8n margin re-pin
                                "configs": {"A": {"product_turn_usd": 0.25}}}), encoding="utf-8")
    a.product_turn_usd, a.launch_gate, a.launch_gate_sha256 = 0.25, str(gate), ab.sha256_file(str(gate))
    with pytest.raises(ab.Refused, match=r"Console bound: .* \+ this run's cap \$15.00"):
        ab.cmd_run(a)                 # 30.01 + 3 x 5 = 45.01 > 45
    assert not (tmp_path / "out").exists()


@pytest.mark.parametrize("k", [0, 4])
def test_k_outside_1_to_3_is_refused(tmp_path, monkeypatch, k):
    _no_paid_path(monkeypatch)
    with pytest.raises(ab.Refused, match="--k takes 1, 2 or 3"):
        ab.cmd_run(_live(tmp_path, k, 1.0, 5.0))


# ── k samples → x/k (no best-of-k), hash-checked within the arm ──────────────────────────────────────────────
FPX = {"system_sha256": "s", "schema_sha256": "c", "model": "m"}


def _row(status, sample, fps=None, dim=None):
    return {"id": "t", "family": "f", "status": status, "sample": sample,
            "dims": {d: (dim or ("pass" if status == "PASS" else "fail")) for d in ab.DIMENSIONS},
            "measured": {"call_fps": [FPX] if fps is None else fps, "model_calls": 1, "usd": 0.01}}


def test_k1_keeps_the_row_as_it_was():
    assert ab.aggregate_samples([_row("PASS", 1)], 1) == [{k: v for k, v in _row("PASS", 1).items() if k != "sample"}]


def test_k3_scores_x_of_k_and_is_pass_only_when_every_sample_passes():
    two = ab.aggregate_samples([_row("PASS", 1), _row("FAIL", 2), _row("PASS", 3)], 3)[0]
    assert two["score"] == "2/3" and two["status"] == "FAIL" and two["samples"] == ["PASS", "FAIL", "PASS"]
    assert two["dims"]["intent"] == "fail"                                       # never best-of-k
    allp = ab.aggregate_samples([_row("PASS", 1), _row("PASS", 2), _row("PASS", 3)], 3)[0]
    assert allp["score"] == "3/3" and allp["status"] == "PASS" and allp["dims"]["intent"] == "pass"


def test_a_sample_whose_first_question_differs_makes_the_item_inconclusive():
    out = ab.aggregate_samples([_row("PASS", 1), _row("PASS", 2, fps=[{**FPX, "system_sha256": "other"}]), _row("PASS", 3)], 3)[0]
    assert out["status"] == "INCONCLUSIVE" and out["sample_hash_why"] == ["first question: system_sha256 differs"]
    assert set(out["dims"].values()) == {"not-scored"}


# ── review (1): within an arm, only a changed QUESTION is INCONCLUSIVE; a different call count is real variance ──────
P1 = {**FPX, "kind": "plan"}
R2 = {**FPX, "kind": "plan", "system_sha256": "round-2-context"}       # a v2 round 2 / a self-correction: its own context
NAMING = {**FPX, "kind": "side", "system_sha256": "naming", "schema_sha256": "title"}


def _s(status, sample, fps, start="st1"):
    r = _row(status, sample, fps=fps)
    r["start_sha256"] = start
    return r


def test_the_same_question_with_2_vs_3_calls_is_scored_pass_pass():
    out = ab.aggregate_samples([_s("PASS", 1, [P1, R2]), _s("PASS", 2, [P1, R2, NAMING])], 2)[0]
    assert out["status"] == "PASS" and out["score"] == "2/2" and "sample_hash_why" not in out
    assert out["sample_notes"] == ["call count 2 vs 3"]


def test_the_same_question_with_2_vs_3_calls_is_scored_pass_fail():
    out = ab.aggregate_samples([_s("PASS", 1, [P1, NAMING]), _s("FAIL", 2, [P1, R2, NAMING])], 2)[0]
    assert out["status"] == "FAIL" and out["score"] == "1/2" and "sample_hash_why" not in out
    assert "call count 2 vs 3" in out["sample_notes"] and "a later call differs" in out["sample_notes"]


def test_a_later_call_that_differs_is_a_note_not_a_verdict():
    out = ab.aggregate_samples([_s("PASS", 1, [P1, R2]), _s("PASS", 2, [P1, {**R2, "system_sha256": "other-round-2"}])], 2)[0]
    assert out["status"] == "PASS" and out["sample_notes"] == ["a later call differs"]


def test_the_first_question_is_the_first_plan_call_not_a_side_call_before_it():
    out = ab.aggregate_samples([_s("PASS", 1, [NAMING, P1]), _s("PASS", 2, [P1])], 2)[0]
    assert out["status"] == "PASS"
    changed = ab.aggregate_samples([_s("PASS", 1, [NAMING, P1]), _s("PASS", 2, [{**P1, "schema_sha256": "x"}])], 2)[0]
    assert changed["status"] == "INCONCLUSIVE" and changed["sample_hash_why"] == ["first question: schema_sha256 differs"]


def test_a_changed_start_state_is_inconclusive():
    out = ab.aggregate_samples([_s("PASS", 1, [P1]), _s("PASS", 2, [P1], start="st2")], 2)[0]
    assert out["status"] == "INCONCLUSIVE" and out["sample_hash_why"] == ["start state differs"]


def test_a_changed_model_on_any_call_is_inconclusive():
    out = ab.aggregate_samples([_s("PASS", 1, [P1, R2]), _s("PASS", 2, [P1, {**R2, "model": "other"}])], 2)[0]
    assert out["status"] == "INCONCLUSIVE" and out["sample_hash_why"] == ["model id differs"]


@pytest.mark.parametrize("first,second", [([P1], []), ([], [P1])])
def test_q6_one_sample_asked_the_model_nothing_is_inconclusive_in_either_order(first, second):
    """review Q6: a fast path in one sample vs a model call in the other is a different path, not variance to score."""
    out = ab.aggregate_samples([_s("PASS", 1, first), _s("FAIL", 2, second)], 2)[0]
    assert out["status"] == "INCONCLUSIVE" and "one sample asked the model nothing" in out["sample_hash_why"]
    why, _ = ab.same_question(_s("PASS", 1, first), _s("PASS", 2, second))
    assert "one sample asked the model nothing" in why


# ── review U3: an armed study run lists EVERY sample's member ───────────────────────────────────────────────────
def test_u3_study_users_lists_every_samples_member():
    users = {"a": 10_000, "b": 10_001}
    got = ab.study_users(users, 3).split(",")
    assert sorted(got) == sorted(str(ab.bench_uid(u, s)) for u in (10_000, 10_001) for s in (1, 2, 3)) and len(got) == 6
    assert "110000" in got and "210001" in got
    src = open(ab.SELF, encoding="utf-8").read()
    assert 'os.environ["UCT_AGENT_STUDY_USERS"] = study_users(users, a.k)' in src           # the run arms every sample


def test_u3_a_sample_2_member_is_study_armed_through_the_real_build_app(monkeypatch):
    from fastapi.testclient import TestClient
    from api.services.uct_agent.study.kinds import study_allowed
    users = {"p1": 10_000}
    monkeypatch.setenv("UCT_AGENT_STUDY", "1")
    monkeypatch.setenv("UCT_AGENT_STUDY_USERS", ab.study_users(users, 2))
    nonce = "n" * 32
    model = types.SimpleNamespace(stopped=None, sample=2, item=None, item_rec=lambda: {})
    c = TestClient(ab.build_app(model, {"p1": {"id": "p1", "setup": {}}}, users, nonce))
    u2 = c.post("/bench/item", json={"id": "p1"}, headers={"x-bench-nonce": nonce}).json()["user"]
    assert u2 == ab.bench_uid(10_000, 2) and study_allowed(u2, "admin") is True
    monkeypatch.setenv("UCT_AGENT_STUDY_USERS", ab.study_users(users, 1))                  # sample 1 only (the U3 bug)
    assert study_allowed(u2, "admin") is False


# ── review (2): every (item, sample) is its own member; prior turns are stored per sample (REAL build_app) ─────────
def test_k2_a_prior_turns_item_gets_a_new_conversation_under_a_different_member_in_sample_2():
    from fastapi.testclient import TestClient
    from api.services.uct_agent import store
    nonce = "n" * 32
    model = types.SimpleNamespace(stopped=None, sample=1, item=None, item_rec=lambda: {})
    by_id = {"p1": {"id": "p1", "setup": {"prior_turns": [{"member": "earlier ask", "agent": "earlier answer"}]}}}
    c = TestClient(ab.build_app(model, by_id, {"p1": 10_000}, nonce))
    h = {"x-bench-nonce": nonce}
    u1 = c.post("/bench/item", json={"id": "p1"}, headers=h).json()["user"]
    cid1 = c.post("/bench/prior", json={"id": "p1"}, headers=h).json()["conversationId"]
    assert u1 == 10_000 and cid1
    assert c.post("/bench/prior", json={"id": "p1"}, headers=h).json()["conversationId"] is None   # once per sample
    model.sample = 2
    u2 = c.post("/bench/item", json={"id": "p1"}, headers=h).json()["user"]
    cid2 = c.post("/bench/prior", json={"id": "p1"}, headers=h).json()["conversationId"]
    assert u2 == 10_000 + ab.SAMPLE_UID_STRIDE and u2 != u1
    assert cid2 and cid2 != cid1
    assert [t["role"] for t in store.get_turns(u2, cid2)] == ["member", "agent"]


def test_bench_uid_is_distinct_per_sample_and_never_below_10000():
    ids = {ab.bench_uid(10_000 + i, s) for i in range(300) for s in (1, 2, 3)}
    assert len(ids) == 900 and min(ids) == 10_000


# ── review (3): the gate closes before the sweep; a late call is refused and reserves nothing ─────────────────────
def test_a_call_after_the_sweep_is_refused_and_reserves_nothing(led, tmp_path):
    m = ab.Model(types.SimpleNamespace(mode="replay", replay_file=str(_replay(tmp_path)), model="m", assume_committed=None), L)
    m._call = lambda **kw: led.reserve(RUN, 0.01, tool="agent_bench")             # a call that WOULD reserve
    ab._LIVE.clear()
    ab._LIVE.update(led=led, run_id=RUN, swept=None, model=m)
    try:
        ab.finish_live({"joined": False, "inflight_left": 1})                       # the drain timed out
        with pytest.raises(ab.GateClosed):
            m(**KW)
    finally:
        ab._LIVE.clear()
    assert _rows(led, RUN) == [] and m.inflight == 0 and m.stopped is None          # nothing reserved; not a NOT_RUN stop


def test_a_live_call_already_past_the_door_is_refused_before_its_reservation(led, tmp_path):
    m = ab.Model(types.SimpleNamespace(mode="replay", replay_file=str(_replay(tmp_path)), model="m", assume_committed=None), L)
    m.a = types.SimpleNamespace(mode="live", max_usd=1.0, cap_usd=5.0, model="claude-haiku-4-5", run_id="1-x")
    m.led = led
    m.gate_closed = True
    with pytest.raises(ab.GateClosed):
        m._call(**KW)
    assert led.rows(10) == []


def test_the_run_id_carries_a_nonce():
    src = open(ab.SELF, encoding="utf-8").read()
    assert 'a.run_id = f"{int(time.time())}-{_secrets.token_hex(4)}"' in src


def test_an_unscored_sample_is_never_a_pass():
    out = ab.aggregate_samples([_row("PASS", 1), _row("NOT_RUN", 2, dim="not-scored"), _row("PASS", 3)], 3)[0]
    assert out["status"] == "NOT_RUN" and out["score"] == "2/3"


# ── compare: the same k and the same ids ──────────────────────────────────────────────────────────────────────
MAN = {"schema": "agent-bench/2", "set_sha256": "s", "arm": {"mode": "replay", "k": 1}, "product_head": "h", "items": ["a1", "b2"],
       "ids_selected": None, "production_kinds": [], "start_fingerprints": {}, "fixture_code_sha256": {}}


def test_compare_refuses_mismatched_k():
    with pytest.raises(ab.Refused, match="k differ"):
        ab.compare_mode(MAN, {**MAN, "arm": {"mode": "replay", "k": 3}})


def test_compare_refuses_different_id_sets():
    with pytest.raises(ab.Refused, match="item ids differ"):
        ab.compare_mode(MAN, {**MAN, "items": ["a1"], "ids_selected": ["a1"]})
    with pytest.raises(ab.Refused, match="item ids differ"):
        ab.compare_mode({**MAN, "ids_selected": ["a1", "b2"]}, MAN)
    assert ab.compare_mode(MAN, {**MAN, "arm": {"mode": "replay", "k": 1, "model": "x"}})["cross_arm"] is False


# ── end to end (stub; vitest faked): ids reach the panel and the manifest; k runs k panels; a sealed row has no text ──
def test_e2e_ids_and_k_through_cmd_run_and_a_sealed_report_is_aggregate_only(tmp_path, monkeypatch, capsys):
    root_a = tmp_path / "aud2-sealed"
    root_a.mkdir()
    monkeypatch.setattr(ab, "SEALED_ROOTS", {"aud2-sealed": str(root_a), "aud-probes": str(tmp_path / "aud-probes" / "sealed")})
    monkeypatch.setattr(os_environ_holder(), "environ", dict(__import__("os").environ))
    from api.services.uct_agent import turn
    import api.services.engine as engine
    for mod, name in ((turn, "run_turn"), (turn, "_default_caller"), (turn, "_research"), (turn, "_record_cost"), (engine, "_get_anthropic_client")):
        if hasattr(mod, name):
            monkeypatch.setattr(mod, name, getattr(mod, name))
    items = [{"id": i, "family": "fam.x", "turns": [{"say": "SECRET-SAY", "expect": "act"}], "wrong_if": "SECRET-WRONG"} for i in ("a1", "b2", "c3")]
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "sealed", "items": items}, "f" * 64))
    monkeypatch.setattr(ab, "arm_kinds", lambda *_a: [])
    monkeypatch.setattr(ab, "arm_model_guard", lambda t, e: ["(test) not armed"])
    monkeypatch.setattr(ab, "model_guard_control", lambda t, e, m: {"(test)": "not run"})
    monkeypatch.setattr(ab, "serve", lambda app: (types.SimpleNamespace(should_exit=False), 0))
    runs = []
    real_run = ab.subprocess.run

    def fake_run(args, *a, **k):
        if isinstance(args, (list, tuple)) and "vitest" in args:
            env = k["env"]
            runs.append((env.get("BENCH_RAW"), env.get("BENCH_IDS")))
            with open(env["BENCH_RAW"], "a", encoding="utf-8") as fh:
                for i in env["BENCH_IDS"].split(","):
                    fh.write(json.dumps({"id": i, "status": "HARNESS_ERROR", "why": ["SECRET-WHY"]}) + "\n")
            return types.SimpleNamespace(returncode=0)
        return real_run(args, *a, **k)
    monkeypatch.setattr(ab.subprocess, "run", fake_run)
    got = {}
    monkeypatch.setattr(ab, "cmd_run", lambda a: got.setdefault("a", a) and 0)
    out = tmp_path / "pub"
    ab.main(["run", "--set", str(root_a / "s.json"), "--set-sha256", "f" * 64, "--mode", "stub", "--out", str(out),
             "--sealed-dir", str(root_a / "run1"), "--ids", "c3,a1", "--k", "3", "--assume-committed", "0"])
    monkeypatch.setattr(ab, "cmd_run", REAL_CMD_RUN)
    assert ab.cmd_run(got["a"]) == 0
    assert [r[1] for r in runs] == ["c3,a1"] * 3 and len({r[0] for r in runs}) == 3          # 3 panels, the ids passed
    man = json.load(open(out / "manifest.json", encoding="utf-8"))
    assert man["ids_selected"] == ["c3", "a1"] and man["items"] == ["a1", "c3"] and man["arm"]["k"] == 3
    assert man["ids_run"] == ["a1", "c3"]                                                       # the ids actually run
    assert "drain (timeout DRAIN_TIMEOUT_S = 90 s): joined True, in flight left 0" in capsys.readouterr().out
    res = json.load(open(out / "results.json", encoding="utf-8"))
    assert [r["id"] for r in res] == ["a1", "c3"] and all(r["score"] == "0/3" and r["status"] == "HARNESS_ERROR" for r in res)
    public = json.dumps(res) + (out / "report.md").read_text(encoding="utf-8")
    for secret in ("SECRET-SAY", "SECRET-WRONG", "SECRET-WHY"):
        assert secret not in public                                                             # sealed: no per-item text
    assert all("why" not in r and "record" not in r for r in res)
    assert "ids selected (2): c3, a1" in (out / "report.md").read_text(encoding="utf-8")


def os_environ_holder():
    return __import__("os")


REAL_CMD_RUN = ab.cmd_run
