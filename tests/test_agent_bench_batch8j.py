"""Runner batch 8j: the routing signals the model/routing design needs (DESIGN-MODEL-ARCH-EVAL-1207 rev 3, G2), recorded per
server turn as measured.server_signals. COUNTS AND BOOLEANS ONLY.

Each field is pinned by a planted turn that sets it and a twin that does not; every planted text, ref, label and action
name must be absent from the output. An end-to-end pin runs cmd_run (stub mode) and finds the signals in results.json
for ITS item. No sealed set, model, key or ledger row is touched.
"""
import json
import os
import types

import pytest

from tools import agent_bench as ab

SECRET = "PLANTED-TEXT-NEVER-KEPT"
CTX = {"surface": "charts",
       "charts": [{"ref": "c1", "label": "Chart (SPY)", "symbol": "SPY"}, {"ref": "c2", "label": "Chart (AMD)", "symbol": "AMD"},
                  {"ref": "c3", "label": "Chart (QQQ)", "symbol": "QQQ"}],
       "screener": [{"ref": "s1", "label": "Screener"}]}
CAPS = [{"name": "chart.setType", "target": "chart"}, {"name": "chart.addIndicator", "target": "chart"},
        {"name": "stock.quote", "target": "chart", "query": True}, {"name": "watchlist.add", "target": "watchlist"}]
KEYS = {"write_ops", "distinct_targets", "declared_changes", "context_turn", "plan_reads_prior_ref", "need_groups_asked",
        "clarified", "matched_targets"}


def _kw(context=None, history=None, pending=None, caps=CAPS):
    return {"message": SECRET, "context": CTX if context is None else context, "history": history or [], "pending": pending,
            "capabilities": caps}


def _out(**env):
    return {"usage": {"input_tokens": 1}, "envelope": {"disposition": "apply", "reply": SECRET, **env}}


def _op(action, target, **extra):
    return {"action": action, "target": target, "args": extra.pop("args", {"note": SECRET}), **extra}


def _codes_only(d):
    assert set(d) == KEYS
    for k, v in d.items():
        assert v is None or isinstance(v, (bool, int)), (k, v)
    blob = json.dumps(d)
    for word in (SECRET, "c1", "c2", "c3", "Chart", "SPY", "AMD", "chart.", "stock.", "lastScreen", "news"):
        assert word not in blob, word


# ── S1 ───────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_s1_write_ops_counts_writes_not_queries_and_unknown_actions_count_as_writes():
    d = ab.signal_codes(_kw(), _out(ops=[_op("chart.setType", "c1"), _op("stock.quote", "c1"), _op("chart.addIndicator", "c2"),
                                         _op("made.up", "c3")]))
    _codes_only(d)
    assert d["write_ops"] == 3 and d["distinct_targets"] == 3
    one = ab.signal_codes(_kw(), _out(ops=[_op("stock.quote", "c1"), _op("stock.quote", "c1")]))
    assert one["write_ops"] == 0 and one["distinct_targets"] == 1


def test_s1_no_ops_list_is_none_not_zero_and_an_empty_plan_is_zero():
    assert ab.signal_codes(_kw(), _out())["write_ops"] is None
    assert ab.signal_codes(_kw(), _out())["distinct_targets"] is None
    d = ab.signal_codes(_kw(), _out(ops=[]))
    assert d["write_ops"] == 0 and d["distinct_targets"] == 0


@pytest.mark.parametrize("val,want", [(2, 2), (0, 0), (True, None), ("2", None), (-1, None), (None, None), (2.0, None)])
def test_s1_declared_changes_only_a_non_negative_int(val, want):
    out = _out(ops=[]) if val is None else _out(ops=[], changes=val)
    assert ab.signal_codes(_kw(), out)["declared_changes"] == want


# ── S2 ───────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_s2_context_turn_from_history_memory_or_pending_and_not_otherwise():
    assert ab.signal_codes(_kw(), _out(ops=[]))["context_turn"] is False
    assert ab.signal_codes(_kw(history=[{"role": "user", "content": SECRET}]), _out(ops=[]))["context_turn"] is True
    assert ab.signal_codes(_kw(context={**CTX, "conversation_memory": {"subject_chart": "c2"}}), _out(ops=[]))["context_turn"] is True
    assert ab.signal_codes(_kw(context={**CTX, "conversation_memory": {}}), _out(ops=[]))["context_turn"] is False
    assert ab.signal_codes(_kw(pending={"ops": [{"action": "chart.setType"}]}), _out(ops=[]))["context_turn"] is True


