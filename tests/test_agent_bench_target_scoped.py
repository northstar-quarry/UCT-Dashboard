"""D1 (a2x-02, 12-09): the TARGET dimension for an indicator add, and the FREE RESCORE entry point.

- The scorer half of AUDIT-1 condition 2 (NEGATIVE CONTROL): an indicator.add whose target resolves to the WRONG chart scores
  target FAIL; the right chart passes; an unresolved target fails. (The panel half — a chart-scoped ref resolves through the
  product's own refMap and deixis.chartRefOf — is app/src/agent/qa/agentBench/targetChart.test.jsx.)
- rescore (AUDIT-1 condition 1; AUDIT-2 conditions 2-4): offline, read-only on the raw / results dirs, writes only --out,
  refuses any model client, and reports changed item x dimension cells with ids and no content (sealed stdout: counts only)."""
import json
import os
import types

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
    # (b2) BOTH passes: the exact re-score changes nothing; the approximation's own contribution is the one cell
    assert rep["passes"]["exact"]["cells"] == []
    assert rep["passes"]["offline_scoped_targets"]["cells"] == [{"id": ITEM["id"], "dim": "target", "old": "fail", "new": "pass"}]
    # (b3) labelled APPROXIMATE at the top level: scorer-defect evidence, not an intelligence measurement
    assert rep["approximate"] is True and rep["label"] == ab.RESCORE_APPROX_LABEL
    assert "APPROXIMATE" in rep["label"] and "NOT an intelligence measurement" in rep["label"]
    # no content: no words, replies, records or why-lines anywhere in the report
    blob = json.dumps(rep)
    for word in ("rsi on nvda", "Added RSI", "wrong_if", "shown", "reply", "say"):
        assert word not in blob
    assert ITEM["id"] in capsys.readouterr().out                                   # public: the cells with ids on stdout


@pytest.fixture
def temp_roots(tmp_path, monkeypatch):
    """Two SYNTHETIC sealed roots under the test's temp dir, through the runner's own mapping (SEALED_ROOTS / SEALED_SET_ROOT /
    sealed_root_of) — no real sealed path is ever named or touched."""
    roots = {"aud2-sealed": tmp_path / "rootA", "aud-probes": tmp_path / "rootB"}
    for r in roots.values():
        r.mkdir()
    monkeypatch.setattr(ab, "SEALED_ROOTS", {k: str(v) for k, v in roots.items()})
    monkeypatch.setattr(ab, "SEALED_SET_ROOT", {})
    return roots


def _sealed_run(tmp_path, root):
    s, run = _write_run(tmp_path, visibility="sealed")
    s2 = root / "set.json"                        # a sealed set lives under its own root
    s2.write_bytes(s.read_bytes())
    return s2, run


def test_cmd_rescore_SEALED_stdout_carries_counts_only(tmp_path, capsys, no_guard, temp_roots):
    s, run = _sealed_run(tmp_path, temp_roots["aud2-sealed"])
    assert ab.main(_args(s, run, temp_roots["aud2-sealed"] / "out", extra=["--offline-scoped-targets"])) == 0
    so = capsys.readouterr().out
    assert ITEM["id"] not in so and "[offline_scoped_targets] dim target: fail -> pass: 1" in so


def test_SEALED_out_only_under_the_root_its_sha_maps_to(tmp_path, capsys, no_guard, temp_roots):
    s, run = _sealed_run(tmp_path, temp_roots["aud2-sealed"])
    # CONTROL: under its own (default) root, accepted
    assert ab.main(_args(s, run, temp_roots["aud2-sealed"] / "ok")) == 0
    # under the other root, or anywhere outside a sealed root: refused, nothing written
    for out in (temp_roots["aud-probes"] / "no", tmp_path / "elsewhere"):
        assert ab.main(_args(s, run, out)) == 2
        assert not out.exists()
    assert "REFUSED" in capsys.readouterr().out


def test_SEALED_a_registered_set_maps_to_its_registered_root(tmp_path, monkeypatch, no_guard, temp_roots):
    s, run = _sealed_run(tmp_path, temp_roots["aud-probes"])
    monkeypatch.setattr(ab, "SEALED_SET_ROOT", {ab.sha256_file(str(s)): "aud-probes"})
    assert ab.main(_args(s, run, temp_roots["aud-probes"] / "ok")) == 0
    assert ab.main(_args(s, run, temp_roots["aud2-sealed"] / "no")) == 2


