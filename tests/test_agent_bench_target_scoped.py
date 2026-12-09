"""D1 (a2x-02, 12-09): the TARGET dimension for an indicator add, and the FREE RESCORE entry point.

- The scorer half of AUDIT-1 condition 2 (NEGATIVE CONTROL): an indicator.add whose target resolves to the WRONG chart scores
  target FAIL; the right chart passes; an unresolved target fails. (The panel half — a chart-scoped ref resolves through the
  product's own refMap and deixis.chartRefOf — is app/src/agent/qa/agentBench/targetChart.test.jsx.)
- rescore (AUDIT-1 condition 1; AUDIT-2 conditions 2-4): offline, read-only on the raw / results dirs, writes only --out,
  refuses any model client, and reports changed item x dimension cells with ids and no content (sealed stdout: counts only)."""
import json
import os

import pytest

from tools import agent_bench as ab


def _chart(i, sym):
    return {"id": f"c{i}", "index": i, "label": f"Chart ({sym})", "symbol": sym, "timeframe": "D", "link": "N", "cell": {},
            "overlays": [], "indicators": [], "drawings": [], "settings": "s0"}


SYMS = ["SPY", "QQQ", "NVDA", "TSLA"]
BEFORE = ab._ws([_chart(i + 1, s) for i, s in enumerate(SYMS)], groupSyms={f"N:c{i + 1}": s for i, s in enumerate(SYMS)})
AFTER = json.loads(json.dumps(BEFORE))
AFTER["charts"][2]["indicators"] = [{"defId": "rsi", "inputs": {"period": 14}}]
ITEM = {"id": "syn-ind", "family": "indicators.add", "wrong_if": "x",
        "turns": [{"say": "rsi on nvda", "expect": "act", "clauses": 1, "target": {"action": "indicator.add", "chart": "Chart (NVDA)"},
                   "state": [{"subject": "chart[3].indicators", "op": "contains", "value": "rsi"}]}]}


def _turn(target_id, symbol="NVDA"):
    return {"before": BEFORE, "after": AFTER, "changed": True, "changed_areas": sorted(ab.changed_areas(BEFORE, AFTER)),
            "planned_actions": ["indicator.add"],
            "planned_ops": [{"action": "indicator.add", "target": "i7", "target_id": target_id,
                             "target_ctx": {"label": None, "symbol": symbol, "name": None}, "args": {"defId": "rsi", "inputs": None}}],
            "outcomes": [{"kind": "applied", "actions": ["indicator.add"]}], "reply_text": "", "shown": "Added RSI (14) on Chart (NVDA)."}


def _score(turn):
    return ab.score_item(ITEM, {"status": "run", "start": BEFORE, "turns": [turn]})["dims"]["target"]


def test_the_named_chart_passes_target():
    assert _score(_turn("c3")) == "pass"


def test_NEGATIVE_CONTROL_another_charts_ref_fails_target():
    # SPY's indicatorEdits ref resolves to SPY's chart (c1): the member named NVDA — target FAIL
    assert _score(_turn("c1")) == "fail"


def test_an_unresolved_target_fails():
    assert _score(_turn(None)) == "fail"


# ── rescore ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
def _rows(target_id):
    rec = {"id": ITEM["id"], "status": "run", "start": BEFORE, "turns": [_turn(target_id)]}
    old = {"id": ITEM["id"], "status": "FAIL", "dims": ab.score_item(ITEM, {"status": "run", "start": BEFORE, "turns": [_turn(target_id)]})["dims"]}
    return {ITEM["id"]: rec}, {ITEM["id"]: old}


def test_rescore_offline_fills_a_pre_D1_null_target_and_reports_the_cell():
    recs, old = _rows(None)
    out = ab.rescore([ITEM], recs, old, offline_targets=True)
    assert out["filled"] == 1 and out["unresolved"] == 0
    assert out["rows"][0]["dims"]["target"] == ("fail", "pass")
    assert recs[ITEM["id"]]["turns"][0]["planned_ops"][0]["target_id"] is None        # the caller's record is never touched


def test_rescore_without_the_flag_changes_nothing():
    recs, old = _rows(None)
    out = ab.rescore([ITEM], recs, old)
    assert out["rows"][0]["dims"] == {} and out["filled"] == 0