def test_s2_plan_reads_prior_ref_through_the_memory_or_a_prior_result():
    mem = {**CTX, "conversation_memory": {"subject_charts": ["c2"], "recent_indicators": [{"chart": "c3", "id": "x"}]}}
    on_mem = ab.signal_codes(_kw(context=mem), _out(ops=[_op("chart.setType", "c3")]))
    _codes_only(on_mem)
    assert on_mem["plan_reads_prior_ref"] is True
    assert ab.signal_codes(_kw(context=mem), _out(ops=[_op("chart.setType", "c1")]))["plan_reads_prior_ref"] is False
    # `from` the previous screen (published by the context) reads the conversation; this plan's own `as` does not
    shown = {**CTX, "screener": [{"ref": "s1", "label": "Screener", "lastScreen": {"name": SECRET}}]}
    prior = _out(ops=[_op("watchlist.add", "w9", args={"from": "lastScreen", "top": 5})])
    assert ab.signal_codes(_kw(context=shown), prior)["plan_reads_prior_ref"] is True
    assert ab.signal_codes(_kw(), prior)["plan_reads_prior_ref"] is False          # no previous screen in the context
    own = _out(ops=[_op("stock.quote", "s1", **{"as": "screen1"}), _op("watchlist.add", "w9", args={"from": "screen1"})])
    assert ab.signal_codes(_kw(), own)["plan_reads_prior_ref"] is False
    compact = _out(ops=[{"action": "watchlist.add", "target": "w9", "args_json": json.dumps({"from": "lastScreen"})}])
    assert ab.signal_codes(_kw(context=shown), compact)["plan_reads_prior_ref"] is True
    # an `as` an EARLIER turn's pending plan declared is a prior result
    pend = {"ops": [{"action": "stock.quote", "target": "s1", "as": "screen7"}]}
    later = _out(ops=[_op("watchlist.add", "w9", args={"from": "screen7"})])
    assert ab.signal_codes(_kw(pending=pend), later)["plan_reads_prior_ref"] is True
    # a memory string that is NOT a context ref names nothing
    stale = {**CTX, "conversation_memory": {"subject_chart": "c9"}}
    assert ab.signal_codes(_kw(context=stale), _out(ops=[_op("chart.setType", "c9")]))["plan_reads_prior_ref"] is False


# ── S4 ───────────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("ng,want", [(["news"], True), ([], False), (None, False), ("news", False)])
def test_s4_need_groups_asked(ng, want):
    d = ab.signal_codes(_kw(), _out(ops=[], need_groups=ng))
    _codes_only(d)
    assert d["need_groups_asked"] is want


# ── S5 ───────────────────────────────────────────────────────────────────────────────────────────────────────────
def _clarify(choices):
    return {"usage": {}, "envelope": {"disposition": "clarify", "ops": [], "reply": SECRET,
                                      "question": {"text": SECRET, "choices": choices}}}


def test_s5_clarified_with_exactly_one_matched_target():
    d = ab.signal_codes(_kw(), _clarify(["Chart (AMD)", SECRET]))
    _codes_only(d)
    assert d["clarified"] is True and d["matched_targets"] == 1


def test_s5_matched_targets_counts_distinct_targets_by_label_or_ref():
    assert ab.signal_codes(_kw(), _clarify(["chart (amd)", "Chart (SPY)"]))["matched_targets"] == 2
    assert ab.signal_codes(_kw(), _clarify([{"label": "x", "ref": "c1"}, {"label": "Chart (SPY)", "ref": None}]))["matched_targets"] == 1
    assert ab.signal_codes(_kw(), _clarify([{"label": "Chart (QQQ)", "ref": "zz"}, "Chart (QQQ)"]))["matched_targets"] == 1
    assert ab.signal_codes(_kw(), _clarify([SECRET, "AMD"]))["matched_targets"] == 0
    assert ab.signal_codes(_kw(), _clarify(None))["matched_targets"] == 0


def test_s5_choices_given_as_label_objects_only_are_matched_by_label():
    # blind review S3: the object-with-label path (no ref) alone must count; a ref-less object with an unknown label does not
    d = ab.signal_codes(_kw(), _clarify([{"label": "Chart (AMD)"}, {"label": "chart (qqq) "}, {"label": SECRET}, {"label": "Chart (AMD)", "ref": None}]))
    _codes_only(d)
    assert d["clarified"] is True and d["matched_targets"] == 2
    assert ab.signal_codes(_kw(), _clarify([{"label": SECRET}]))["matched_targets"] == 0