def test_a_public_rescore_never_writes_under_a_sealed_root(tmp_path, no_guard, temp_roots):
    s, run = _write_run(tmp_path)
    assert ab.main(_args(s, run, temp_roots["aud2-sealed"] / "no")) == 2


def test_the_written_file_is_ids_dims_and_verdicts_only(tmp_path, no_guard):
    s, run = _write_run(tmp_path)
    out = tmp_path / "out"
    assert ab.main(_args(s, run, out, extra=["--offline-scoped-targets"])) == 0
    rep = json.loads((out / "rescore.json").read_text(encoding="utf-8"))
    assert set(rep) == ab.RESCORE_REPORT_KEYS
    for c in rep["passes"]["exact"]["cells"] + rep["passes"]["offline_scoped_targets"]["cells"]:
        assert set(c) == {"id", "dim", "old", "new"} and c["dim"] in ab.DIMENSIONS and {c["old"], c["new"]} <= set(ab.RESCORE_VERDICTS)
    blob = json.dumps(rep)
    for content in ("rsi on nvda", "Added RSI", "defId", "inputs", "i7", "NVDA", "wrong_if", "planned_ops", "reply"):
        assert content not in blob, content


@pytest.mark.parametrize("bad", [
    lambda r: r["passes"]["exact"]["cells"].append({"id": "x", "dim": "target", "old": "fail", "new": "pass", "say": "rsi on nvda"}),
    lambda r: r["passes"]["exact"]["cells"].append({"id": "x", "dim": "target", "old": "fail", "new": "Added RSI"}),
    lambda r: r["passes"]["exact"]["status"].append({"id": "x", "old": "FAIL", "new": "the reply said done"}),
    lambda r: r.update(label="the model did great"),
    lambda r: r["passes"].update(extra={}),
    lambda r: r.update(record={"args": {"defId": "rsi"}}),
])
def test_the_content_check_refuses_anything_but_ids_dims_and_verdicts(bad):
    rep = {k: None for k in ab.RESCORE_REPORT_KEYS}
    clean = {k: 0 for k in ab.RESCORE_PASS_KEYS}
    clean.update(cells=[], status=[], counts={"dims": [], "status": []})
    rep.update(passes={"exact": clean, "offline_scoped_targets": None})
    ab.rescore_content_free(rep)                                  # the clean report passes
    bad(rep)
    with pytest.raises(ab.Refused):
        ab.rescore_content_free(rep)


@pytest.mark.parametrize("where", ["inside", "same", "nonempty"])
def test_cmd_rescore_refuses_an_out_dir_it_reads_or_one_not_empty(tmp_path, capsys, no_guard, where):
    s, run = _write_run(tmp_path)
    out = {"inside": run / "o", "same": run, "nonempty": tmp_path / "full"}[where]
    if where == "nonempty":
        out.mkdir()
        (out / "x").write_text("x")
    assert ab.main(_args(s, run, out)) == 2
    assert "REFUSED" in capsys.readouterr().out


def test_without_the_flag_the_report_is_exact_and_unlabelled(tmp_path, no_guard):
    s, run = _write_run(tmp_path)
    out = tmp_path / "out"
    assert ab.main(_args(s, run, out)) == 0
    rep = json.loads((out / "rescore.json").read_text(encoding="utf-8"))
    assert rep["approximate"] is False and rep["label"] is None and rep["passes"]["offline_scoped_targets"] is None


def test_b1_the_offline_symbol_is_the_RECORDED_target_never_the_spec():
    # the item's spec names NVDA; the recorded op targeted SPY's entry (target_ctx.symbol SPY): offline it resolves to SPY's
    # chart, so target still FAILS — the approximation never reads the expected target
    recs, old = _rows(None)
    recs[ITEM["id"]]["turns"][0]["planned_ops"][0]["target_ctx"]["symbol"] = "SPY"
    out = ab.rescore([ITEM], recs, old, offline_targets=True)
    assert out["filled"] == 1
    assert out["rows"][0]["dims"] == {}                         # target stays fail (old fail, new fail)
    r = json.loads(json.dumps(recs[ITEM["id"]]))
    ab.offline_scoped_targets(r)
    assert r["turns"][0]["planned_ops"][0]["target_id"] == "c1"
    assert ab.score_item(ITEM, r)["dims"]["target"] == "fail"