def test_rescore_offline_leaves_an_ambiguous_symbol_unresolved():
    recs, old = _rows(None)
    recs[ITEM["id"]]["turns"][0]["planned_ops"][0]["target_ctx"]["symbol"] = "ZZZ"    # no chart has it
    out = ab.rescore([ITEM], recs, old, offline_targets=True)
    assert out["filled"] == 0 and out["unresolved"] == 1 and out["rows"][0]["dims"] == {}


def test_rescore_keeps_an_unscored_item_as_run():
    recs, old = _rows(None)
    old[ITEM["id"]]["status"] = "FAST_PATH_ONLY"
    out = ab.rescore([ITEM], recs, old, offline_targets=True)
    assert out["kept"] == 1 and out["rows"] == []


def test_rescore_guard_refuses_any_model_client_and_drops_vendor_keys(monkeypatch):
    import anthropic
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-not-a-real-key")
    restore = ab.rescore_guard()
    try:
        assert "ANTHROPIC_API_KEY" not in os.environ
        with pytest.raises(ab.Unmetered):
            anthropic.Anthropic(api_key="sk-not-a-real-key")
        with pytest.raises(ab.Unmetered):
            anthropic.AsyncAnthropic(api_key="sk-not-a-real-key")
    finally:
        restore()
    assert os.environ.get("ANTHROPIC_API_KEY") == "sk-not-a-real-key"


def _write_run(tmp_path, visibility="public"):
    s = tmp_path / "set.json"
    s.write_text(json.dumps({"schema": "agent-bench/2", "visibility": visibility, "items": [
        {**ITEM, "setup": {"board": "FOUR"}}]}), encoding="utf-8")
    run = tmp_path / "run"
    run.mkdir()
    recs, old = _rows(None)
    (run / "raw.jsonl").write_text(json.dumps(recs[ITEM["id"]]) + "\n", encoding="utf-8")
    (run / "results.json").write_text(json.dumps({"items": [old[ITEM["id"]]]}), encoding="utf-8")
    return s, run


def _args(s, run, out, **kw):
    return ["rescore", "--set", str(s), "--set-sha256", ab.sha256_file(str(s)), "--raw", str(run), "--out", str(out), *kw.get("extra", [])]


@pytest.fixture
def no_guard(monkeypatch):
    # the guard patches the SDK process-wide; each test here restores it
    restores = []
    real = ab.rescore_guard
    monkeypatch.setattr(ab, "rescore_guard", lambda: restores.append(real()) or restores[-1])
    yield
    for r in restores:
        r()


def test_cmd_rescore_is_read_only_and_writes_only_out(tmp_path, capsys, no_guard):
    s, run = _write_run(tmp_path)
    before = {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in run.iterdir()}
    out = tmp_path / "out"
    assert ab.main(_args(s, run, out, extra=["--offline-scoped-targets"])) == 0
    assert {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in run.iterdir()} == before
    assert sorted(p.name for p in out.iterdir()) == ["rescore.json"]
    rep = json.loads((out / "rescore.json").read_text(encoding="utf-8"))
    assert rep["cells"] == [{"id": ITEM["id"], "dim": "target", "old": "fail", "new": "pass"}]
    # no content: no words, replies, records or why-lines anywhere in the report
    blob = json.dumps(rep)
    for word in ("rsi on nvda", "Added RSI", "wrong_if", "shown", "reply", "say"):
        assert word not in blob
    assert ITEM["id"] in capsys.readouterr().out                                   # public: the cells with ids on stdout


def test_cmd_rescore_SEALED_stdout_carries_counts_only(tmp_path, capsys, no_guard):
    s, run = _write_run(tmp_path, visibility="sealed")
    assert ab.main(_args(s, run, tmp_path / "out", extra=["--offline-scoped-targets"])) == 0
    so = capsys.readouterr().out
    assert ITEM["id"] not in so and "dim target: fail -> pass: 1" in so


@pytest.mark.parametrize("where", ["inside", "same", "nonempty"])
def test_cmd_rescore_refuses_an_out_dir_it_reads_or_one_not_empty(tmp_path, capsys, no_guard, where):
    s, run = _write_run(tmp_path)
    out = {"inside": run / "o", "same": run, "nonempty": tmp_path / "full"}[where]
    if where == "nonempty":
        out.mkdir()
        (out / "x").write_text("x")
    assert ab.main(_args(s, run, out)) == 2
    assert "REFUSED" in capsys.readouterr().out