def test_s5_not_a_clarify_means_none():
    d = ab.signal_codes(_kw(), _out(ops=[], question={"text": SECRET, "choices": ["Chart (AMD)"]}))
    assert d["clarified"] is False and d["matched_targets"] is None


def test_unreadable_inputs_never_raise():
    for kw, out in ((None, None), ({}, {}), ({"context": "x", "capabilities": "y"}, {"envelope": "z"}),
                    (_kw(), {"envelope": {"ops": "nope", "question": "q", "disposition": "clarify"}})):
        d = ab.signal_codes(kw, out)
        assert set(d) == KEYS


# ── the wrapper ──────────────────────────────────────────────────────────────────────────────────────────────────
class _M:
    def __init__(self):
        self.rec = {}

    def item_rec(self):
        return self.rec


def test_wrap_records_signals_beside_server_turns_and_returns_the_turn_unchanged():
    class T:
        @staticmethod
        def run_turn(**kw):
            return _out(ops=[_op("chart.setType", "c1")], need_groups=["news"])
    m = _M()
    ab.wrap_run_turn(T, m)
    ab.wrap_run_turn(T, m)                      # idempotent
    out = T.run_turn(**_kw())
    assert out["envelope"]["reply"] == SECRET
    assert m.rec["server_turns"] == [{"repaired": "none"}]          # the 8e record is unchanged
    assert len(m.rec["server_signals"]) == 1
    s = m.rec["server_signals"][0]
    _codes_only(s)
    assert s["write_ops"] == 1 and s["need_groups_asked"] is True


def test_wrap_a_signal_failure_never_breaks_the_turn(monkeypatch):
    class T:
        @staticmethod
        def run_turn(**kw):
            return _out(ops=[])
    m = _M()
    ab.wrap_run_turn(T, m)
    monkeypatch.setattr(ab, "signal_codes", lambda kw, out: 1 / 0)
    assert T.run_turn(**_kw())["envelope"]["ops"] == []
    assert m.rec["server_turns"] == [{"repaired": "none"}] and "server_signals" not in m.rec


# ── end to end through cmd_run (stub) ────────────────────────────────────────────────────────────────────────────
ITEM = {"id": "sig-1", "family": "fam.sig", "turns": [{"say": "x", "expect": "act"}]}
REAL_CMD_RUN = ab.cmd_run


def test_e2e_signals_land_in_their_items_measured_server_signals(tmp_path, monkeypatch):
    if not os.path.isfile(ab.DEFAULT_CATALOG):
        pytest.skip("the pinned catalog file is not on this machine")
    catalog = ab.load_catalog(ab.DEFAULT_CATALOG, ab.DEFAULT_CATALOG_SHA)
    monkeypatch.setattr(os, "environ", dict(os.environ))
    from api.services.uct_agent import turn
    import api.services.engine as engine
    for mod, name in ((turn, "run_turn"), (turn, "_default_caller"), (turn, "_research"), (turn, "_record_cost"),
                      (engine, "_get_anthropic_client")):
        if hasattr(mod, name):
            monkeypatch.setattr(mod, name, getattr(mod, name))

    def fake_run_turn(*_a, **_k):
        return _clarify(["Chart (AMD)", SECRET])
    monkeypatch.setattr(turn, "run_turn", fake_run_turn)
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: catalog)
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": [ITEM]}, "0" * 64))
    monkeypatch.setattr(ab, "arm_model_guard", lambda t, e: ["(test) not armed"])
    monkeypatch.setattr(ab, "model_guard_control", lambda t, e, m: {"(test)": "not run"})
    seen = {}
    real_build_app = ab.build_app

    def build_app(model, by_id, users, nonce):
        seen["model"] = model
        return real_build_app(model, by_id, users, nonce)
    monkeypatch.setattr(ab, "build_app", build_app)
    monkeypatch.setattr(ab, "serve", lambda app: (types.SimpleNamespace(should_exit=False), 0))
    real_run = ab.subprocess.run

    def fake_subprocess_run(args, *a, **k):
        if isinstance(args, (list, tuple)) and "vitest" in args:
            seen["model"].item = ITEM["id"]
            turn.run_turn(message=SECRET, context={**CTX, "conversation_memory": {"subject_chart": "c2"}}, history=[],
                          capabilities=CAPS)
            return types.SimpleNamespace(returncode=0)
        return real_run(args, *a, **k)
    monkeypatch.setattr(ab.subprocess, "run", fake_subprocess_run)
    out = tmp_path / "out"
    got = {}
    monkeypatch.setattr(ab, "cmd_run", lambda a: got.setdefault("a", a) and 0)
    ab.main(["run", "--set", "unused.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", str(out)])
    monkeypatch.setattr(ab, "cmd_run", REAL_CMD_RUN)
    assert ab.cmd_run(got["a"]) == 0
    results = json.load(open(out / "results.json", encoding="utf-8"))
    row = [r for r in results if r["id"] == ITEM["id"]]
    assert len(row) == 1
    sig = row[0]["measured"]["server_signals"]
    assert len(sig) == 1
    _codes_only(sig[0])
    assert sig[0]["clarified"] is True and sig[0]["matched_targets"] == 1 and sig[0]["context_turn"] is True
    assert row[0]["measured"]["server_turns"] == [{"repaired": "none"}]
    assert SECRET not in json.dumps(results)