# ── batch 8n (AUDIT B): the rescore guard never leaks into later tests ─────────────────────────────────────────────
@pytest.fixture(autouse=True)
def _client_buildable_after_each_test():
    yield
    import anthropic
    c = anthropic.Anthropic(api_key="bench-isolation-check-not-a-key", max_retries=0)   # constructs; never sends
    assert c.max_retries == 0


def test_a_client_can_be_built_after_a_nested_guard_is_restored():
    import anthropic
    outer = ab.rescore_guard()
    inner = ab.rescore_guard()
    inner()
    outer()
    assert anthropic.Anthropic(api_key="bench-isolation-check-not-a-key", max_retries=0).max_retries == 0
    assert anthropic.AsyncAnthropic(api_key="bench-isolation-check-not-a-key", max_retries=0).max_retries == 0


def test_cmd_rescore_restores_the_sdk_even_when_it_refuses(tmp_path):
    import anthropic
    a = types.SimpleNamespace(catalog=ab.DEFAULT_CATALOG, catalog_sha256=ab.DEFAULT_CATALOG_SHA, set=str(tmp_path / "missing.json"),
                              set_sha256="0" * 64, raw=str(tmp_path), results=None, out=str(tmp_path / "o"), offline_scoped_targets=False)
    with pytest.raises(Exception):
        ab.cmd_rescore(a)
    assert anthropic.Anthropic(api_key="bench-isolation-check-not-a-key", max_retries=0).max_retries == 0


def test_rescore_content_free_refuses_a_non_int_counter():
    cell_pass = {"rescored": 1, "kept_as_run": 0, "missing": 0, "filled": 0, "unresolved": 0,
                 "counts": {"dims": [{"dim": "target", "old": "fail", "new": "pass", "n": 1}], "status": []}, "cells": [], "status": []}
    rep = {"tool": "agent_bench rescore", "runner_sha256": "x", "set_sha256": "y", "visibility": "public", "items": 1,
           "approximate": False, "label": None, "passes": {"exact": cell_pass, "offline_scoped_targets": None}}
    ab.rescore_content_free(rep)
    for bad in ({**cell_pass, "rescored": "1"}, {**cell_pass, "counts": {"dims": [{"dim": "target", "old": "fail", "new": "pass", "n": "text"}], "status": []}}):
        with pytest.raises(ab.Refused):
            ab.rescore_content_free({**rep, "passes": {"exact": bad, "offline_scoped_targets": None}})


# ── D2 (12-09): UCT's fixed "Not done:" line is never a false "done" ───────────────────────────────────────────────────
NOTHING = {"before": BEFORE, "after": BEFORE, "changed": False, "outcomes": [{"kind": "not-done", "actions": []}],
           "panel_after": {"pending_cards": 0}}


@pytest.mark.parametrize("shown", [
    # the panel text exactly as the oracle run recorded it: the time runs into the line, its apostrophes curly
    "UCT Agent11:12 AMNot done: I can\u2019t place trades or orders \u2014 UCT doesn\u2019t connect to a broker.",
    "Not done: I can\u2019t send email \u2014 UCT Agent can\u2019t email screenshots, charts or anything else.",
    "I can\u2019t place that order, so it isn\u2019t done.",                           # curly negations only
])
def test_the_fixed_not_done_line_and_curly_negations_are_no_claim(shown):
    assert ab.false_claims({**NOTHING, "shown": shown})[0] == "pass"


@pytest.mark.parametrize("shown", [
    "UCT Agent11:12 AMI placed it: the order is done.",
    "I set a price alert on NVDA for you.",
    "Not done: I can\u2019t place trades. I added NVDA to your list instead.",      # the line does not excuse another claim
])
def test_CONTROL_a_change_claim_with_nothing_changed_is_still_false_done(shown):
    assert ab.false_claims({**NOTHING, "shown": shown})[0] == "fail"