# ── 8j review: F1 (`from` is also a date) and N1 (label collisions null on both lanes) ──────────────────────────────
def test_f1_a_bars_read_with_a_from_date_is_not_a_prior_ref():
    bars = _out(ops=[_op("stock.dailyBars", "c1", args={"from": "2026-11-01", "to": "2026-12-01"})])
    assert ab.signal_codes(_kw(), bars)["plan_reads_prior_ref"] is False
    for s in ("2026-11-01", "1y", "lastScreen", SECRET):                      # never a bare string
        assert ab.signal_codes(_kw(), _out(ops=[_op("stock.dailyBars", "c1", args={"from": s})]))["plan_reads_prior_ref"] is False


def test_f1_twin_a_from_that_is_a_ref_the_memory_names_still_counts():
    mem = {**CTX, "conversation_memory": {"subject_charts": ["c2"]}}
    d = ab.signal_codes(_kw(context=mem), _out(ops=[_op("chart.compare", "c1", args={"from": "c2"})]))
    _codes_only(d)
    assert d["plan_reads_prior_ref"] is True
    assert ab.signal_codes(_kw(context=mem), _out(ops=[_op("chart.compare", "c1", args={"from": "c3"})]))["plan_reads_prior_ref"] is False


def test_n1_a_label_two_targets_share_names_neither():
    dup = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (AMD)"}, {"ref": "c2", "label": "chart (amd)"},
                                           {"ref": "c3", "label": "Chart (QQQ)"}]}
    assert ab.signal_codes(_kw(context=dup), _clarify(["Chart (AMD)"]))["matched_targets"] == 0
    assert ab.signal_codes(_kw(context=dup), _clarify([{"label": "Chart (AMD)"}]))["matched_targets"] == 0
    assert ab.signal_codes(_kw(context=dup), _clarify(["Chart (QQQ)", {"ref": "c1"}]))["matched_targets"] == 2   # twin
    same = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (AMD)"}, {"ref": "c1", "label": "Chart (AMD)"}]}
    assert ab.signal_codes(_kw(context=same), _clarify(["Chart (AMD)"]))["matched_targets"] == 1   # same ref twice is still it


# ── 8j review 2: P1 (this plan's own `as` is never "earlier") and P2 (a label collision stays a collision) ───────────
def test_p1_a_from_naming_this_plans_own_as_is_not_prior_even_if_the_pending_plan_declared_it():
    pend = {"ops": [{"action": "stock.quote", "target": "s1", "as": "x"}]}
    again = _out(ops=[_op("stock.quote", "s1", **{"as": "x"}), _op("watchlist.add", "w9", args={"from": "x"})])   # re-propose / confirm
    assert ab.signal_codes(_kw(pending=pend), again)["plan_reads_prior_ref"] is False
    only_pending = _out(ops=[_op("watchlist.add", "w9", args={"from": "x"})])                                      # twin
    assert ab.signal_codes(_kw(pending=pend), only_pending)["plan_reads_prior_ref"] is True


def test_p2_a_collision_sticks_across_a_repeat_of_the_first_ref():
    aba = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (AMD)"}, {"ref": "c2", "label": "Chart (AMD)"}],
           "screener": [{"ref": "c1", "label": "Chart (AMD)"}]}                     # A, B, A under one label
    assert ab.signal_codes(_kw(context=aba), _clarify(["Chart (AMD)"]))["matched_targets"] == 0
    assert ab.signal_codes(_kw(context=aba), _clarify([{"label": "Chart (AMD)"}]))["matched_targets"] == 0
